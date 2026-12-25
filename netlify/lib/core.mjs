// Customer actions that must not be trusted to the browser. Dependencies are passed in for testing.
import { FieldValue } from "firebase-admin/firestore";
import { isBillActive } from "../../pos-data.js";

/** An error whose message is safe to show to the customer. */
export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const PHONE_RE = /^0\d{9}$/;
const UID_PREFIX = "line_";

/** LINE ID token -> Firebase custom token. */
export async function lineLogin({ db, auth, channelId, fetch }, { idToken }) {
  if (typeof idToken !== "string" || !idToken) throw new UserError("เข้าสู่ระบบ LINE ไม่สำเร็จ", 401);
  // LINE checks the signature, expiry and that the token was issued for our channel.
  const res = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: idToken, client_id: channelId })
  });
  if (res.status >= 500) throw new Error(`LINE verify returned ${res.status}`);
  const profile = await res.json();
  if (!res.ok || !profile.sub || profile.aud !== channelId) {
    console.error("LINE token refused:", profile.error, profile.error_description);
    throw new UserError("เข้าสู่ระบบ LINE ไม่สำเร็จ กรุณาลองอีกครั้ง", 401);
  }
  const uid = UID_PREFIX + profile.sub;
  const line = { lineName: profile.name || "", linePicture: profile.picture || "" };
  const ref = db.doc(`members/${uid}`);
  if ((await ref.get()).exists) await ref.update(line);
  await db.collection("authLogs").add({ memberId: uid, action: "login", ts: FieldValue.serverTimestamp() });
  return { token: await auth.createCustomToken(uid, line) };
}

async function customer(auth, bearer) {
  let user;
  try {
    user = await auth.verifyIdToken(bearer || "");
  } catch {
    throw new UserError("กรุณาเข้าสู่ระบบใหม่", 401);
  }
  if (!user.uid.startsWith(UID_PREFIX)) throw new UserError("กรุณาเข้าสู่ระบบด้วย LINE", 403);
  return user;
}

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function register({ db, auth }, body, bearer) {
  const user = await customer(auth, bearer);
  const firstName = text(body.firstName, 60);
  const lastName = text(body.lastName, 60);
  const phoneNumber = text(body.phoneNumber, 20);
  const birthDate = text(body.birthDate, 10);
  if (!firstName || !lastName) throw new UserError("กรุณากรอกชื่อ-นามสกุล");
  if (!PHONE_RE.test(phoneNumber)) throw new UserError("กรอกเบอร์ให้ถูกต้อง 10 หลัก");
  if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) throw new UserError("วันเกิดไม่ถูกต้อง");

  const memberRef = db.doc(`members/${user.uid}`);
  const phoneRef = db.doc(`phones/${phoneNumber}`);
  await db.runTransaction(async (tx) => {
    const [member, phone] = await tx.getAll(memberRef, phoneRef);
    if (member.exists) return; // a repeated request, already done
    if (phone.exists) throw new UserError("เบอร์นี้มีสมาชิกใช้แล้ว กรุณาติดต่อร้านค้า", 409);
    tx.create(phoneRef, { memberId: user.uid });
    tx.create(memberRef, {
      firstName, lastName, phoneNumber, birthDate,
      lineName: user.lineName || "", linePicture: user.linePicture || "",
      createdAt: FieldValue.serverTimestamp()
    });
    tx.set(db.doc(`pointsLedger/${user.uid}`), {
      totalPoints: 0, pointsSpent: 0, spendPoints: 0, updatedAt: FieldValue.serverTimestamp()
    });
  });
  return { ok: true };
}

export async function redeem({ db, auth }, body, bearer) {
  const { uid } = await customer(auth, bearer);
  const itemId = body.itemId;
  if (typeof itemId !== "string" || !itemId || itemId.includes("/")) throw new UserError("ไม่พบโปรโมชันนี้", 404);
  const itemRef = db.doc(`promoItems/${itemId}`);
  const mine = (name) => db.collection(name).where("memberId", "==", uid);

  return db.runTransaction(async (tx) => {
    // Reading the ledger locks it, so two redemptions by one member run one after the other.
    const [member, item] = await tx.getAll(db.doc(`members/${uid}`), itemRef, db.doc(`pointsLedger/${uid}`));
    if (!member.exists) throw new UserError("กรุณาสมัครสมาชิกก่อน", 403);
    if (!item.exists) throw new UserError("ไม่พบโปรโมชันนี้", 404);
    const { pointsCost, name } = item.data();
    if (!Number.isInteger(pointsCost) || pointsCost <= 0) throw new Error(`Bad pointsCost on ${itemId}`);

    // Count from the bills themselves: the ledger is only a cached total.
    const bills = await tx.get(mine("purchaseBills"));
    const redemptions = await tx.get(mine("redemptions"));
    const spendPoints = bills.docs.map((d) => d.data()).filter(isBillActive).reduce((s, b) => s + (b.pointsEarned || 0), 0);
    const spent = redemptions.docs.reduce((s, d) => s + (d.data().pointsCost || 0), 0);
    if (spendPoints - spent < pointsCost) throw new UserError("แต้มไม่เพียงพอ");

    const free = await tx.get(itemRef.collection("codePool").where("used", "==", false).limit(1));
    if (free.empty) throw new UserError("โค้ดหมดแล้ว กรุณาติดต่อร้านค้า");
    const code = free.docs[0];
    const m = member.data();
    const pointsSpent = spent + pointsCost;
    tx.update(code.ref, { used: true, usedAt: FieldValue.serverTimestamp(), usedBy: uid });
    tx.create(db.collection("redemptions").doc(), {
      memberId: uid, memberName: `${m.firstName} ${m.lastName}`, phoneNumber: m.phoneNumber,
      itemId, itemName: name, pointsCost, code: code.data().code, redeemedAt: FieldValue.serverTimestamp()
    });
    tx.set(db.doc(`pointsLedger/${uid}`), {
      totalPoints: spendPoints - pointsSpent, pointsSpent, spendPoints, updatedAt: FieldValue.serverTimestamp()
    });
    return { code: code.data().code };
  });
}
