// Runs the preview on a throwaway database with the example data, for trying changes locally.
// The admin account's password here is "admin-dev-only". Run: node scripts/dev.ts  (PORT, default 8080).
// Ctrl-C stops it and removes the database.
import { signup } from '../src/accounts.ts';
import { startDb } from '../test/db.ts';
import { seedExample } from './seed-example.ts';

const t = await startDb({ testAdmin: false });
await signup(t.db, { username: 'admin', name: 'Admin', password: 'admin-dev-only' }, { admin: true });
await seedExample(t.db);
process.env.DATABASE_URL = t.url;
process.env.INSECURE_COOKIES = '1';
process.env.MOSAIC_SIGNUPS ??= 'open';
await import('../src/server.ts');
const stop = async () => { await t.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
