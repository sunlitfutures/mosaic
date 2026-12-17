// Fills an empty preview with example data, made the only way there is: example accounts open edit proposals and
// the admin account merges some, rejects one, and leaves others open, failing, stacked or out of date, so every
// state shows. It refuses to run if there is any proposal already. Never run it against the real canon.
// Needs the admin account (scripts/admin-account.ts). Run: DATABASE_URL=postgres://... node scripts/seed-example.ts
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { signup, vouch } from '../src/accounts.ts';
import { comment, merge, open, reject, withdraw, type Actor } from '../src/proposals.ts';

export async function seedExample(db: pg.Pool) {
  const n = Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM ds.proposals')).rows[0]!.n);
  if (n > 0) throw new Error('there are proposals already; example data goes only into an empty preview');
  const ad = (await db.query<{ id: string; name: string }>("SELECT id, name FROM acct.accounts WHERE username = 'admin' AND admin")).rows[0];
  if (!ad) throw new Error('make the admin account first (scripts/admin-account.ts)');
  const admin: Actor = { person: ad.id, name: ad.name, admin: true };
  const person = async (username: string, name: string): Promise<Actor> => {
    const a = await signup(db, { username, name, password: randomBytes(24).toString('base64url') });
    return { person: a.id, name: a.name };
  };
  const ada = await person('ada_example', 'Ada Example');
  const ben = await person('ben_example', 'Ben Example');
  const cy = await person('cy_example', 'Cy Example');
  // Everyone who writes is vouched for, back to the admin account: admin vouches for Ada, Ada for Ben, Ben for Cy.
  const as = (a: Actor) => ({ id: a.person, username: '', name: a.name, admin: a.admin ?? false });
  await vouch(db, as(admin), ada.person);
  await vouch(db, as(ada), ben.person);
  await vouch(db, as(ben), cy.person);
  const go = { noWait: true };
  const ids: Record<string, string> = {};
  const landed = async (num: number) => { for (const r of (await merge(db, admin, num)).commit.records) if (r.key) ids[r.key] = r.id; };

  const p1 = await open(db, ada, { message: 'Start with places and laws\n\nTwo tables to begin: places that make laws, and the laws themselves.', changes: [
    { op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' },
      { name: 'level', datatype: 'enum', options: ['union', 'country', 'state'], required: true, description: 'What kind of place it is' },
      { name: 'part_of', datatype: 'link', to: 'places', description: 'The bigger place it belongs to, if any' }] },
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'where', datatype: 'link', to: 'places', required: true, description: 'The place it applies in' },
      { name: 'kind', datatype: 'enum', options: ['statute', 'regulation', 'executive_order', 'treaty'], required: true, description: 'What sort of law it is' },
      { name: 'year', datatype: 'integer', min: 1000, max: 2100, description: 'The year it passed' },
      { name: 'summary', datatype: 'text', max_length: 600, description: 'What it does, in a few sentences' }] },
    { op: 'put', type: 'places', key: 'us', fields: { name: 'United States', level: 'country' } },
    { op: 'put', type: 'places', key: 'ca', fields: { name: 'California', level: 'state', part_of: '$us' } },
    { op: 'put', type: 'places', key: 'eu', fields: { name: 'European Union', level: 'union' } },
    { op: 'put', type: 'places', key: 'fr', fields: { name: 'France', level: 'country', part_of: '$eu' } },
    { op: 'put', type: 'laws', key: 'caa', fields: { name: 'Clean Air Act', where: '$us', kind: 'statute', year: 1963, summary: 'A federal law to control air pollution, later amended in big ways in 1970 and 1990.' } },
    { op: 'put', type: 'laws', key: 'ccpa', fields: { name: 'California Consumer Privacy Act', where: '$ca', kind: 'statute', year: 2018, summary: 'Gives people in California rights over the personal information businesses collect about them.' } },
    { op: 'put', type: 'laws', key: 'gdpr', fields: { name: 'General Data Protection Regulation', where: '$eu', kind: 'regulation', year: 2016, summary: 'Rules for how organizations handle the personal data of people in the EU. It has applied since May 25, 2018.' } },
    { op: 'put', type: 'laws', key: 'aia', fields: { name: 'AI Act', where: '$eu', kind: 'regulation', year: 2024, summary: 'Risk-based rules for AI systems sold or used in the EU.' } },
  ] }, go);
  await landed(p1.num);

  const p2 = await open(db, ben, { message: 'Point the CCPA at the law it is most often compared with', changes: [
    { op: 'put', record: ids.ccpa, base: 1, fields: { summary: `Gives people in California rights over the personal information businesses collect about them. Often compared with [[${ids.gdpr}|the EU's GDPR]].` } }] }, go);
  await landed(p2.num);
  const p3 = await open(db, ada, { message: "Use the AI Act's full official name", changes: [{ op: 'put', record: ids.aia, base: 1, fields: { name: 'Artificial Intelligence Act' } }] }, go);
  await landed(p3.num);
  const p4 = await open(db, ben, { message: "Add France's 1978 data protection law", changes: [
    { op: 'put', type: 'laws', fields: { name: 'Loi Informatique et Libertés', where: ids.fr, kind: 'statute', year: 1978, summary: `France's data protection law, one of the first in Europe. The [[${ids.gdpr}|GDPR]] later built on laws like it.` } }] }, go);
  await landed(p4.num);

  // Open and passing.
  await open(db, cy, { message: 'Add the Digital Services Act', changes: [
    { op: 'put', type: 'laws', fields: { name: 'Digital Services Act', where: ids.eu, kind: 'regulation', year: 2022, summary: 'Rules for online platforms in the EU on illegal content, transparency and how they treat their users.' } }] }, go);

  // Failing, then fixed by a suggestion stacked on it.
  const p6 = await open(db, ben, { message: "Add Brazil's data protection law (LGPD)", changes: [
    { op: 'put', type: 'laws', fields: { name: 'General Personal Data Protection Law', where: 'Brazil', kind: 'statute', year: 2018, summary: "Brazil's data protection law, often called the LGPD." } }] }, go);
  await comment(db, ada, p6.num, { body: "Brazil isn't a row yet, so where can't point at it. I added it in a suggestion on top of this." });
  await open(db, ada, { parent: p6.num, message: "Add Brazil's data protection law (LGPD), with Brazil itself so the law can point at it\n\nhttps://en.wikipedia.org/wiki/General_Personal_Data_Protection_Law", changes: [
    { op: 'put', type: 'places', key: 'br', fields: { name: 'Brazil', level: 'country' } },
    { op: 'put', type: 'laws', fields: { name: 'General Personal Data Protection Law', where: '$br', kind: 'statute', year: 2018, summary: "Brazil's data protection law, often called the LGPD." } }] }, go);

  // Rejected, with the reason.
  const p8 = await open(db, ben, { message: 'The Clean Air Act passed in 1955', changes: [{ op: 'put', record: ids.caa, base: 1, fields: { year: 1955 } }] }, go);
  await reject(db, admin, p8.num, 'The 1955 law was the Air Pollution Control Act, a different law. The Clean Air Act passed in 1963.');

  // Out of date: another proposal changed the same column and merged first.
  const p9 = await open(db, ada, { message: 'Say which rights the CCPA gives', changes: [
    { op: 'put', record: ids.ccpa, base: 2, fields: { summary: `Gives people in California the right to know what personal information businesses collect about them, to delete it, and to opt out of its sale. Often compared with [[${ids.gdpr}|the EU's GDPR]].` } }] }, go);
  const p10 = await open(db, cy, { message: 'Say when the CCPA took effect', changes: [
    { op: 'put', record: ids.ccpa, base: 2, fields: { summary: `Gives people in California rights over the personal information businesses collect about them. It took effect on January 1, 2020. Often compared with [[${ids.gdpr}|the EU's GDPR]].` } }] }, go);
  await landed(p10.num);
  await comment(db, ben, p9.num, { body: 'This clashes with the effective date that just merged. Can you build on it?', change: 0, column: 'summary' });

  // Withdrawn by its author.
  const p11 = await open(db, cy, { message: 'Add Japan', changes: [{ op: 'put', type: 'places', fields: { name: 'Japan', level: 'country' } }] }, go);
  await withdraw(db, cy, p11.num);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await seedExample(db);
  await db.end();
  console.log('example data added');
}
