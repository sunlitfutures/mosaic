// Runs the preview on a throwaway database with the example data, for trying changes locally.
// The admin account's password here is "admin-dev-only". Run: node scripts/dev.ts  (PORT, default 8080).
// Emailed codes are printed on its console, not sent.
// MOSAIC_EMPTY=1 starts it with no tables and no proposals, only the admin account, to see the page empty.
// Ctrl-C stops it and removes the database.
import { signup } from '../src/accounts.ts';
import { startDb } from '../test/db.ts';
import { seedExample } from './seed-example.ts';

const t = await startDb({ testAdmin: false });
await signup(t.db, { username: 'admin', name: 'Arbitration', password: 'admin-dev-only' }, { admin: true });
if (!process.env.MOSAIC_EMPTY) await seedExample(t.db);
process.env.DATABASE_URL = t.url;
process.env.INSECURE_COOKIES = '1';
// Never production, whatever the shell says: with no RESEND_API_KEY, emailed codes are printed here (src/mail.ts).
process.env.NODE_ENV = 'development';
await import('../src/server.ts');
const stop = async () => { await t.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
