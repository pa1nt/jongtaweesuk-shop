import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { UserError } from "./core.mjs";

function deps() {
  if (!getApps().length) {
    initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  }
  return { db: getFirestore(), auth: getAuth(), channelId: process.env.LINE_CHANNEL_ID.trim(), fetch };
}

/** Wraps an action as a POST-only JSON endpoint. */
export const endpoint = (action, getDeps = deps) => async (req) => {
  if (req.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") throw new UserError("คำขอไม่ถูกต้อง");
    const bearer = req.headers.get("authorization")?.replace(/^Bearer /, "");
    return Response.json(await action(getDeps(), body, bearer));
  } catch (e) {
    if (e instanceof UserError) return Response.json({ error: e.message }, { status: e.status });
    console.error(e);
    return Response.json({ error: "ระบบขัดข้อง กรุณาลองอีกครั้ง" }, { status: 500 });
  }
};
