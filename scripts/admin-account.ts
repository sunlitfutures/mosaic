// Makes the admin account (username "admin", named Arbitration: docs/arbitration.md), or sets its password if it exists. The password comes on stdin so it
// never shows in a process list. Run: printf '%s' "$PASSWORD" | DATABASE_URL=postgres://... node scripts/admin-account.ts
import pg from 'pg';
import { setPassword, signup } from '../src/accounts.ts';

let password = '';
for await (const ch of process.stdin) password += String(ch);
password = password.trim();
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const had = (await db.query("SELECT 1 FROM acct.accounts WHERE username = 'admin'")).rowCount;
if (had) await setPassword(db, 'admin', password);
else await signup(db, { username: 'admin', name: 'Arbitration', password }, { admin: true });
await db.end();
console.log(had ? 'admin password set' : 'admin account made');
