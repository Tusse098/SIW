// Run on the server if you lose your passkey. Signs everyone out; projects are untouched.
import { migrate, pool, query } from "./db.js";

await migrate();
await query("DELETE FROM sessions");
await query("DELETE FROM passkeys");
await pool.end();
console.log("Passkeys removed. Restart the app to get a new setup code.");
