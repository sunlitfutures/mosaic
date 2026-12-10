// Runs the browse page on a throwaway database with the example data, for trying changes locally.
// Run: node scripts/dev.ts  (PORT, default 8080). Ctrl-C stops it and removes the database.
import { startDb } from '../test/db.ts';
import { seedExample } from './seed-example.ts';

const t = await startDb();
await seedExample(t.db);
process.env.DATABASE_URL = t.url;
await import('../src/server.ts');
const stop = async () => { await t.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
