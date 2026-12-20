// Makes a new Ed25519 key pair for Meal Passes and prints lines for .env.local.
// Run: npm run make-pass-keys    (copy the output into .env.local, never into git)
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const oneLine = (pem) => pem.trim().replace(/\n/g, "\\n");
console.log(`MEAL_PASS_PRIVATE_KEY="${oneLine(privateKey.export({ type: "pkcs8", format: "pem" }).toString())}"`);
console.log(`MEAL_PASS_PUBLIC_KEY="${oneLine(publicKey.export({ type: "spki", format: "pem" }).toString())}"`);
