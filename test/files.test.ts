// Files: uploads named by their sha256, only kinds Mosaic can tell by their bytes, read by anyone, and attached to
// rows only through an edit proposal whose checks find the file. Against the real server on a throwaway database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { startDb, type TestDb } from './db.ts';
import { startServer } from './server.ts';
import { admin, land } from './land.ts';
import { NEED_VOUCH, newKey, signup, vouch } from '../src/accounts.ts';
import { cleanName, sniff, TYPES } from '../src/files.ts';
import { merge, open } from '../src/proposals.ts';
import { folderStore, sign } from '../src/store.ts';
import { MosaicError } from '../src/errors.ts';

let t: TestDb;
let srv: { base: string; filesDir: string; stop: () => Promise<void> };
let veeKey = '', unoKey = '';
let vee = { id: '', name: '' };

/** A zip with these files stored as they are: enough to look like a Word, Excel or PowerPoint file. */
export function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [], dir: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc32(d), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc32(d), 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, d); dir.push(c, n);
    at += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(dir);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(dir.length / 2, 8); e.writeUInt16LE(dir.length / 2, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, e]);
}

export const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a png')]);
const DOCX = zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': '<w:document/>' });
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function up(bytes: Buffer, name: string, key: string | null = veeKey, type = 'application/octet-stream') {
  const headers: Record<string, string> = { 'content-type': type };
  if (key) headers.authorization = `Bearer ${key}`;
  const r = await fetch(`${srv.base}/api/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers, body: new Uint8Array(bytes) });
  return { status: r.status, out: await r.json() as any };
}

before(async () => {
  t = await startDb();
  srv = await startServer(t.url);
  const v = await signup(t.db, { username: 'vee', name: 'Vee Example', password: 'correct horse' });
  const u = await signup(t.db, { username: 'uno', name: 'Uno Example', password: 'correct horse' });
  await vouch(t.db, { id: admin.person, username: 'admin', name: 'Admin', admin: true }, v.id);
  vee = { id: v.id, name: v.name };
  veeKey = (await newKey(t.db, v.id, 'test')).key;
  unoKey = (await newKey(t.db, u.id, 'test')).key;
});
after(async () => { await srv.stop(); await t.stop(); });

test('Mosaic tells a file by its bytes, never by the name it came with', () => {
  assert.equal(sniff(PDF, 'x.txt'), TYPES.pdf);
  assert.equal(sniff(PNG, 'photo.pdf'), TYPES.png);
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]), 'a.jpg'), TYPES.jpeg);
  assert.equal(sniff(Buffer.from('GIF89a....'), 'a.gif'), TYPES.gif);
  assert.equal(sniff(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]), 'a.webp'), TYPES.webp);
  assert.equal(sniff(DOCX, 'a.docx'), TYPES.docx);
  assert.equal(sniff(zip({ '[Content_Types].xml': '<Types/>', 'xl/workbook.xml': '<w/>' }), 'a.xlsx'), TYPES.xlsx);
  assert.equal(sniff(zip({ '[Content_Types].xml': '<Types/>', 'ppt/presentation.xml': '<p/>' }), 'a.pptx'), TYPES.pptx);
  assert.equal(sniff(Buffer.from('name,year\nAI Act,2024\n'), 'laws.csv'), TYPES.csv);
  assert.equal(sniff(Buffer.from('{"a": 1}'), 'a.json'), TYPES.json);
  assert.equal(sniff(Buffer.from('Notes from the hearing.'), 'notes.txt'), TYPES.text);
  assert.equal(sniff(Buffer.from('# Notes'), 'notes.md'), TYPES.text);
  const refused = (b: Buffer, n: string, re: RegExp) => assert.throws(() => sniff(b, n), (e: unknown) => e instanceof MosaicError && e.status === 400 && re.test(e.message));
  refused(Buffer.from('<html><script>alert(1)</script></html>'), 'page.html', /\.html file is not taken/);
  refused(Buffer.from('<svg onload="alert(1)"/>'), 'x.svg', /\.svg file is not taken/);
  refused(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]), 'tool.exe', /not taken/);
  refused(zip({ 'a.txt': 'hi' }), 'a.zip', /not a Word, Excel or PowerPoint/);
  refused(zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': '<w/>', 'word/vbaProject.bin': 'x' }), 'a.docm', /macros/);
  refused(Buffer.from('{not json'), 'a.json', /not valid JSON/);
  assert.equal(cleanName('../../etc/passwd'), 'passwd');
  assert.equal(cleanName('C:\\Users\\ada\\report\u0007.pdf'), 'report.pdf');
  assert.equal([...cleanName(`${'a'.repeat(300)}.pdf`)].length, 200);
  assert.ok(cleanName(`${'a'.repeat(300)}.pdf`).endsWith('.pdf'));
});

test('signing requests to S3 matches AWS\'s own worked example', () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html, "Example: GET Object". The key
  // id only names the key in the header and plays no part in the signature, so a placeholder stands in for it.
  const auth = sign({
    method: 'GET', path: '/test.txt', region: 'us-east-1', id: 'EXAMPLE_KEY_ID', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'x-amz-date': '20130524T000000Z' },
  });
  assert.equal(auth, 'AWS4-HMAC-SHA256 Credential=EXAMPLE_KEY_ID/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

test('a folder keeps bytes under their sha256', async () => {
  const s = folderStore(srv.filesDir + '-unit');
  const h = sha(PDF);
  assert.equal(await s.get(h), null);
  await s.put(h, PDF, TYPES.pdf);
  await s.put(h, PDF, TYPES.pdf);
  const chunks: Buffer[] = [];
  for await (const c of (await s.get(h))!) chunks.push(c as Buffer);
  assert.ok(Buffer.concat(chunks).equals(PDF));
  await assert.rejects(s.get('../etc/passwd'), /sha256/);
});

test('uploading: a vouched account, the same bytes are the same file, and each is logged', async () => {
  const a = await up(PDF, 'AI Act text.pdf');
  assert.equal(a.status, 200, JSON.stringify(a.out));
  assert.deepEqual([a.out.sha256, a.out.name, a.out.type, a.out.size, a.out.by.person, a.out.existed], [sha(PDF), 'AI Act text.pdf', 'application/pdf', PDF.length, vee.id, false]);
  assert.deepEqual(readdirSync(srv.filesDir), [sha(PDF)]);
  const again = await up(PDF, 'copy.pdf');
  assert.equal(again.status, 200);
  assert.deepEqual([again.out.sha256, again.out.name, again.out.existed], [sha(PDF), 'AI Act text.pdf', true]);
  assert.equal((await t.db.query('SELECT 1 FROM ds.files')).rowCount, 1);
  const ev = (await t.db.query<{ kind: string; account: string; target: string; detail: any }>("SELECT kind, account, target, detail FROM ev.events WHERE kind = 'upload' ORDER BY id")).rows;
  assert.deepEqual(ev.map((e) => [e.account, e.target, e.detail.existed]), [[vee.id, sha(PDF), false], [vee.id, sha(PDF), true]]);
  // What the page and the command line read about files.
  const r = await fetch(`${srv.base}/api/files?ids=${sha(PDF)},${'0'.repeat(64)},nonsense`);
  const meta = await r.json() as Record<string, any>;
  assert.deepEqual(Object.keys(meta), [sha(PDF)]);
  assert.equal(meta[sha(PDF)].name, 'AI Act text.pdf');
  // Kept like the canon: nothing changes or removes a file's row.
  await assert.rejects(t.admin.query("UPDATE ds.files SET name = 'x'"), /append-only/);
  await assert.rejects(t.db.query('DELETE FROM ds.files'), /permission denied|append-only/);
});

test('uploading is refused signed out, unvouched, too big, of a kind not taken, or not sent as bytes', async () => {
  assert.equal((await up(PNG, 'a.png', null)).status, 401);
  const u = await up(PNG, 'a.png', unoKey);
  assert.deepEqual([u.status, u.out.error], [403, NEED_VOUCH]);
  const big = await up(Buffer.concat([PDF, Buffer.alloc(25 * 1024 * 1024)]), 'big.pdf');
  assert.deepEqual([big.status, big.out.error], [413, 'a file is at most 25 MB']);
  const html = await up(Buffer.from('<html></html>'), 'x.html');
  assert.equal(html.status, 400);
  assert.match(html.out.error, /\.html file is not taken/);
  assert.equal((await up(PNG, 'a.png', veeKey, 'application/json')).status, 400);
  assert.match((await up(PNG, '', veeKey)).out.error, /name the file/);
  assert.equal((await up(Buffer.alloc(0), 'empty.txt')).out.error, 'that file is empty');
  assert.equal((await t.db.query('SELECT 1 FROM ds.files WHERE type = $1', ['image/png'])).rowCount, 0);
  // A browser on another site can't upload as you.
  const r = await fetch(`${srv.base}/api/files?name=a.png`, { method: 'POST', headers: { authorization: `Bearer ${veeKey}`, 'content-type': 'application/octet-stream', origin: 'https://evil.example' }, body: new Uint8Array(PNG) });
  assert.equal(r.status, 403);
});

test('reading a file: no account, its own type, open or download, never sniffed, cached an hour', async () => {
  const png = (await up(PNG, 'chart.png')).out;
  const docx = (await up(DOCX, 'memo "final".docx')).out;
  const csv = (await up(Buffer.from('a,b\n1,2\n'), 'data.csv')).out;
  const get = (h: string, headers: Record<string, string> = {}) => fetch(`${srv.base}/api/files/${h}`, { headers });
  const p = await get(sha(PDF));
  assert.equal(p.status, 200);
  assert.ok(Buffer.from(await p.arrayBuffer()).equals(PDF));
  assert.equal(p.headers.get('content-type'), 'application/pdf');
  assert.equal(p.headers.get('content-disposition'), `inline; filename="AI Act text.pdf"; filename*=UTF-8''AI%20Act%20text.pdf`);
  assert.equal(p.headers.get('x-content-type-options'), 'nosniff');
  // Kept an hour at most, since a redaction can stop the bytes being sent (src/redact.ts).
  assert.equal(p.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(p.headers.get('etag'), `"${sha(PDF)}"`);
  const i = await get(png.sha256);
  assert.equal(i.headers.get('content-type'), 'image/png');
  assert.match(i.headers.get('content-disposition')!, /^inline;/);
  assert.match(i.headers.get('content-security-policy')!, /sandbox/);
  const d = await get(docx.sha256);
  assert.equal(d.headers.get('content-type'), TYPES.docx);
  assert.equal(d.headers.get('content-disposition'), `attachment; filename="memo _final_.docx"; filename*=UTF-8''memo%20%22final%22.docx`);
  const c = await get(csv.sha256);
  assert.equal(c.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.match(c.headers.get('content-disposition')!, /^attachment;/);
  assert.equal((await get(sha(PDF), { 'if-none-match': `"${sha(PDF)}"` })).status, 304);
  const head = await fetch(`${srv.base}/api/files/${sha(PDF)}`, { method: 'HEAD' });
  assert.deepEqual([head.status, head.headers.get('content-length')], [200, String(PDF.length)]);
  assert.equal((await get('0'.repeat(64))).status, 404);
  assert.equal((await get('not-a-sha')).status, 404);
  const reads = (await t.db.query<{ account: string | null; target: string }>("SELECT account, target FROM ev.events WHERE kind = 'read_file'")).rows;
  assert.ok(reads.length >= 5 && reads.every((x) => x.account === null));
});

test('a row gets a file only through a proposal, whose checks find the file', async () => {
  await land(t.db, admin, 'Add sources', [
    { op: 'type_add', name: 'sources', description: 'A document something in Mosaic comes from', fields: [
      { name: 'title', datatype: 'text', required: true, description: 'What the document is called' },
      { name: 'document', datatype: 'file', description: 'The document itself' },
      { name: 'pages', datatype: 'files', max_length: 3, description: 'Scans of its pages' }] },
  ]);
  const ada = { person: vee.id, name: vee.name };
  const never = 'f'.repeat(64);
  const bad = await open(t.db, ada, { message: 'A source with a file nobody uploaded', changes: [{ op: 'put', type: 'sources', fields: { title: 'Ghost', document: never } }] }, { noWait: true });
  assert.equal(bad.checks.ok, false);
  assert.match(bad.checks.problems[0]!.message, new RegExp(`document names file ${never}, which was never uploaded; upload it first`));
  const notSha = await open(t.db, ada, { message: 'Not a sha', changes: [{ op: 'put', type: 'sources', fields: { title: 'X', pages: ['report.pdf'] } }] }, { noWait: true });
  assert.match(notSha.checks.problems[0]!.message, /pages must be different files/);
  const pngSha = sha(PNG);
  const good = await open(t.db, ada, { message: 'The AI Act, with its text', changes: [{ op: 'put', type: 'sources', fields: { title: 'AI Act', document: sha(PDF), pages: [pngSha] } }] }, { noWait: true });
  assert.deepEqual(good.checks, { ok: true, problems: [] });
  const m = await merge(t.db, admin, good.num);
  const id = m.commit.records[0]!.id;
  const row = await (await fetch(`${srv.base}/api/row/${id}`)).json() as any;
  assert.deepEqual(row.fields, { title: 'AI Act', document: sha(PDF), pages: [pngSha] });
  const prop = await (await fetch(`${srv.base}/api/proposal/${good.num}`)).json() as any;
  assert.deepEqual(Object.fromEntries(prop.changes[0].fields.map((f: any) => [f.column, f.after])), { title: 'AI Act', document: sha(PDF), pages: [pngSha] });
});
