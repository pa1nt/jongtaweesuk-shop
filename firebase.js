// firebase.js — Jongtaweesuk Shop

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc,
  collection, query, where, getDocs, runTransaction, serverTimestamp, orderBy, limit
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";
import { isBillActive } from "./pos-data.js";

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
export async function adminLogout() {
  return signOut(auth);
}
export function onAdminAuthChange(cb) {
  return onAuthStateChanged(auth, cb);
}

// ─── Users ─────────────────────────────────────────────────────────────────
export async function getUser(phone) {
  const snap = await getDoc(doc(db, "users", phone));
  return snap.exists() ? snap.data() : null;
}
export async function createUser(userData) {
  const phone = userData.phoneNumber;
  await setDoc(doc(db, "users", phone), { ...userData, createdAt: serverTimestamp() });
  // counts bills recorded with this phone before the customer registered
  await recalcLedger(phone);
}
export async function getAllUsers() {
  const snap = await getDocs(collection(db, "users"));
  return snap.docs.map(d => d.data());
}

// ─── Points Ledger ─────────────────────────────────────────────────────────
export async function getLedger(phone) {
  const snap = await getDoc(doc(db, "pointsLedger", phone));
  return snap.exists() ? snap.data() : { totalPoints: 0, pointsSpent: 0 };
}

export async function recalcLedger(phone) {
  // recalc from bills
  const snap = await getDocs(query(collection(db, "purchaseBills"), where("phoneNumber", "==", phone)));
  const bills = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(isBillActive);
  const spendPoints = bills.reduce((sum, b) => sum + (b.pointsEarned || 0), 0);

  // calc redeemed points
  const redSnap = await getDocs(query(collection(db, "redemptions"), where("phoneNumber", "==", phone)));
  const pointsSpent = redSnap.docs.reduce((sum, d) => sum + (d.data().pointsCost || 0), 0);

  const totalPoints = spendPoints - pointsSpent;
  await setDoc(doc(db, "pointsLedger", phone), { totalPoints, pointsSpent, spendPoints, updatedAt: serverTimestamp() });
  return { totalPoints, pointsSpent, spendPoints };
}

// ─── Bills ─────────────────────────────────────────────────────────────────
export async function addBill(phone, totalAmount, note = "") {
  const pointsEarned = Math.floor(totalAmount / BAHT_PER_POINT);
  const ref = await addDoc(collection(db, "purchaseBills"), {
    phoneNumber: phone,
    totalAmount,
    pointsEarned,
    note,
    isActive: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  await recalcLedger(phone);
  return { id: ref.id, pointsEarned };
}
export async function getBills(phone) {
  const snap = await getDocs(query(collection(db, "purchaseBills"), where("phoneNumber", "==", phone)));
  return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(isBillActive).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
}
export async function deleteBill(billId, phone) {
  // cancel instead of erase, so the record can be reviewed and restored
  return setBillActive(billId, phone, false);
}
export async function updateBill(billId, phone, totalAmount, note) {
  const pointsEarned = Math.floor(totalAmount / BAHT_PER_POINT);
  await updateDoc(doc(db, "purchaseBills", billId), { totalAmount, pointsEarned, note, updatedAt: serverTimestamp() });
  await recalcLedger(phone);
}

// ─── POS Bills ─────────────────────────────────────────────────────────────
// Recalculates points for registered phones only. Returns the new ledgers.
async function syncLedgers(phones) {
  const ledgers = [];
  for (const phone of new Set(phones)) {
    if (phone && await getUser(phone)) ledgers.push(await recalcLedger(phone));
  }
  return ledgers;
}
export function newBillId() {
  return doc(collection(db, "purchaseBills")).id;
}
// The caller keeps the same id when retrying, so a retry never creates a second bill.
// phones: every number this bill has been saved under, so none keeps stale points.
export async function savePosBill(id, bill, phones) {
  await setDoc(doc(db, "purchaseBills", id), {
    ...bill, source: "pos", isActive: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  return syncLedgers(phones);
}
export async function updatePosBill(id, bill, phones) {
  await updateDoc(doc(db, "purchaseBills", id), { ...bill, source: "pos", updatedAt: serverTimestamp() });
  return syncLedgers(phones);
}
export async function setBillActive(id, phone, isActive) {
  await updateDoc(doc(db, "purchaseBills", id), { isActive, updatedAt: serverTimestamp() });
  return syncLedgers([phone]);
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
export async function redeemPromo(phone, promoItem) {
  const { id: itemId, pointsCost, name } = promoItem;
  const ledgerRef = doc(db, "pointsLedger", phone);
  const codeColRef = collection(db, "promoItems", itemId, "codePool");

  return runTransaction(db, async (tx) => {
    const ledger = await tx.get(ledgerRef);
    const currentPoints = ledger.data()?.totalPoints || 0;
    if (currentPoints < pointsCost) throw new Error("แต้มไม่เพียงพอ");

    const codeSnap = await getDocs(query(codeColRef, where("used", "==", false), limit(1)));
    if (codeSnap.empty) throw new Error("โค้ดหมดแล้ว กรุณาติดต่อร้านค้า");

    const codeDoc = codeSnap.docs[0];
    tx.update(codeDoc.ref, { used: true, usedAt: serverTimestamp(), usedBy: phone });
    tx.update(ledgerRef, { totalPoints: currentPoints - pointsCost, pointsSpent: (ledger.data()?.pointsSpent || 0) + pointsCost });

    const redemptionRef = doc(collection(db, "redemptions"));
    tx.set(redemptionRef, {
      phoneNumber: phone, itemId, itemName: name, pointsCost,
      code: codeDoc.data().code, redeemedAt: serverTimestamp()
    });
    return codeDoc.data().code;
  });
}
export async function getRedemptions(phone) {
  const snap = await getDocs(query(collection(db, "redemptions"), where("phoneNumber", "==", phone)));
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

// ─── Auth Log ──────────────────────────────────────────────────────────────
export async function writeAuthLog(phone, action) {
  await addDoc(collection(db, "authLogs"), { phone, action, ts: serverTimestamp() });
}

// ─── Catalog (static — from HTML mockups) ──────────────────────────────────
// No Firestore needed for static catalog mockup
