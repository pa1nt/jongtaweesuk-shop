// Generates firebase-config.js from the Firebase environment variables set on Netlify.
// Runs as the Netlify build command so credentials never need to be committed to the repo.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const KEYS = ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId", "measurementId"];
const REQUIRED = ["apiKey", "authDomain", "projectId", "appId"];

// Accept both the plain names (apiKey) and FIREBASE_-prefixed names (FIREBASE_API_KEY).
const prefixed = (k) => "FIREBASE_" + k.replace(/([A-Z])/g, "_$1").toUpperCase();

const config = {};
for (const key of KEYS) {
  const value = process.env[key] ?? process.env[prefixed(key)];
  if (value && value.trim()) config[key] = value.trim();
}

const liffId = process.env.LIFF_ID?.trim();

// The function settings are not written to the site. They are checked here so a deploy
// without them fails and the previous version stays live.
const missing = [
  ...REQUIRED.filter((k) => !config[k]),
  ...["LIFF_ID", "LINE_CHANNEL_ID", "FIREBASE_SERVICE_ACCOUNT"].filter((k) => !process.env[k]?.trim())
];
if (missing.length) {
  console.error(`Missing environment variables: ${missing.join(", ")}`);
  process.exit(1);
}

const out = fileURLToPath(new URL("../firebase-config.js", import.meta.url));
writeFileSync(
  out,
  `// Auto-generated at build time from environment variables. Do not edit or commit.\n` +
    `export const firebaseConfig = ${JSON.stringify(config, null, 2)};\n` +
    `export const LIFF_ID = ${JSON.stringify(liffId)};\n`
);
console.log(`Wrote firebase-config.js with keys: ${Object.keys(config).join(", ")}`);
