// firebase.js — Jongtaweesuk Shop

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc,
  collection, query, where, getDocs, onSnapshot, runTransaction, serverTimestamp, orderBy
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth, signInWithEmailAndPassword, signInWithCustomToken, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";
import { isBillActive } from "./pos-data.js";
import { fullName } from "./members.js";

// ─── Firebase Config ───────────────────────────────────────────────────────
// Values come from Netlify environment variables, injected at build time
// by scripts/generate-firebase-config.mjs.

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

// ─── Points Rule ───────────────────────────────────────────────────────────
// 300 baht = 1 point (no streak logic)
export const BAHT_PER_POINT = 300;

// ─── Auth ──────────────────────────────────────────────────────────────────
export async function adminLogin(email, password) {
  return signInWithEmailAndPassword(auth, email, password);
}
export async function logout() {
  return signOut(auth);
}
export function onAuthChange(cb) {
  return onAuthStateChanged(auth, cb);
}
export async function isAdmin(uid) {
  return (await getDoc(doc(db, "admins", uid))).exists();
}
export const currentAuthUser = () => auth.currentUser;
export const isLineUser = user => user.uid.startsWith("line_");

// Netlify Functions do what the browser must not be trusted with.
async function callFunction(name, body) {
  const headers = { "Content-Type": "application/json" };
  if (auth.currentUser) headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
  const res = await fetch(`/.netlify/functions/${name}`, { method: "POST", headers, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "ระบบขัดข้อง กรุณาลองอีกครั้ง");
  return data;
}
export async function lineSignIn(idToken) {
  const { token } = await callFunction("line-login", { idToken });
  return signInWithCustomToken(auth, token);
}

// ─── Members ───────────────────────────────────────────────────────────────
const toMember = d => ({ id: d.id, ...d.data() });

export async function registerMember(data) {
  return callFunction("register", data);
}
export async function getMember(id) {
  const snap = await getDoc(doc(db, "members", id));
  return snap.exists() ? toMember(snap) : null;
}
export async function findMemberByPhone(phone) {
  const snap = await getDoc(doc(db, "phones", phone));
  return snap.exists() ? getMember(snap.data().memberId) : null;
}
// Live lists for the admin page. Both return a function that stops watching.
export function watchMembers(cb, onError) {
  return onSnapshot(collection(db, "members"), snap => cb(snap.docs.map(toMember)), onError);
}
export function watchLedgers(cb, onError) {
  return onSnapshot(collection(db, "pointsLedger"), snap => cb(new Map(snap.docs.map(d => [d.id, d.data()]))), onError);
}
export async function changeMemberPhone(id, phone) {
  await runTransaction(db, async tx => {
    const memberRef = doc(db, "members", id);
    const phoneRef = doc(db, "phones", phone);
    const member = await tx.get(memberRef);
    const owner = await tx.get(phoneRef);
    if (owner.exists() && owner.data().memberId !== id) throw new Error("เบอร์นี้มีสมาชิกอื่นใช้แล้ว");
    const old = member.data().phoneNumber;
    if (old === phone) return;
    tx.delete(doc(db, "phones", old));
    tx.set(phoneRef, { memberId: id });
    tx.update(memberRef, { phoneNumber: phone });
  });
}

// ─── Points Ledger ─────────────────────────────────────────────────────────
export async function getLedger(memberId) {
  const snap = await getDoc(doc(db, "pointsLedger", memberId));
  return snap.exists() ? snap.data() : { totalPoints: 0, pointsSpent: 0 };
}

export async function recalcLedger(memberId) {
  // recalc from bills
  const bills = await getBills(memberId);
  const spendPoints = bills.reduce((sum, b) => sum + (b.pointsEarned || 0), 0);

  // calc redeemed points
  const redemptions = await getRedemptions(memberId);
  const pointsSpent = redemptions.reduce((sum, r) => sum + (r.pointsCost || 0), 0);

  const totalPoints = spendPoints - pointsSpent;
  await setDoc(doc(db, "pointsLedger", memberId), { totalPoints, pointsSpent, spendPoints, updatedAt: serverTimestamp() });
  return { totalPoints, pointsSpent, spendPoints };
}

// ─── Bills ─────────────────────────────────────────────────────────────────
export async function addBill(member, totalAmount, note = "") {
  const pointsEarned = Math.floor(totalAmount / BAHT_PER_POINT);
  const ref = await addDoc(collection(db, "purchaseBills"), {
    memberId: member.id,
    phoneNumber: member.phoneNumber,
    customerType: "member",
    customerName: fullName(member),
    totalAmount,
    pointsEarned,
    note,
    isActive: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  await recalcLedger(member.id);
  return { id: ref.id, pointsEarned };
}
export async function getBills(memberId) {
  const snap = await getDocs(query(collection(db, "purchaseBills"), where("memberId", "==", memberId)));
  return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(isBillActive).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
}
export async function deleteBill(billId, memberId) {
  // cancel instead of erase, so the record can be reviewed and restored
  return setBillActive(billId, memberId, false);
}
export async function updateBill(billId, memberId, totalAmount, note) {
  const pointsEarned = Math.floor(totalAmount / BAHT_PER_POINT);
  await updateDoc(doc(db, "purchaseBills", billId), { totalAmount, pointsEarned, note, updatedAt: serverTimestamp() });
  await recalcLedger(memberId);
}

// ─── POS Bills ─────────────────────────────────────────────────────────────
// Returns the new ledgers. Bills without a member earn no points.
async function syncLedgers(memberIds) {
  const ledgers = [];
  for (const id of new Set(memberIds)) {
    if (id) ledgers.push(await recalcLedger(id));
  }
  return ledgers;
}
export function newBillId() {
  return doc(collection(db, "purchaseBills")).id;
}
// The caller keeps the same id when retrying, so a retry never creates a second bill.
// memberIds: every member this bill has been saved under, so none keeps stale points.
export async function savePosBill(id, bill, memberIds) {
  await setDoc(doc(db, "purchaseBills", id), {
    ...bill, source: "pos", isActive: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  return syncLedgers(memberIds);
}
export async function updatePosBill(id, bill, memberIds) {
  await updateDoc(doc(db, "purchaseBills", id), { ...bill, source: "pos", updatedAt: serverTimestamp() });
  return syncLedgers(memberIds);
}
export async function setBillActive(id, memberId, isActive) {
  await updateDoc(doc(db, "purchaseBills", id), { isActive, updatedAt: serverTimestamp() });
  return syncLedgers([memberId]);
}
// Includes cancelled bills.
export async function getBillsByDateRange(start, end) {
  const snap = await getDocs(query(collection(db, "purchaseBills"),
    where("createdAt", ">=", start), where("createdAt", "<", end), orderBy("createdAt", "desc")));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
// Active bills only, walk-ins included.
export async function getAllBills() {
  const snap = await getDocs(collection(db, "purchaseBills"));
  return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(isBillActive);
}

// ─── Promo Items ───────────────────────────────────────────────────────────
export async function getPromoItems() {
  const snap = await getDocs(collection(db, "promoItems"));
  return snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.pointsCost || 0) - (b.pointsCost || 0));
}
export async function addPromoItem(data) {
  return addDoc(collection(db, "promoItems"), { ...data, createdAt: serverTimestamp() });
}
export async function updatePromoItem(id, data) {
  return updateDoc(doc(db, "promoItems", id), data);
}
export async function deletePromoItem(id) {
  return deleteDoc(doc(db, "promoItems", id));
}

// ─── Code Pool ─────────────────────────────────────────────────────────────
export async function uploadCodePool(itemId, codes) {
  const col = collection(db, "promoItems", itemId, "codePool");
  for (const code of codes) {
    await addDoc(col, { code: code.trim(), used: false, createdAt: serverTimestamp() });
  }
}
export async function getCodePoolStats(itemId) {
  const snap = await getDocs(collection(db, "promoItems", itemId, "codePool"));
  const all = snap.docs.map(d => d.data());
  return { total: all.length, available: all.filter(c => !c.used).length };
}

// ─── Redeem ────────────────────────────────────────────────────────────────
export async function redeemPromo(itemId) {
  return (await callFunction("redeem", { itemId })).code;
}
export async function getRedemptions(memberId) {
  const snap = await getDocs(query(collection(db, "redemptions"), where("memberId", "==", memberId)));
  return snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.redeemedAt?.seconds || 0) - (a.redeemedAt?.seconds || 0));
}

// ─── Activate Redemption (Admin) ───────────────────────────────────────────
export async function getRedemptionByCode(code) {
  const snap = await getDocs(query(collection(db, "redemptions"), where("code", "==", code.trim().toUpperCase())));
  if (snap.empty) return null;
  const d = snap.docs[0];
  return { id: d.id, ...d.data() };
}
export async function activateRedemption(redemptionId) {
  await updateDoc(doc(db, "redemptions", redemptionId), {
    activated: true,
    activatedAt: serverTimestamp()
  });
}

// ─── Catalog (static — from HTML mockups) ──────────────────────────────────
// No Firestore needed for static catalog mockup
