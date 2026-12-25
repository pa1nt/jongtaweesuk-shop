// Copies only the public site files into dist/, so function code and packages are never served.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PUBLIC = [
  "index.html", "firebase.js", "firebase-config.js", "line.js", "members.js",
  "pos.js", "pos-data.js", "pos.css", "catalog", "elements"
];
const root = fileURLToPath(new URL("..", import.meta.url));
rmSync(root + "dist", { recursive: true, force: true });
mkdirSync(root + "dist");
for (const name of PUBLIC) cpSync(root + name, root + "dist/" + name, { recursive: true });
console.log(`Copied ${PUBLIC.length} entries to dist/`);
