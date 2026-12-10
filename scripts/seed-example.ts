// Fills an empty preview database with a little example data, so the browse page has something to show.
// It refuses to run if the canon already has any commit. Never run it against the real canon.
// Run: DATABASE_URL=postgres://... node scripts/seed-example.ts
import pg from 'pg';
import { change, type Author } from '../src/record.ts';

export async function seedExample(db: pg.Pool) {
  const n = (await db.query<{ n: string }>('SELECT count(*) AS n FROM ds.commits')).rows[0]!.n;
  if (Number(n) > 0) throw new Error('the canon is not empty; example data goes only into an empty preview');
  const by: Author = { person: 'example', name: 'Example data' };
  const ids: Record<string, string> = {};
  const w = await change(db, by, 'Start with places and laws', [
    { op: 'type_add', name: 'places', description: 'A country, state or other place that makes its own laws', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its common English name' },
      { name: 'level', datatype: 'enum', options: ['union', 'country', 'state'], required: true, description: 'What kind of place it is' },
      { name: 'part_of', datatype: 'link', to: 'places', description: 'The bigger place it belongs to, if any' }] },
    { op: 'type_add', name: 'laws', description: 'A law, regulation or order in force or proposed somewhere', fields: [
      { name: 'name', datatype: 'text', required: true, description: 'Its official name' },
      { name: 'where', datatype: 'link', to: 'places', required: true, description: 'The place it applies in' },
      { name: 'kind', datatype: 'enum', options: ['statute', 'regulation', 'executive_order', 'treaty'], required: true, description: 'What sort of law it is' },
      { name: 'year', datatype: 'integer', description: 'The year it passed' },
      { name: 'summary', datatype: 'text', description: 'What it does, in a few sentences' }] },
    { op: 'put', type: 'places', key: 'us', fields: { name: 'United States', level: 'country' } },
    { op: 'put', type: 'places', key: 'ca', fields: { name: 'California', level: 'state', part_of: '$us' } },
    { op: 'put', type: 'places', key: 'eu', fields: { name: 'European Union', level: 'union' } },
    { op: 'put', type: 'places', key: 'fr', fields: { name: 'France', level: 'country', part_of: '$eu' } },
    { op: 'put', type: 'laws', key: 'caa', fields: { name: 'Clean Air Act', where: '$us', kind: 'statute', year: 1963,
      summary: 'A federal law to control air pollution, later amended in big ways in 1970 and 1990.' } },
    { op: 'put', type: 'laws', key: 'ccpa', fields: { name: 'California Consumer Privacy Act', where: '$ca', kind: 'statute', year: 2018,
      summary: 'Gives people in California rights over the personal information businesses collect about them.' } },
    { op: 'put', type: 'laws', key: 'gdpr', fields: { name: 'General Data Protection Regulation', where: '$eu', kind: 'regulation', year: 2016,
      summary: 'Rules for how organizations handle the personal data of people in the EU. It has applied since May 25, 2018.' } },
    { op: 'put', type: 'laws', key: 'aia', fields: { name: 'AI Act', where: '$eu', kind: 'regulation', year: 2024,
      summary: 'Risk-based rules for AI systems sold or used in the EU.' } },
  ]);
  for (const r of w.records) ids[r.key!] = r.id;
  await change(db, by, 'Point the CCPA at the law it is most often compared with', [
    { op: 'put', record: ids.ccpa, base: 1, fields: {
      summary: `Gives people in California rights over the personal information businesses collect about them. Often compared with [[${ids.gdpr}|the EU's GDPR]].` } }]);
  await change(db, by, 'Use the full official name', [{ op: 'put', record: ids.aia, base: 1, fields: { name: 'Artificial Intelligence Act' } }]);
  await change(db, by, "Add France's 1978 data protection law", [
    { op: 'put', type: 'laws', fields: { name: 'Loi Informatique et Libertés', where: ids.fr, kind: 'statute', year: 1978,
      summary: `France's data protection law, one of the first in Europe. The [[${ids.gdpr}|GDPR]] later built on laws like it.` } }]);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await seedExample(db);
  await db.end();
  console.log('example data added');
}
