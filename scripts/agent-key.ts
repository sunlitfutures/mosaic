// Makes a key for an account without a browser, for a server that acts as it, like a watcher that signs in as the admin account.
// Run it where the database is; it writes the key to the file named, readable only by its owner, and prints only the
// key's id and label. The key works until it is revoked under Keys for agents or with `mosaic logout`.
//   DATABASE_URL=postgres://... node scripts/agent-key.ts <username> "<label>" <file>
// On the Sunlit app server: docker compose run --rm -T mosaic node scripts/agent-key.ts admin "Admin watcher" /dev/stdout > key
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { newKey } from '../src/accounts.ts';

const [username, label, file] = process.argv.slice(2);
if (!username || !label || !file) {
  console.error('usage: node scripts/agent-key.ts <username> "<label>" <file to write the key to>');
  process.exit(2);
}
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  const a = (await db.query<{ id: string }>('SELECT id FROM acct.accounts WHERE username = $1', [username.toLowerCase()])).rows[0];
  if (!a) { console.error(`no account "${username}"`); process.exitCode = 1; }
  else {
    const k = await newKey(db, a.id, label);
    writeFileSync(file, `${k.key}\n`, { mode: 0o600 });
    console.error(`made key ${k.id} (${k.label}) for @${username}; it is in ${file}`);
  }
} finally { await db.end(); }
