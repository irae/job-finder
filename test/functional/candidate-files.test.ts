import t from 'tap';
import { inject } from 'light-my-request';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { open } from 'node:fs/promises';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { CandidateFiles } from '../../src/store/candidate-files.ts';
import { testApp } from './helpers.ts';

type Listed = { name: string; size: number; uploadedAt: string };

const pdf = (text: string) => Buffer.from(`%PDF-1.7\n${text}\n%%EOF\n`);

function upload(app: ReturnType<typeof testApp>, name: string, body: Buffer, localTime = '2026-11-28T09:15:30') {
  return inject(app.handler, {
    method: 'POST',
    url: `/api/candidate/files?${new URLSearchParams({ name, localTime })}`,
    headers: { 'content-type': 'application/pdf' },
    payload: body,
  });
}

const list = async (app: ReturnType<typeof testApp>) =>
  (await inject(app.handler, { method: 'GET', url: '/api/candidate/files' })).json().files as Listed[];

t.test('uploads a PDF under its normalized name and lists it', async t => {
  const app = testApp(t);
  t.same(await list(app), []);
  const bytes = pdf('resume');
  const response = await upload(app, 'Jane: Résumé.PDF', bytes);
  t.equal(response.statusCode, 201, response.body);
  const body = response.json();
  t.equal(body.file.name, 'Jane- Résumé.pdf');
  t.equal(body.file.size, bytes.length);
  t.equal(body.clashesWith, null);
  t.same(readFileSync(join(app.dataDir, 'candidate-files', 'Jane- Résumé.pdf')), bytes);
  const files = await list(app);
  t.same(files.map(file => [file.name, file.size]), [['Jane- Résumé.pdf', bytes.length]]);
  t.ok(Math.abs(Date.parse(files[0]!.uploadedAt) - Date.now()) < 60_000);
});

t.test('rejects non-PDF uploads', async t => {
  const app = testApp(t);
  const wrongExtension = await upload(app, 'resume.docx', pdf('x'));
  t.equal(wrongExtension.statusCode, 400);
  t.match(wrongExtension.json().error, /\.pdf/);
  const wrongBody = await upload(app, 'resume.pdf', Buffer.from('<html>not a pdf</html>'));
  t.equal(wrongBody.statusCode, 400);
  t.match(wrongBody.json().error, /PDF/);
  const empty = await upload(app, 'resume.pdf', Buffer.alloc(0));
  t.equal(empty.statusCode, 400);
  const wrongType = await inject(app.handler, {
    method: 'POST', url: '/api/candidate/files?name=a.pdf&localTime=2026-11-28T09:15:30',
    headers: { 'content-type': 'text/plain' }, payload: pdf('x'),
  });
  t.equal(wrongType.statusCode, 415);
  const noTime = await inject(app.handler, {
    method: 'POST', url: '/api/candidate/files?name=a.pdf',
    headers: { 'content-type': 'application/pdf' }, payload: pdf('x'),
  });
  t.equal(noTime.statusCode, 400);
  t.same(await list(app), []);
});

t.test('rejects uploads over 10 MB and accepts exactly 10 MB', async t => {
  const app = testApp(t);
  const limit = 10 * 1024 * 1024;
  const over = Buffer.concat([pdf('big'), Buffer.alloc(limit)]);
  const response = await upload(app, 'big.pdf', over);
  t.equal(response.statusCode, 413);
  t.same(await list(app), []);
  const exact = Buffer.concat([pdf('exact'), Buffer.alloc(limit - pdf('exact').length)]);
  t.equal((await upload(app, 'exact.pdf', exact)).statusCode, 201);
});

t.test('a clashing name is saved with the browser local time and reports the original', async t => {
  const app = testApp(t);
  t.equal((await upload(app, 'CV.pdf', pdf('old'))).statusCode, 201);
  const response = await upload(app, 'cv.PDF', pdf('new'), '2026-11-28T21:05:09');
  t.equal(response.statusCode, 201, response.body);
  t.same(response.json().clashesWith, 'CV.pdf');
  t.equal(response.json().file.name, 'CV (2026-11-28T21-05-09).pdf');
  t.same(readdirSync(join(app.dataDir, 'candidate-files')).sort(), ['CV (2026-11-28T21-05-09).pdf', 'CV.pdf']);
  const again = await upload(app, 'cv.pdf', pdf('newer'), '2026-11-28T21:05:09');
  t.equal(again.json().clashesWith, 'CV.pdf');
  t.equal(again.json().file.name, 'CV (2026-11-28T21-05-09-2).pdf');
  const badTime = await upload(app, 'cv.pdf', pdf('x'), '2026-11-28 21:05');
  t.equal(badTime.statusCode, 400);
});

t.test('Replace deletes the original and gives the new file its name; Keep both leaves both', async t => {
  const app = testApp(t);
  await upload(app, 'CV.pdf', pdf('old'));
  const clash = (await upload(app, 'cv.pdf', pdf('new'), '2026-11-28T21:05:09')).json();
  const replaced = await inject(app.handler, {
    method: 'POST', url: '/api/candidate/files/replace',
    payload: { name: clash.file.name, original: clash.clashesWith },
  });
  t.equal(replaced.statusCode, 200, replaced.body);
  t.equal(replaced.json().file.name, 'CV.pdf');
  t.same((await list(app)).map(file => file.name), ['CV.pdf']);
  t.same(readFileSync(join(app.dataDir, 'candidate-files', 'CV.pdf')), pdf('new'));

  const kept = (await upload(app, 'CV.pdf', pdf('third'), '2026-11-29T08:00:00')).json();
  t.same((await list(app)).map(file => file.name).sort(), ['CV (2026-11-29T08-00-00).pdf', 'CV.pdf']);
  t.equal(kept.clashesWith, 'CV.pdf');

  for (const payload of [
    { name: '../x.pdf', original: 'CV.pdf' },
    { name: kept.file.name, original: '../escape.pdf' },
    { name: 'missing.pdf', original: 'CV.pdf' },
    { name: kept.file.name, original: kept.file.name },
  ]) {
    const response = await inject(app.handler, { method: 'POST', url: '/api/candidate/files/replace', payload });
    t.ok([400, 404].includes(response.statusCode), `rejected ${JSON.stringify(payload)}: ${response.statusCode}`);
  }
  t.same((await list(app)).map(file => file.name).sort(), ['CV (2026-11-29T08-00-00).pdf', 'CV.pdf']);

  await upload(app, 'Cover letter.pdf', pdf('letter'));
  await upload(app, 'Gone (2026-11-29T09-00-00).pdf', pdf('orphan'));
  for (const [payload, status] of [
    [{ name: 'Cover letter.pdf', original: 'CV.pdf' }, 400],
    [{ name: kept.file.name, original: 'Cover letter.pdf' }, 400],
    [{ name: 'Gone (2026-11-29T09-00-00).pdf', original: 'Gone.pdf' }, 404],
  ] as const) {
    const response = await inject(app.handler, { method: 'POST', url: '/api/candidate/files/replace', payload });
    t.equal(response.statusCode, status, `rejected ${JSON.stringify(payload)}`);
  }
  t.same((await list(app)).map(file => file.name).sort(),
    ['CV (2026-11-29T08-00-00).pdf', 'CV.pdf', 'Cover letter.pdf', 'Gone (2026-11-29T09-00-00).pdf']);
  t.same(readFileSync(join(app.dataDir, 'candidate-files', 'CV.pdf')), pdf('new'));
});

t.test('Replace works when the clashing upload spells the name with longer UTF-8 case variants', async t => {
  const app = testApp(t);
  const original = `${'Ⱥ'.repeat(65)}.pdf`;
  await upload(app, original, pdf('old'));
  const clash = (await upload(app, `${'ⱥ'.repeat(65)}.pdf`, pdf('new'))).json();
  t.equal(clash.clashesWith, original);
  t.equal(clash.file.name, `${'Ⱥ'.repeat(65)} (2026-11-28T09-15-30).pdf`);
  const replaced = await inject(app.handler, {
    method: 'POST', url: '/api/candidate/files/replace', payload: { name: clash.file.name, original },
  });
  t.equal(replaced.statusCode, 200, replaced.body);
  t.same((await list(app)).map(file => file.name), [original]);
  t.same(readFileSync(join(app.dataDir, 'candidate-files', original)), pdf('new'));
});

t.test('lists files newest first with size and upload time, ignoring anything but plain PDFs', async t => {
  const app = testApp(t);
  await upload(app, 'a.pdf', pdf('a'));
  await upload(app, 'b.pdf', pdf('bb'));
  await upload(app, 'c.pdf', pdf('ccc'));
  const dir = join(app.dataDir, 'candidate-files');
  utimesSync(join(dir, 'a.pdf'), new Date('2026-11-20T10:00:00Z'), new Date('2026-11-20T10:00:00Z'));
  utimesSync(join(dir, 'b.pdf'), new Date('2026-11-25T10:00:00Z'), new Date('2026-11-25T10:00:00Z'));
  utimesSync(join(dir, 'c.pdf'), new Date('2026-11-22T10:00:00Z'), new Date('2026-11-22T10:00:00Z'));
  writeFileSync(join(dir, 'notes.md'), '# notes');
  mkdirSync(join(dir, 'nested.pdf'));
  writeFileSync(join(app.dataDir, 'outside.pdf'), pdf('outside'));
  symlinkSync(join(app.dataDir, 'outside.pdf'), join(dir, 'link.pdf'));
  const files = await list(app);
  t.same(files, [
    { name: 'b.pdf', size: pdf('bb').length, uploadedAt: '2026-11-25T10:00:00.000Z' },
    { name: 'c.pdf', size: pdf('ccc').length, uploadedAt: '2026-11-22T10:00:00.000Z' },
    { name: 'a.pdf', size: pdf('a').length, uploadedAt: '2026-11-20T10:00:00.000Z' },
  ]);
});

t.test('opens a file inline as a PDF', async t => {
  const app = testApp(t);
  await upload(app, 'Jane Résumé.pdf', pdf('inline'));
  const response = await inject(app.handler, { method: 'GET', url: `/api/candidate/files/${encodeURIComponent('Jane Résumé.pdf')}` });
  t.equal(response.statusCode, 200);
  t.equal(response.headers['content-type'], 'application/pdf');
  t.equal(response.headers['x-content-type-options'], 'nosniff');
  t.match(response.headers['content-disposition'], /^inline; filename="Jane R_sum_\.pdf"; filename\*=UTF-8''Jane%20R%C3%A9sum%C3%A9\.pdf$/);
  t.same(response.rawPayload, pdf('inline'));
  const missing = await inject(app.handler, { method: 'GET', url: '/api/candidate/files/none.pdf' });
  t.equal(missing.statusCode, 404);
});

t.test('a file deleted after its name is checked opens as 404', async t => {
  const app = testApp(t);
  await upload(app, 'gone.pdf', pdf('gone'));
  const checked = CandidateFiles.prototype.path;
  CandidateFiles.prototype.path = function (name) {
    const path = checked.call(this, name);
    unlinkSync(path);
    return path;
  };
  t.teardown(() => { CandidateFiles.prototype.path = checked; });
  const response = await inject(app.handler, { method: 'GET', url: '/api/candidate/files/gone.pdf' });
  t.equal(response.statusCode, 404, response.body);
  t.match(response.json(), { error: 'Candidate file not found' });
});

t.test('an aborted download closes the file', async t => {
  const app = testApp(t);
  const dir = join(app.dataDir, 'candidate-files');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'big.pdf'), Buffer.concat([pdf('big'), Buffer.alloc(32 * 1024 * 1024)]));
  const probe = await open(join(dir, 'big.pdf'));
  const FileHandle = probe.constructor as { prototype: { stat: () => Promise<unknown> } };
  await probe.close();
  const stat = FileHandle.prototype.stat;
  const opened: { fd: number }[] = [];
  FileHandle.prototype.stat = function (this: { fd: number }) { opened.push(this); return stat.call(this); };
  t.teardown(() => { FileHandle.prototype.stat = stat; });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.teardown(() => new Promise<void>(resolve => app.server.close(() => resolve())));
  const { port } = app.server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => {
    const request = get(`http://127.0.0.1:${port}/api/candidate/files/big.pdf`, response => {
      response.once('data', () => { request.destroy(); resolve(); });
    });
    request.on('error', error => { if (!request.destroyed) reject(error); });
  });
  const closed = () => opened.length === 1 && opened[0]!.fd === -1;
  for (let i = 0; i < 100 && !closed(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  t.ok(closed(), 'the file handle is closed');
});

t.test('deletes a file', async t => {
  const app = testApp(t);
  await upload(app, 'a.pdf', pdf('a'));
  await upload(app, 'b.pdf', pdf('b'));
  const response = await inject(app.handler, { method: 'DELETE', url: '/api/candidate/files/a.pdf' });
  t.equal(response.statusCode, 200, response.body);
  t.same((await list(app)).map(file => file.name), ['b.pdf']);
  t.equal((await inject(app.handler, { method: 'DELETE', url: '/api/candidate/files/a.pdf' })).statusCode, 404);
});

t.test('every name parameter must be a plain PDF directly inside candidate-files', async t => {
  const app = testApp(t);
  await upload(app, 'keep.pdf', pdf('keep'));
  mkdirSync(join(app.dataDir, 'candidate-files', 'sub.pdf'));
  writeFileSync(join(app.dataDir, 'secret.pdf'), pdf('secret'));
  symlinkSync(join(app.dataDir, 'secret.pdf'), join(app.dataDir, 'candidate-files', 'link.pdf'));
  for (const name of ['..%2Fsecret.pdf', '%2E%2E%2Fsecret.pdf', 'sub.pdf%2F..%2F..%2Fsecret.pdf', '..%5Csecret.pdf', 'link.pdf', 'sub.pdf', 'keep.md', '..', '.', 'a%00.pdf']) {
    for (const method of ['GET', 'DELETE'] as const) {
      const response = await inject(app.handler, { method, url: `/api/candidate/files/${name}` });
      t.ok([400, 404].includes(response.statusCode), `${method} ${name}: ${response.statusCode}`);
    }
  }
  t.ok(existsSync(join(app.dataDir, 'secret.pdf')));
  t.ok(existsSync(join(app.dataDir, 'candidate-files', 'link.pdf')));
  t.same((await list(app)).map(file => file.name), ['keep.pdf']);
});
