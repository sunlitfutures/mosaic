// A throwaway Postgres for tests: made in a temp folder, set up with every sql/*.sql file, and removed after.
// Nothing touches a real database.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

function pgBin(): string {
  for (const v of ['18', '17', '16']) {
    const d = `/usr/lib/postgresql/${v}/bin`;
    if (existsSync(join(d, 'initdb'))) return d;
  }
  throw new Error('Postgres binaries not found (looked in /usr/lib/postgresql/<version>/bin)');
}

export type TestDb = {
  /** The app's connection: the mosaic role, which may only read and add rows. */
  db: pg.Pool;
  /** A superuser connection, for tests that try to break the rules from outside the app. */
  admin: pg.Pool;
  /** The app's connection string, for code that makes its own pool. */
  url: string;
  stop: () => Promise<void>;
};

/** A throwaway database. testAdmin (default true) adds the admin account test/land.ts merges with. */
export async function startDb(opts: { testAdmin?: boolean } = {}): Promise<TestDb> {
  const root = mkdtempSync(join(tmpdir(), 'mosaic-test-'));
  const bin = pgBin();
  const data = join(root, 'pg');
  execFileSync(join(bin, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-sync'], { stdio: 'ignore' });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const proc = spawn(join(bin, 'postgres'), ['-D', data, '-p', String(port), '-k', root, '-c', 'listen_addresses=', '-c', 'fsync=off'], { stdio: 'ignore' });
  const sock = encodeURIComponent(root);
  const url = (user: string, db: string) => `postgresql://${user}@/${db}?host=${sock}&port=${port}`;
  for (let i = 0; ; i++) {
    try { const c = new pg.Client(url('postgres', 'postgres')); await c.connect(); await c.end(); break; }
    catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); }
  }
  const boot = new pg.Client(url('postgres', 'postgres'));
  await boot.connect();
  await boot.query('CREATE DATABASE mosaic');
  await boot.end();
  const admin = new pg.Pool({ connectionString: url('postgres', 'mosaic'), max: 2 });
  const dir = new URL('../sql/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await admin.query(readFileSync(new URL(f, dir), 'utf8'));
  // The admin account the tests merge with (test/land.ts): the database checks that whoever merges is one.
  if (opts.testAdmin !== false) await admin.query("INSERT INTO acct.accounts (id, username, name, pass, admin) VALUES ('u_adm0000000', 'admin', 'Admin', 'not-a-password', true)");
  const db = new pg.Pool({ connectionString: url('mosaic', 'mosaic'), max: 4 });
  // Postgres stopping at the end of a test can end an idle connection first; that is not a failure of the test.
  for (const p of [db, admin]) p.on('error', () => {});
  return {
    db, admin, url: url('mosaic', 'mosaic'),
    stop: async () => {
      await db.end();
      await admin.end();
      proc.kill('SIGINT');
      await new Promise((r) => proc.once('exit', r));
      rmSync(root, { recursive: true, force: true });
    },
  };
}
