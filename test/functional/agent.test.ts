import t from 'tap';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { createApp, type AppOptions } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { openSse, seedJobPage, testApp } from './helpers.ts';

async function listen(app: ReturnType<typeof createApp>, t: { teardown: (cb: () => void) => unknown }) {
  app.attachWebSocket(app.server);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.teardown(() => new Promise<void>(resolve => app.server.close(() => resolve())));
  const { port } = app.server.address() as AddressInfo;
  return { httpUrl: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}/api/agent/ws` };
}

function connectWs(url: string) {
  const ws = new WebSocket(url);
  const queue: Record<string, unknown>[] = [];
  const waiters: ((msg: Record<string, unknown>) => void)[] = [];
  ws.on('message', data => {
    const parsed = JSON.parse(String(data)) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter) waiter(parsed);
    else queue.push(parsed);
  });
  const opened = once(ws, 'open');
  return {
    ws,
    async send(msg: unknown) {
      await opened;
      ws.send(JSON.stringify(msg));
    },
    async next(): Promise<Record<string, unknown>> {
      if (queue.length) return queue.shift()!;
      return new Promise(resolve => waiters.push(resolve));
    },
    closed: once(ws, 'close'),
  };
}

t.test('OTP handshake, SSE broadcasts, 12h token persistence across restart, single-slot guard, and disconnect revocation', async t => {
  let now = Date.parse('2026-11-24T20:00:00.000Z');
  const options: AppOptions = { agentTiming: { now: () => now } };
  const app = testApp(t, options);
  const { httpUrl, wsUrl } = await listen(app, t);

  mkdirSync(join(app.dataDir, 'profile'), { recursive: true });
  writeFileSync(join(app.dataDir, 'profile', 'cv.md'), '# Jane Doe\nStaff Engineer');
  writeFileSync(join(app.dataDir, 'preferences.md'), 'Remote only');

  const sse = openSse(`${httpUrl}/api/agent/stream`);
  t.teardown(() => sse.close());
  t.same(await sse.next(), { status: 'disconnected' });

  const client = connectWs(wsUrl);
  await client.send({ type: 'auth:request', name: 'Test Agent' });
  const otpReq = await client.next();
  t.equal(otpReq.type, 'auth:otp_required');
  t.equal(typeof otpReq.expiresAt, 'string');

  const handshake = await sse.next();
  t.equal(handshake.status, 'handshake');
  t.equal(handshake.name, 'Test Agent');
  t.match(String(handshake.otp), /^\d{6}$/);

  const wrongOtp = handshake.otp === '000000' ? '000001' : '000000';
  await client.send({ type: 'auth:verify', otp: wrongOtp });
  const bad = await client.next();
  t.equal(bad.type, 'auth:error');
  t.equal(bad.attemptsRemaining, 4);

  await client.send({ type: 'auth:verify', otp: handshake.otp });
  const ok = await client.next();
  t.equal(ok.type, 'auth:ok');
  t.match(String(ok.token), /^[0-9a-f]{64}$/);
  t.equal(ok.expiresAt, '2026-11-25T08:00:00.000Z');
  t.equal(ok.profile, '# Jane Doe\nStaff Engineer');
  t.equal(ok.preferences, 'Remote only');

  const connected = await sse.next();
  t.equal(connected.status, 'connected');
  t.equal(connected.name, 'Test Agent');
  t.equal(typeof connected.connectedAt, 'string');

  const intruder = connectWs(wsUrl);
  await intruder.send({ type: 'auth:request', name: 'Intruder' });
  const rejected = await intruder.next();
  t.equal(rejected.type, 'auth:error');
  await intruder.closed;

  client.ws.close();
  await client.closed;
  t.same(await sse.next(), { status: 'disconnected' });

  await app.close();

  const restarted = createApp(app.dataDir, options);
  t.teardown(() => restarted.close());
  const { httpUrl: httpUrl2, wsUrl: wsUrl2 } = await listen(restarted, t);

  const sse2 = openSse(`${httpUrl2}/api/agent/stream`);
  t.teardown(() => sse2.close());
  t.same(await sse2.next(), { status: 'disconnected' });

  const reconnected = connectWs(wsUrl2);
  await reconnected.send({ type: 'auth', token: ok.token });
  const reconnOk = await reconnected.next();
  t.equal(reconnOk.type, 'auth:ok');
  t.equal(reconnOk.expiresAt, '2026-11-25T08:00:00.000Z');
  t.equal(reconnOk.profile, '# Jane Doe\nStaff Engineer');
  t.equal(reconnOk.preferences, 'Remote only');
  const reconnState = await sse2.next();
  t.equal(reconnState.status, 'connected');
  t.equal(reconnState.name, 'Test Agent');

  const disconnectRes = await fetch(`${httpUrl2}/api/agent/disconnect`, { method: 'POST' });
  t.equal(disconnectRes.status, 200);
  await reconnected.closed;
  t.same(await sse2.next(), { status: 'disconnected' });

  const afterRevoke = connectWs(wsUrl2);
  await afterRevoke.send({ type: 'auth', token: ok.token });
  const revokeErr = await afterRevoke.next();
  t.equal(revokeErr.type, 'auth:error');
  await afterRevoke.closed;
});

t.test('OTP attempt limit and TTL expiry close the handshake socket', async t => {
  let now = Date.parse('2026-11-24T20:00:00.000Z');
  const app = testApp(t, { agentTiming: { now: () => now, otpTtlMs: 180_000 } });
  const { httpUrl, wsUrl } = await listen(app, t);

  const sse = openSse(`${httpUrl}/api/agent/stream`);
  t.teardown(() => sse.close());
  await sse.next();

  const c1 = connectWs(wsUrl);
  await c1.send({ type: 'auth:request' });
  await c1.next();
  const hs1 = await sse.next();
  const wrong1 = hs1.otp === '111111' ? '222222' : '111111';
  for (let remaining = 4; remaining >= 0; remaining--) {
    await c1.send({ type: 'auth:verify', otp: wrong1 });
    const err = await c1.next();
    t.equal(err.type, 'auth:error');
    t.equal(err.attemptsRemaining, remaining);
  }
  await c1.closed;
  t.same(await sse.next(), { status: 'disconnected' });

  const c2 = connectWs(wsUrl);
  await c2.send({ type: 'auth:request' });
  await c2.next();
  const hs2 = await sse.next();
  now += 180_001;
  await c2.send({ type: 'auth:verify', otp: hs2.otp });
  const expired = await c2.next();
  t.equal(expired.type, 'auth:error');
  await c2.closed;
  t.same(await sse.next(), { status: 'disconnected' });
});

async function pairAgent(httpUrl: string, wsUrl: string, name = 'Paired Agent') {
  const sse = openSse(`${httpUrl}/api/agent/stream`);
  await sse.next();
  const client = connectWs(wsUrl);
  await client.send({ type: 'auth:request', name });
  await client.next();
  const hs = await sse.next();
  await client.send({ type: 'auth:verify', otp: hs.otp });
  const ok = await client.next();
  await sse.next();
  sse.close();
  return { client, token: String(ok.token), authOk: ok };
}

t.test('attachWebSocket leaves non-agent WS upgrade paths untouched and cancels handshake on disconnect', async t => {
  let now = Date.parse('2026-11-24T20:00:00.000Z');
  const app = testApp(t, { agentTiming: { now: () => now } });
  const { httpUrl, wsUrl } = await listen(app, t);

  const otherWss = new WebSocketServer({ noServer: true });
  t.teardown(() => otherWss.close());
  app.server.on('upgrade', (req, socket, head) => {
    if (req.url === '/vite-hmr') {
      otherWss.handleUpgrade(req, socket, head, ws => ws.send('hmr-ok'));
    }
  });
  const hmr = new WebSocket(wsUrl.replace('/api/agent/ws', '/vite-hmr'));
  t.teardown(() => hmr.terminate());
  const [msg] = await once(hmr, 'message');
  t.equal(String(msg), 'hmr-ok');

  const sse = openSse(`${httpUrl}/api/agent/stream`);
  t.teardown(() => sse.close());
  await sse.next();
  const c = connectWs(wsUrl);
  await c.send({ type: 'auth:request' });
  await c.next();
  const hs = await sse.next();
  t.equal(hs.status, 'handshake');

  const res = await fetch(`${httpUrl}/api/agent/disconnect`, { method: 'POST' });
  t.equal(res.status, 200);
  await c.closed;
  t.same(await sse.next(), { status: 'disconnected' });

  const { client, token } = await pairAgent(httpUrl, wsUrl);
  client.ws.close();
  await client.closed;
  now += 12 * 60 * 60 * 1000 + 1;
  const expired = connectWs(wsUrl);
  await expired.send({ type: 'auth', token });
  const err = await expired.next();
  t.equal(err.type, 'auth:error');
  await expired.closed;
});

t.test('POST /api/jobs/:id/apply dispatches stripped JobDetail without profile/preferences, marks read, and enforces 15s per-URL cooldown', async t => {
  let now = Date.parse('2026-11-24T20:00:00.000Z');
  const app = testApp(t, { agentTiming: { now: () => now } });
  const { httpUrl, wsUrl } = await listen(app, t);

  mkdirSync(join(app.dataDir, 'profile'), { recursive: true });
  writeFileSync(join(app.dataDir, 'profile', 'cv.md'), '# Jane Doe\nSenior Engineer');
  writeFileSync(join(app.dataDir, 'preferences.md'), 'Remote only, $180k+');

  const url1 = 'https://example.com/jobs/apply-1';
  const url2 = 'https://example.com/jobs/apply-2';
  const intakeRes = await fetch(`${httpUrl}/api/intake`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      source: 'test',
      jobs: [
        { url: url1, title: 'Staff Engineer', company: 'Acme', remote: true, minYearsExp: 6 },
        { url: url2, title: 'Backend Engineer', company: 'Beta', remote: false },
      ],
    }),
  });
  t.equal(intakeRes.status, 200);
  seedJobPage(app, url1, 'Build distributed systems at Acme.');
  seedJobPage(app, url2, 'Build APIs at Beta.');

  const id1 = encodeJobId(url1);
  const id2 = encodeJobId(url2);

  const missing = await fetch(`${httpUrl}/api/jobs/${encodeJobId('https://example.com/nope')}/apply`, { method: 'POST' });
  t.equal(missing.status, 404);

  const disconnected = await fetch(`${httpUrl}/api/jobs/${id1}/apply`, { method: 'POST' });
  t.equal(disconnected.status, 409);

  const { client, authOk } = await pairAgent(httpUrl, wsUrl);
  t.teardown(() => client.ws.close());
  t.equal(authOk.profile, '# Jane Doe\nSenior Engineer');
  t.equal(authOk.preferences, 'Remote only, $180k+');

  const apply1 = await fetch(`${httpUrl}/api/jobs/${id1}/apply`, { method: 'POST' });
  t.equal(apply1.status, 200);
  const apply1Body = await apply1.json() as { ok: boolean; sentAt: string };
  t.equal(apply1Body.ok, true);
  t.equal(apply1Body.sentAt, '2026-11-24T20:00:00.000Z');

  const wsMsg = await client.next();
  t.equal(wsMsg.type, 'apply');
  t.equal(wsMsg.sentAt, '2026-11-24T20:00:00.000Z');
  t.equal(Object.hasOwn(wsMsg, 'profile'), false);
  t.equal(Object.hasOwn(wsMsg, 'preferences'), false);
  const job = wsMsg.job as Record<string, unknown>;
  t.equal(job.id, id1);
  t.equal(job.url, url1);
  t.equal(job.title, 'Staff Engineer');
  t.equal(job.description, 'Build distributed systems at Acme.');
  t.equal(job.minYearsExp, 6);
  for (const stripped of ['judgments', 'finalScore', 'finalScoreStale', 'lastJudged', 'incomplete', 'state']) {
    t.equal(Object.hasOwn(job, stripped), false, `stripped ${stripped}`);
  }

  const detailRes = await fetch(`${httpUrl}/api/jobs/${id1}`);
  const detailBody = await detailRes.json() as { job: { read: boolean } };
  t.equal(detailBody.job.read, true);

  const cooldown = await fetch(`${httpUrl}/api/jobs/${id1}/apply`, { method: 'POST' });
  t.equal(cooldown.status, 429);

  const otherUrl = await fetch(`${httpUrl}/api/jobs/${id2}/apply`, { method: 'POST' });
  t.equal(otherUrl.status, 200);
  const wsMsg2 = await client.next();
  t.equal((wsMsg2.job as Record<string, unknown>).url, url2);

  now += 15_000;
  const afterCooldown = await fetch(`${httpUrl}/api/jobs/${id1}/apply`, { method: 'POST' });
  t.equal(afterCooldown.status, 200);
});

t.test('POST /api/jobs/:id/apply-proof enforces Bearer auth, validates object body, writes proof JSON, and marks Job Applied', async t => {
  let now = Date.parse('2026-11-24T20:00:00.000Z');
  const app = testApp(t, { agentTiming: { now: () => now } });
  const { httpUrl, wsUrl } = await listen(app, t);

  const url = 'https://example.com/jobs/proof-1';
  await fetch(`${httpUrl}/api/intake`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'test', jobs: [{ url, title: 'Engineer', company: 'Acme' }] }),
  });
  const id = encodeJobId(url);

  const unauth = await fetch(`${httpUrl}/api/jobs/${id}/apply-proof`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ notes: 'hi' }),
  });
  t.equal(unauth.status, 401);

  const { client, token } = await pairAgent(httpUrl, wsUrl);
  t.teardown(() => client.ws.close());

  const badBody = await fetch(`${httpUrl}/api/jobs/${id}/apply-proof`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(['not', 'an', 'object']),
  });
  t.equal(badBody.status, 400);

  const missingJob = await fetch(`${httpUrl}/api/jobs/${encodeJobId('https://example.com/missing')}/apply-proof`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ notes: 'ok' }),
  });
  t.equal(missingJob.status, 404);

  const proof = {
    submittedAt: '2026-11-24T20:05:00.000Z',
    url,
    fields: { name: 'Jane Doe' },
    notes: 'Submitted after review',
    extraData: { confirmationId: 'ABC-123' },
  };
  const okRes = await fetch(`${httpUrl}/api/jobs/${id}/apply-proof`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(proof),
  });
  t.equal(okRes.status, 200);
  const okBody = await okRes.json() as { id: string; applied: boolean; appliedAt: string; proofPath: string };
  t.equal(okBody.id, id);
  t.equal(okBody.applied, true);
  t.equal(typeof okBody.appliedAt, 'string');
  t.match(okBody.proofPath, /^apply-proofs\/[0-9a-f]{64}-.*\.json$/);
  const proofFullPath = join(app.dataDir, okBody.proofPath);
  t.same(JSON.parse(readFileSync(proofFullPath, 'utf8')), proof);
  if (process.platform !== 'win32') {
    t.equal(statSync(join(app.dataDir, 'apply-proofs')).mode & 0o777, 0o700);
    t.equal(statSync(proofFullPath).mode & 0o777, 0o600);
  }

  const detailRes = await fetch(`${httpUrl}/api/jobs/${id}`);
  const detailBody = await detailRes.json() as { job: { applied: boolean; appliedAt: string | null } };
  t.equal(detailBody.job.applied, true);
  t.equal(detailBody.job.appliedAt, okBody.appliedAt);

  now += 12 * 60 * 60 * 1000 + 1;
  const expiredRes = await fetch(`${httpUrl}/api/jobs/${id}/apply-proof`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(proof),
  });
  t.equal(expiredRes.status, 401);
});

t.test('GET /api/agent/candidate-files and /download serve candidate-files, ignore data/profile, and block traversal or symlink escapes', async t => {
  const app = testApp(t);
  const { httpUrl, wsUrl } = await listen(app, t);

  const unauthList = await fetch(`${httpUrl}/api/agent/candidate-files`);
  t.equal(unauthList.status, 401);
  const unauthDownload = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=resume.pdf`);
  t.equal(unauthDownload.status, 401);

  const { client, token } = await pairAgent(httpUrl, wsUrl);
  t.teardown(() => client.ws.close());
  const headers = { authorization: `Bearer ${token}` };

  const profileDir = join(app.dataDir, 'profile');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'old-resume.pdf'), '%PDF-1.4\nOLD');

  const emptyRes = await fetch(`${httpUrl}/api/agent/candidate-files`, { headers });
  t.equal(emptyRes.status, 200);
  t.same(await emptyRes.json(), { files: [] });

  const filesDir = join(app.dataDir, 'candidate-files');
  mkdirSync(join(filesDir, 'nested'), { recursive: true });
  const pdfBytes = Buffer.from('%PDF-1.4\n%fake-pdf-bytes\n');
  const upperPdfBytes = Buffer.from('%PDF-1.4\n%upper-pdf\n');
  writeFileSync(join(filesDir, 'resume.pdf'), pdfBytes);
  writeFileSync(join(filesDir, 'PORTFOLIO.PDF'), upperPdfBytes);
  writeFileSync(join(filesDir, 'nested', 'hidden.pdf'), pdfBytes);
  writeFileSync(join(filesDir, 'notes.md'), '# Notes');
  const secretOutside = join(app.dataDir, 'secret.pdf');
  writeFileSync(secretOutside, '%PDF-1.4\nSECRET');
  symlinkSync(secretOutside, join(filesDir, 'escape.pdf'));

  const listRes = await fetch(`${httpUrl}/api/agent/candidate-files`, { headers });
  t.equal(listRes.status, 200);
  const listed = await listRes.json() as { files: Array<{ path: string; size: number; modifiedAt: string }> };
  t.same(listed.files.map(f => f.path), ['PORTFOLIO.PDF', 'resume.pdf']);
  t.equal(listed.files[0]!.size, upperPdfBytes.length);
  t.equal(listed.files[1]!.size, pdfBytes.length);
  t.equal(typeof listed.files[0]!.modifiedAt, 'string');

  const dlRes = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=PORTFOLIO.PDF`, { headers });
  t.equal(dlRes.status, 200);
  t.equal(dlRes.headers.get('content-type'), 'application/pdf');
  t.match(dlRes.headers.get('content-disposition') ?? '', /^attachment; filename="PORTFOLIO\.PDF"$/);
  t.same(Buffer.from(await dlRes.arrayBuffer()), upperPdfBytes);

  for (const badPath of [
    '',
    'notes.md',
    '../secret.pdf',
    '/etc/passwd.pdf',
    'nested/hidden.pdf',
    'nested/../../secret.pdf',
  ]) {
    const res = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=${encodeURIComponent(badPath)}`, { headers });
    t.equal(res.status, 400, `rejected ${badPath || '(empty)'}`);
  }

  for (const missing of ['does-not-exist.pdf', 'escape.pdf', 'old-resume.pdf']) {
    const res = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=${missing}`, { headers });
    t.equal(res.status, 404, `missing ${missing}`);
  }
});

t.test('malformed WebSocket frames are handled cleanly without crashing the server', async t => {
  const app = testApp(t);
  const { httpUrl } = await listen(app, t);
  const { port } = app.server.address() as AddressInfo;

  const raw = connect(port, '127.0.0.1');
  t.teardown(() => raw.destroy());
  await once(raw, 'connect');
  raw.write(
    'GET /api/agent/ws HTTP/1.1\r\n'
    + `Host: 127.0.0.1:${port}\r\n`
    + 'Upgrade: websocket\r\n'
    + 'Connection: Upgrade\r\n'
    + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
    + 'Sec-WebSocket-Version: 13\r\n\r\n',
  );
  const [upgradeChunk] = await once(raw, 'data');
  t.match(String(upgradeChunk), /^HTTP\/1\.1 101 /);

  raw.write(Buffer.from([0xf8, 0x00]));
  await once(raw, 'close');

  const statusRes = await fetch(`${httpUrl}/api/status`);
  t.equal(statusRes.status, 200);
});

t.test('valid-token reconnect replaces an existing connected slot while unauthenticated auth:request is rejected', async t => {
  const app = testApp(t);
  const { httpUrl, wsUrl } = await listen(app, t);

  const { client: first, token } = await pairAgent(httpUrl, wsUrl, 'First Slot');

  const intruder = connectWs(wsUrl);
  await intruder.send({ type: 'auth:request', name: 'Intruder' });
  const rejected = await intruder.next();
  t.equal(rejected.type, 'auth:error');
  await intruder.closed;

  const replacement = connectWs(wsUrl);
  t.teardown(() => replacement.ws.close());
  await replacement.send({ type: 'auth', token, name: 'Second Slot' });
  const ok = await replacement.next();
  t.equal(ok.type, 'auth:ok');
  await first.closed;

  const url = 'https://example.com/jobs/reconnect-slot';
  await fetch(`${httpUrl}/api/intake`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'test', jobs: [{ url, title: 'Engineer', company: 'Acme' }] }),
  });
  seedJobPage(app, url, 'Role details');
  const applyRes = await fetch(`${httpUrl}/api/jobs/${encodeJobId(url)}/apply`, { method: 'POST' });
  t.equal(applyRes.status, 200);
  const msg = await replacement.next();
  t.equal(msg.type, 'apply');
  t.equal((msg.job as Record<string, unknown>).url, url);
});


