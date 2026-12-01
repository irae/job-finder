import t from 'tap';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { inject } from 'light-my-request';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket, { WebSocketServer } from 'ws';
import { createApp, type AppOptions } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { CandidateFiles } from '../../src/store/candidate-files.ts';
import { openSse, seedJobPage, setCandidateDocument, testApp } from './helpers.ts';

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

t.test('pairing token lifecycle, SSE broadcasts without secrets, 12h token persistence across restart, and disconnect revocation', async t => {
  let now = Date.parse('2026-11-24T20:00:00.000Z');
  const options: AppOptions = { agentTiming: { now: () => now } };
  const app = testApp(t, options);
  const { httpUrl, wsUrl } = await listen(app, t);

  await setCandidateDocument(app, 'profile', '# Jane Doe\nStaff Engineer');
  await setCandidateDocument(app, 'preferences', 'Remote only');

  const sse = openSse(`${httpUrl}/api/agent/stream`);
  t.teardown(() => sse.close());
  t.same(await sse.next(), { status: 'disconnected' });

  const firstMintRes = await fetch(`${httpUrl}/api/agent/pairing-token`, { method: 'POST' });
  t.equal(firstMintRes.status, 200);
  const firstMint = await firstMintRes.json() as { pairingToken: string; expiresAt: string };
  t.match(firstMint.pairingToken, /^[0-9a-f]{64}$/);
  t.equal(firstMint.expiresAt, '2026-11-24T20:05:00.000Z');

  const secondMintRes = await fetch(`${httpUrl}/api/agent/pairing-token`, { method: 'POST' });
  t.equal(secondMintRes.status, 200);
  const secondMint = await secondMintRes.json() as { pairingToken: string; expiresAt: string };
  t.match(secondMint.pairingToken, /^[0-9a-f]{64}$/);
  t.not(secondMint.pairingToken, firstMint.pairingToken);

  const replacedRes = await fetch(`${httpUrl}/api/agent/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pairingToken: firstMint.pairingToken, name: 'Test Agent' }),
  });
  t.equal(replacedRes.status, 401);

  const pairRes = await fetch(`${httpUrl}/api/agent/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pairingToken: secondMint.pairingToken, name: 'Test Agent' }),
  });
  t.equal(pairRes.status, 200);
  const paired = await pairRes.json() as { token: string; expiresAt: string };
  t.match(paired.token, /^[0-9a-f]{64}$/);
  t.equal(paired.expiresAt, '2026-11-25T08:00:00.000Z');

  const reuseRes = await fetch(`${httpUrl}/api/agent/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pairingToken: secondMint.pairingToken, name: 'Test Agent' }),
  });
  t.equal(reuseRes.status, 401);

  const client = connectWs(wsUrl);
  await client.send({ type: 'auth', token: paired.token });
  const ok = await client.next();
  t.equal(ok.type, 'auth:ok');
  t.equal(ok.expiresAt, '2026-11-25T08:00:00.000Z');
  t.equal(Object.hasOwn(ok, 'profile'), false);
  t.equal(Object.hasOwn(ok, 'preferences'), false);
  t.same((ok.candidate as Record<string, unknown>[]).map(entry => [entry.type, entry.kind, entry.name, entry.inUse]), [
    ['markdown', 'profile', 'Profile', true],
    ['markdown', 'preferences', 'Candidate Preferences', true],
  ]);

  const connected = await sse.next();
  t.same(Object.keys(connected).sort(), ['connectedAt', 'name', 'status']);
  t.equal(connected.status, 'connected', 'next SSE frame after mint and pair is connected with no intermediate secret event');
  t.equal(connected.name, 'Test Agent');
  t.equal(typeof connected.connectedAt, 'string');
  t.notMatch(JSON.stringify(connected), new RegExp(`${paired.token}|${secondMint.pairingToken}`));

  for (const legacy of [{ type: 'auth:request', name: 'Intruder' }, { type: 'auth:verify', otp: '123456' }]) {
    const intruder = connectWs(wsUrl);
    await intruder.send(legacy);
    const rejected = await intruder.next();
    t.equal(rejected.type, 'auth:error');
    await intruder.closed;
  }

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
  await reconnected.send({ type: 'auth', token: paired.token });
  const reconnOk = await reconnected.next();
  t.equal(reconnOk.type, 'auth:ok');
  t.equal(reconnOk.expiresAt, '2026-11-25T08:00:00.000Z');
  t.equal(Object.hasOwn(reconnOk, 'profile'), false);
  t.same(reconnOk.candidate, ok.candidate);
  const reconnState = await sse2.next();
  t.equal(reconnState.status, 'connected');
  t.equal(reconnState.name, 'Test Agent');

  const disconnectRes = await fetch(`${httpUrl2}/api/agent/disconnect`, { method: 'POST' });
  t.equal(disconnectRes.status, 200);
  await reconnected.closed;
  t.same(await sse2.next(), { status: 'disconnected' });

  const afterRevoke = connectWs(wsUrl2);
  await afterRevoke.send({ type: 'auth', token: paired.token });
  const revokeErr = await afterRevoke.next();
  t.equal(revokeErr.type, 'auth:error');
  await afterRevoke.closed;

  const restAfterRevoke = await fetch(`${httpUrl2}/api/agent/candidate-files`, {
    headers: { authorization: `Bearer ${paired.token}` },
  });
  t.equal(restAfterRevoke.status, 401);
});

t.test('POST /api/agent/pair rejects missing, invalid, expired, and disconnect-cleared pairing tokens', async t => {
  let now = Date.parse('2026-11-24T20:00:00.000Z');
  const app = testApp(t, { agentTiming: { now: () => now, pairingTokenTtlMs: 300_000 } });
  const { httpUrl } = await listen(app, t);

  const pair = (body: unknown) => fetch(`${httpUrl}/api/agent/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  t.equal((await pair({})).status, 401, 'missing pairingToken with none minted');
  t.equal((await pair({ pairingToken: '0'.repeat(64) })).status, 401, 'unknown token with none minted');

  const mint1 = await (await fetch(`${httpUrl}/api/agent/pairing-token`, { method: 'POST' })).json() as { pairingToken: string };
  t.equal((await pair({})).status, 401, 'missing pairingToken');
  t.equal((await pair({ pairingToken: '' })).status, 401, 'empty pairingToken');
  t.equal((await pair({ pairingToken: 'not-the-token' })).status, 401, 'invalid pairingToken');

  now += 300_001;
  t.equal((await pair({ pairingToken: mint1.pairingToken })).status, 401, 'expired pairingToken');

  const mint2 = await (await fetch(`${httpUrl}/api/agent/pairing-token`, { method: 'POST' })).json() as { pairingToken: string };
  const disconnectRes = await fetch(`${httpUrl}/api/agent/disconnect`, { method: 'POST' });
  t.equal(disconnectRes.status, 200);
  t.equal((await pair({ pairingToken: mint2.pairingToken })).status, 401, 'disconnect clears unused pairing token');
});

t.test('re-pairing replaces the previous Bearer token on REST and WebSocket and closes the old WebSocket', async t => {
  const app = testApp(t);
  const { httpUrl, wsUrl } = await listen(app, t);

  const sse = openSse(`${httpUrl}/api/agent/stream`);
  t.teardown(() => sse.close());
  t.same(await sse.next(), { status: 'disconnected' });

  const { client: firstClient, token: firstToken } = await pairAgent(httpUrl, wsUrl, 'First Agent');
  const firstConnected = await sse.next();
  t.equal(firstConnected.status, 'connected');
  t.equal(firstConnected.name, 'First Agent');

  const firstRest = await fetch(`${httpUrl}/api/agent/candidate-files`, {
    headers: { authorization: `Bearer ${firstToken}` },
  });
  t.equal(firstRest.status, 200);

  const mintRes = await fetch(`${httpUrl}/api/agent/pairing-token`, { method: 'POST' });
  const { pairingToken } = await mintRes.json() as { pairingToken: string };
  const pairRes = await fetch(`${httpUrl}/api/agent/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pairingToken, name: 'Second Agent' }),
  });
  t.equal(pairRes.status, 200);
  const { token: secondToken } = await pairRes.json() as { token: string };
  t.not(secondToken, firstToken);

  await firstClient.closed;
  t.same(await sse.next(), { status: 'disconnected' });

  const oldRest = await fetch(`${httpUrl}/api/agent/candidate-files`, {
    headers: { authorization: `Bearer ${firstToken}` },
  });
  t.equal(oldRest.status, 401);

  const oldWs = connectWs(wsUrl);
  await oldWs.send({ type: 'auth', token: firstToken });
  const oldWsErr = await oldWs.next();
  t.equal(oldWsErr.type, 'auth:error');
  await oldWs.closed;

  const newRest = await fetch(`${httpUrl}/api/agent/candidate-files`, {
    headers: { authorization: `Bearer ${secondToken}` },
  });
  t.equal(newRest.status, 200);

  const secondClient = connectWs(wsUrl);
  t.teardown(() => secondClient.ws.close());
  await secondClient.send({ type: 'auth', token: secondToken });
  const secondOk = await secondClient.next();
  t.equal(secondOk.type, 'auth:ok');
  const secondConnected = await sse.next();
  t.equal(secondConnected.status, 'connected');
  t.equal(secondConnected.name, 'Second Agent');
});

async function createDocument(app: { handler: Parameters<typeof inject>[0] }, kind: 'profile' | 'preferences', title: string, markdown: string) {
  const response = await inject(app.handler, { method: 'POST', url: '/api/candidate/documents', payload: { kind, title, markdown } });
  return response.json() as { id: number; createdDate: string; savedDate: string };
}

async function pairAgent(httpUrl: string, wsUrl: string, name = 'Paired Agent') {
  const mintRes = await fetch(`${httpUrl}/api/agent/pairing-token`, { method: 'POST' });
  const { pairingToken } = await mintRes.json() as { pairingToken: string };
  const pairRes = await fetch(`${httpUrl}/api/agent/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pairingToken, name }),
  });
  const { token } = await pairRes.json() as { token: string };
  const client = connectWs(wsUrl);
  await client.send({ type: 'auth', token });
  const ok = await client.next();
  return { client, token, authOk: ok };
}

t.test('attachWebSocket leaves non-agent WS upgrade paths untouched and expires Bearer token after 12h', async t => {
  let now = Date.parse('2026-11-24T20:00:00.000Z');
  const app = testApp(t, { agentTiming: { now: () => now, pingIntervalMs: 10 } });
  const { httpUrl, wsUrl } = await listen(app, t);
  const sse = openSse(`${httpUrl}/api/agent/stream`);
  t.teardown(() => sse.close());
  t.same(await sse.next(), { status: 'disconnected' });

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

  const jobUrl = 'https://example.com/jobs/expired-agent';
  await fetch(`${httpUrl}/api/intake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'test', jobs: [{ url: jobUrl, title: 'Engineer', company: 'Example' }] }) });
  seedJobPage(app, jobUrl, 'Build software.');
  const { client, token } = await pairAgent(httpUrl, wsUrl);
  t.same(await sse.next(), { status: 'connected', name: 'Paired Agent', connectedAt: new Date(now).toISOString() });
  now += 12 * 60 * 60 * 1000 + 1;
  await client.closed;
  t.same(await sse.next(), { status: 'disconnected' });
  const expiredApply = await fetch(`${httpUrl}/api/jobs/${encodeJobId(jobUrl)}/apply`, { method: 'POST' });
  t.same(await expiredApply.json(), { ok: true, dispatched: false, applied: 'apply-clicked' });
  const expired = connectWs(wsUrl);
  await expired.send({ type: 'auth', token });
  const err = await expired.next();
  t.equal(err.type, 'auth:error');
  await expired.closed;
});

t.test('POST /api/jobs/:id/apply dispatches stripped JobDetail with the current Candidate list, marks read, and enforces 15s per-URL cooldown', async t => {
  let now = Date.parse('2026-11-24T20:00:00.000Z');
  const app = testApp(t, { agentTiming: { now: () => now } });
  const { httpUrl, wsUrl } = await listen(app, t);

  await setCandidateDocument(app, 'profile', '# Jane Doe\nSenior Engineer');
  await setCandidateDocument(app, 'preferences', 'Remote only, $180k+');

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
  t.equal(disconnected.status, 200);
  t.same(await disconnected.json(), { ok: true, dispatched: false, applied: 'apply-clicked' });
  const disconnectedDetail = await fetch(`${httpUrl}/api/jobs/${id1}`);
  t.match((await disconnectedDetail.json()).job, { applied: 'apply-clicked', read: true });

  const { client, authOk } = await pairAgent(httpUrl, wsUrl);
  t.teardown(() => client.ws.close());
  t.equal(Object.hasOwn(authOk, 'profile'), false);
  t.same((authOk.candidate as Record<string, unknown>[]).map(entry => entry.name), ['Profile', 'Candidate Preferences']);

  const apply1 = await fetch(`${httpUrl}/api/jobs/${id1}/apply`, { method: 'POST' });
  t.equal(apply1.status, 200);
  const apply1Body = await apply1.json() as { ok: boolean; dispatched: boolean; sentAt: string; applied: string };
  t.same(apply1Body, { ok: true, dispatched: true, sentAt: '2026-11-24T20:00:00.000Z', applied: 'apply-clicked' });

  const wsMsg = await client.next();
  t.equal(wsMsg.type, 'apply');
  t.equal(wsMsg.sentAt, '2026-11-24T20:00:00.000Z');
  t.equal(Object.hasOwn(wsMsg, 'profile'), false);
  t.equal(Object.hasOwn(wsMsg, 'preferences'), false);
  t.same(wsMsg.candidate, authOk.candidate);
  t.same((wsMsg.pending as Record<string, unknown>[]).map(item => item.id), [id1]);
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

  mkdirSync(join(app.dataDir, 'candidate-files'), { recursive: true });
  writeFileSync(join(app.dataDir, 'candidate-files', 'resume.pdf'), '%PDF-1.4\n');
  await setCandidateDocument(app, 'profile', '# Jane Doe\nPrincipal Engineer');
  const otherUrl = await fetch(`${httpUrl}/api/jobs/${id2}/apply`, { method: 'POST' });
  t.equal(otherUrl.status, 200);
  const wsMsg2 = await client.next();
  t.equal((wsMsg2.job as Record<string, unknown>).url, url2);
  t.same((wsMsg2.pending as Record<string, unknown>[]).map(item => item.id), [id1, id2]);
  const sentList = wsMsg2.candidate as Record<string, unknown>[];
  t.same(sentList.map(entry => [entry.type, entry.name, entry.size]), [
    ['pdf', 'resume.pdf', 9], ['markdown', 'Profile', 29], ['markdown', 'Candidate Preferences', 19],
  ]);

  now += 15_000;
  const afterCooldown = await fetch(`${httpUrl}/api/jobs/${id1}/apply`, { method: 'POST' });
  t.equal(afterCooldown.status, 200);
  await client.next();
  await fetch(`${httpUrl}/api/jobs/${id1}/flags`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ applied: 'user-confirmed' }),
  });
  const confirmed = await fetch(`${httpUrl}/api/jobs/${id1}/apply`, { method: 'POST' });
  t.equal(confirmed.status, 409);
});

t.test('pending recovery and acknowledgement are Bearer-authenticated and preserve application history', async t => {
  const app = testApp(t);
  const { httpUrl, wsUrl } = await listen(app, t);
  const urls = ['clicked', 'acknowledged', 'confirmed', 'archived', 'other'];
  await fetch(`${httpUrl}/api/intake`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'test', jobs: urls.map(name => ({ url: `https://example.com/jobs/${name}`, title: name, company: 'Acme' })) }),
  });
  for (const name of urls) seedJobPage(app, `https://example.com/jobs/${name}`, `Description for ${name}`);

  const ids = Object.fromEntries(urls.map(name => [name, encodeJobId(`https://example.com/jobs/${name}`)]));
  await fetch(`${httpUrl}/api/jobs/${ids.clicked}/apply`, { method: 'POST' });
  const bearer = await pairAgent(httpUrl, wsUrl);
  t.teardown(() => bearer.client.ws.close());
  const headers = { authorization: `Bearer ${bearer.token}`, 'content-type': 'application/json' };
  const setApplied = (name: string, applied: string | null) => fetch(`${httpUrl}/api/jobs/${ids[name]}/flags`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ applied }),
  });
  await fetch(`${httpUrl}/api/agent/jobs/${ids.acknowledged}/ack`, { method: 'POST', headers });
  await setApplied('confirmed', 'user-confirmed');
  await setApplied('archived', 'apply-clicked');
  await fetch(`${httpUrl}/api/jobs/${ids.archived}/flags`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ archived: true }),
  });

  t.equal((await fetch(`${httpUrl}/api/agent/pending`)).status, 401);
  const pending = await fetch(`${httpUrl}/api/agent/pending`, { headers });
  t.equal(pending.status, 200);
  const pendingBody = await pending.json() as { jobs: Record<string, unknown>[]; candidate: unknown[] };
  t.same(pendingBody.jobs.map(job => [job.id, job.applied]), [[ids.clicked, 'apply-clicked']]);
  t.ok(Array.isArray(pendingBody.candidate));

  const allPending = await fetch(`${httpUrl}/api/agent/pending?includeAcknowledged=1`, { headers });
  const allBody = await allPending.json() as { jobs: Record<string, unknown>[] };
  t.same(allBody.jobs.map(job => [job.id, job.applied]), [
    [ids.acknowledged, 'agent-acknowledged'], [ids.clicked, 'apply-clicked'],
  ]);
  for (const job of allBody.jobs) for (const key of ['judgments', 'finalScore', 'finalScoreStale', 'lastJudged', 'incomplete', 'state']) {
    t.equal(Object.hasOwn(job, key), false, `pending strips ${key}`);
  }

  const proofResponse = await fetch(`${httpUrl}/api/jobs/${ids.confirmed}/apply-proof`, {
    method: 'POST', headers, body: JSON.stringify({ submittedAt: '2026-11-24T20:05:00.000Z', url: 'https://example.com/jobs/confirmed', fields: { name: 'Jane Doe' } }),
  });
  t.equal(proofResponse.status, 200);
  const beforeAck = (await (await fetch(`${httpUrl}/api/jobs/${ids.confirmed}`)).json() as { job: Record<string, unknown> }).job;
  for (const name of ['clicked', 'acknowledged', 'confirmed', 'other']) {
    const response = await fetch(`${httpUrl}/api/agent/jobs/${ids[name]}/ack`, { method: 'POST', headers });
    t.equal(response.status, 200, `acknowledges ${name}`);
    t.same(await response.json(), { id: ids[name], applied: 'agent-acknowledged' });
    const detail = (await (await fetch(`${httpUrl}/api/jobs/${ids[name]}`)).json() as { job: Record<string, unknown> }).job;
    t.equal(detail.applied, 'agent-acknowledged');
    if (name === 'confirmed') {
      t.equal(detail.appliedAt, beforeAck.appliedAt);
      t.equal(detail.applyProofPath, beforeAck.applyProofPath);
    }
  }
  t.equal((await fetch(`${httpUrl}/api/agent/jobs/${encodeJobId('https://example.com/jobs/missing')}/ack`, { method: 'POST', headers })).status, 404);
  const missingAck = await fetch(`${httpUrl}/api/agent/jobs/${ids.other}/ack`, { method: 'POST', headers: { 'content-type': 'application/json' } });
  t.equal(missingAck.status, 401);
});

t.test('authenticated WebSocket ignores client application frames while continuing to push Apply events', async t => {
  const app = testApp(t);
  const { httpUrl, wsUrl } = await listen(app, t);
  const url = 'https://example.com/jobs/one-way';
  await fetch(`${httpUrl}/api/intake`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'test', jobs: [{ url, title: 'Engineer', company: 'Acme' }] }),
  });
  seedJobPage(app, url, 'Role details');
  const { client, token } = await pairAgent(httpUrl, wsUrl);
  t.teardown(() => client.ws.close());
  await client.send({ type: 'ack', id: encodeJobId(url) });
  const applying = await fetch(`${httpUrl}/api/jobs/${encodeJobId(url)}/apply`, { method: 'POST' });
  t.equal(applying.status, 200);
  t.equal((await client.next()).type, 'apply');
  t.equal(client.ws.readyState, WebSocket.OPEN);
  t.equal((await fetch(`${httpUrl}/api/agent/pending`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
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
    body: JSON.stringify({ submittedAt: '2026-11-24T20:05:00.000Z', url: 'https://example.com/missing', fields: { name: 'Jane Doe' } }),
  });
  t.equal(missingJob.status, 404);

  const proof = {
    submittedAt: '2026-11-24T20:05:00.000Z',
    url,
    fields: { name: 'Jane Doe', 'Middle name': '' },
    notes: 'Submitted after review',
    extraData: { confirmationId: 'ABC-123' },
  };
  for (const invalid of [
    { ...proof, fields: {} },
    { ...proof, fields: { name: '...' } },
    { ...proof, fields: { '<jobUrl>': 'https://example.com' } },
    { ...proof, submittedAt: undefined },
    { ...proof, submittedAt: '<timestamp>' },
    { ...proof, url: undefined },
    { ...proof, url: '<jobUrl>' },
  ]) {
    const invalidRes = await fetch(`${httpUrl}/api/jobs/${id}/apply-proof`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(invalid),
    });
    t.equal(invalidRes.status, 400);
    const invalidBody = await invalidRes.json() as { error: string };
    t.match(invalidBody.error, /fields|submittedAt|url/i);
  }
  const okRes = await fetch(`${httpUrl}/api/jobs/${id}/apply-proof`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(proof),
  });
  t.equal(okRes.status, 200);
  const okBody = await okRes.json() as { id: string; applied: 'agent-confirmed'; appliedAt: string; proofPath: string };
  t.equal(okBody.id, id);
  t.equal(okBody.applied, 'agent-confirmed');
  t.equal(typeof okBody.appliedAt, 'string');
  t.match(okBody.proofPath, /^apply-proofs\/[0-9a-f]{64}-.*\.json$/);
  const proofFullPath = join(app.dataDir, okBody.proofPath);
  t.same(JSON.parse(readFileSync(proofFullPath, 'utf8')), proof);
  if (process.platform !== 'win32') {
    t.equal(statSync(join(app.dataDir, 'apply-proofs')).mode & 0o777, 0o700);
    t.equal(statSync(proofFullPath).mode & 0o777, 0o600);
  }

  const detailRes = await fetch(`${httpUrl}/api/jobs/${id}`);
  const detailBody = await detailRes.json() as { job: { applied: string | null; appliedAt: string | null } };
  t.equal(detailBody.job.applied, 'agent-confirmed');
  t.equal(detailBody.job.appliedAt, okBody.appliedAt);

  now += 12 * 60 * 60 * 1000 + 1;
  const expiredRes = await fetch(`${httpUrl}/api/jobs/${id}/apply-proof`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(proof),
  });
  t.equal(expiredRes.status, 401);
});

t.test('GET /api/agent/candidate-files lists Candidate files and non-archived Candidate documents with bearer-authenticated downloads', async t => {
  const app = testApp(t);
  const { httpUrl, wsUrl } = await listen(app, t);

  const unauthList = await fetch(`${httpUrl}/api/agent/candidate-files`);
  t.equal(unauthList.status, 401);
  const unauthDownload = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=resume.pdf`);
  t.equal(unauthDownload.status, 401);

  const { client, token } = await pairAgent(httpUrl, wsUrl);
  t.teardown(() => client.ws.close());
  const headers = { authorization: `Bearer ${token}` };

  const emptyRes = await fetch(`${httpUrl}/api/agent/candidate-files`, { headers });
  t.equal(emptyRes.status, 200);
  t.same(await emptyRes.json(), { files: [] });

  const filesDir = join(app.dataDir, 'candidate-files');
  mkdirSync(filesDir, { recursive: true });
  const pdfBytes = Buffer.from('%PDF-1.4\n%fake-pdf-bytes\n');
  writeFileSync(join(filesDir, 'Résumé 2026.pdf'), pdfBytes);
  utimesSync(join(filesDir, 'Résumé 2026.pdf'), new Date('2026-11-20T10:00:00.000Z'), new Date('2026-11-20T10:00:00.000Z'));

  const profile = await setCandidateDocument(app, 'profile', '# Jane Doe\nStaff Engineer ✓') as { id: number; createdDate: string; savedDate: string };
  const backend = await createDocument(app, 'profile', 'Backend roles', '# Jane\nBackend');
  const old = await createDocument(app, 'profile', 'Old profile', '# Old');
  const archived = await inject(app.handler, { method: 'POST', url: `/api/candidate/documents/${old.id}/archive`, payload: {} });
  t.equal(archived.statusCode, 200);
  const preferences = await setCandidateDocument(app, 'preferences', 'Remote only') as { id: number };

  const listRes = await fetch(`${httpUrl}/api/agent/candidate-files`, { headers });
  t.equal(listRes.status, 200);
  const { files } = await listRes.json() as { files: Record<string, unknown>[] };
  t.same(files, [
    {
      type: 'pdf', name: 'Résumé 2026.pdf', date: '2026-11-20T10:00:00.000Z', modifiedAt: '2026-11-20T10:00:00.000Z',
      size: pdfBytes.length, url: '/api/agent/candidate-files/download?path=R%C3%A9sum%C3%A9%202026.pdf',
    },
    {
      type: 'markdown', kind: 'profile', name: 'Backend roles', inUse: false, date: backend.createdDate,
      modifiedAt: backend.savedDate, size: 14, url: `/api/agent/candidate-documents/${backend.id}`,
    },
    {
      type: 'markdown', kind: 'profile', name: 'Profile', inUse: true, date: profile.createdDate,
      modifiedAt: profile.savedDate, size: 29, url: `/api/agent/candidate-documents/${profile.id}`,
    },
    {
      type: 'markdown', kind: 'preferences', name: 'Candidate Preferences', inUse: true, date: files[3]!.date,
      modifiedAt: files[3]!.modifiedAt, size: 11, url: `/api/agent/candidate-documents/${preferences.id}`,
    },
  ]);

  const withArchived = await fetch(`${httpUrl}/api/agent/candidate-files?archived=1`, { headers });
  const archivedList = (await withArchived.json() as { files: Record<string, unknown>[] }).files;
  t.same(archivedList.map(entry => [entry.name, entry.archived]), [
    ['Résumé 2026.pdf', undefined], ['Backend roles', undefined], ['Old profile', true], ['Profile', undefined], ['Candidate Preferences', undefined],
  ]);

  const pdfRes = await fetch(`${httpUrl}${files[0]!.url}`, { headers });
  t.equal(pdfRes.status, 200);
  t.equal(pdfRes.headers.get('content-type'), 'application/pdf');
  t.same(Buffer.from(await pdfRes.arrayBuffer()), pdfBytes);

  const mdRes = await fetch(`${httpUrl}${files[2]!.url}`, { headers });
  t.equal(mdRes.status, 200);
  t.equal(mdRes.headers.get('content-type'), 'text/markdown; charset=utf-8');
  t.equal(mdRes.headers.get('x-content-type-options'), 'nosniff');
  t.equal(await mdRes.text(), '# Jane Doe\nStaff Engineer ✓');

  const archivedMd = await fetch(`${httpUrl}/api/agent/candidate-documents/${old.id}`, { headers });
  t.equal(await archivedMd.text(), '# Old');

  t.equal((await fetch(`${httpUrl}/api/agent/candidate-documents/${profile.id}`)).status, 401);
  t.equal((await fetch(`${httpUrl}/api/agent/candidate-documents/999`, { headers })).status, 404);
  t.equal((await fetch(`${httpUrl}/api/agent/candidate-documents/nope`, { headers })).status, 404);
});

t.test('GET /api/agent/candidate-files/download serves only plain files directly inside candidate-files', async t => {
  const app = testApp(t);
  const { httpUrl, wsUrl } = await listen(app, t);
  const { client, token } = await pairAgent(httpUrl, wsUrl);
  t.teardown(() => client.ws.close());
  const headers = { authorization: `Bearer ${token}` };

  const profileDir = join(app.dataDir, 'profile');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'old-resume.pdf'), '%PDF-1.4\nOLD');
  const filesDir = join(app.dataDir, 'candidate-files');
  mkdirSync(join(filesDir, 'nested'), { recursive: true });
  const upperPdfBytes = Buffer.from('%PDF-1.4\n%upper-pdf\n');
  writeFileSync(join(filesDir, 'PORTFOLIO.PDF'), upperPdfBytes);
  writeFileSync(join(filesDir, 'nested', 'hidden.pdf'), upperPdfBytes);
  writeFileSync(join(filesDir, 'notes.md'), '# Notes');
  const secretOutside = join(app.dataDir, 'secret.pdf');
  writeFileSync(secretOutside, '%PDF-1.4\nSECRET');
  symlinkSync(secretOutside, join(filesDir, 'escape.pdf'));

  const listed = await (await fetch(`${httpUrl}/api/agent/candidate-files`, { headers })).json() as { files: { name: string }[] };
  t.same(listed.files.map(file => file.name), ['PORTFOLIO.PDF']);

  const dlRes = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=PORTFOLIO.PDF`, { headers });
  t.equal(dlRes.status, 200);
  t.equal(dlRes.headers.get('content-disposition'), `attachment; filename="PORTFOLIO.PDF"; filename*=UTF-8''PORTFOLIO.PDF`);
  t.same(Buffer.from(await dlRes.arrayBuffer()), upperPdfBytes);

  for (const [name, disposition] of [
    ['Jane – CV.pdf', `attachment; filename="Jane _ CV.pdf"; filename*=UTF-8''Jane%20%E2%80%93%20CV.pdf`],
    ['履歴書.pdf', `attachment; filename="___.pdf"; filename*=UTF-8''%E5%B1%A5%E6%AD%B4%E6%9B%B8.pdf`],
  ]) {
    writeFileSync(join(filesDir, name!), upperPdfBytes);
    const res = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=${encodeURIComponent(name!)}`, { headers });
    t.equal(res.status, 200, name);
    t.equal(res.headers.get('content-disposition'), disposition);
    t.same(Buffer.from(await res.arrayBuffer()), upperPdfBytes);
  }

  for (const badPath of ['', 'notes.md', '../secret.pdf', '/etc/passwd.pdf', 'nested/hidden.pdf', 'nested/../../secret.pdf']) {
    const res = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=${encodeURIComponent(badPath)}`, { headers });
    t.equal(res.status, 400, `rejected ${badPath || '(empty)'}`);
  }
  for (const missing of ['does-not-exist.pdf', 'escape.pdf', 'old-resume.pdf']) {
    const res = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=${missing}`, { headers });
    t.equal(res.status, 404, `missing ${missing}`);
  }

  const checked = CandidateFiles.prototype.path;
  CandidateFiles.prototype.path = function (name) {
    const path = checked.call(this, name);
    unlinkSync(path);
    return path;
  };
  t.teardown(() => { CandidateFiles.prototype.path = checked; });
  const raced = await fetch(`${httpUrl}/api/agent/candidate-files/download?path=PORTFOLIO.PDF`, { headers });
  t.equal(raced.status, 404, 'a file deleted after its name is checked');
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

t.test('Apply Blocker is authenticated, archives the Job, appears in payloads, and clears on apply transitions', async t => {
  const app = testApp(t);
  const { httpUrl, wsUrl } = await listen(app, t);
  const urls = ['blocked', 'not-found', 'unavailable', 'ineligible', 'other', 'invalid', 'invalid-unblocked'];
  await fetch(`${httpUrl}/api/intake`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'test', jobs: urls.map(name => ({ url: `https://example.com/jobs/${name}`, title: name, company: 'Acme' })) }),
  });
  for (const name of urls.slice(0, 5)) seedJobPage(app, `https://example.com/jobs/${name}`, `Description for ${name}`);
  const invalidDb = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try { invalidDb.prepare("UPDATE jobs SET page_check = 'failed' WHERE url IN (?, ?)").run(...['invalid', 'invalid-unblocked'].map(name => `https://example.com/jobs/${name}`)); }
  finally { invalidDb.close(); }
  const ids = Object.fromEntries(urls.map(name => [name, encodeJobId(`https://example.com/jobs/${name}`)]));
  const { client, token } = await pairAgent(httpUrl, wsUrl);
  t.teardown(() => client.ws.close());
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const endpoint = `${httpUrl}/api/agent/jobs/${ids.blocked}/blocker`;
  await fetch(`${httpUrl}/api/jobs/${ids.blocked}/flags`, { method: 'PUT', headers, body: JSON.stringify({ applied: 'apply-clicked' }) });
  await fetch(`${httpUrl}/api/jobs/${ids.invalid}/flags`, { method: 'PUT', headers, body: JSON.stringify({ applied: 'apply-clicked' }) });
  t.equal((await fetch(`${httpUrl}/api/agent/jobs/${ids.invalid}/blocker`, { method: 'POST', headers, body: JSON.stringify({ blocker: 'job-not-found' }) })).status, 200);
  t.equal((await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ blocker: 'job-not-found' }) })).status, 200);
  const blocked = (await (await fetch(`${httpUrl}/api/jobs/${ids.blocked}`)).json() as { job: Record<string, unknown> }).job;
  t.match(blocked, { applied: null, archived: true, applyBlocker: 'job-not-found' });
  t.type(blocked.applyBlockerAt, 'string');
  t.equal(((await (await fetch(`${httpUrl}/api/jobs?view=started&incomplete=true`)).json()) as { total: number }).total, 0);
  const archived = await (await fetch(`${httpUrl}/api/jobs?view=archived&incomplete=true`)).json() as { jobs: Record<string, unknown>[] };
  t.equal(archived.jobs.find(job => job.id === ids.blocked)?.applyBlocker, 'job-not-found');
  t.equal(archived.jobs.find(job => job.id === ids.invalid)?.applyBlocker, 'job-not-found');
  t.equal(archived.jobs.some(job => job.id === ids['invalid-unblocked']), false);
  for (const [name, blocker, reason] of [
    ['not-found', 'job-not-found', undefined], ['unavailable', 'job-unavailable', '  Applications are closed  '],
    ['ineligible', 'candidate-ineligible', 'Location not supported'], ['other', 'other', 'Site error'],
  ] as const) {
    const res = await fetch(`${httpUrl}/api/agent/jobs/${ids[name]}/blocker`, { method: 'POST', headers, body: JSON.stringify({ blocker, ...(reason ? { reason } : {}) }) });
    t.equal(res.status, 200, name);
    if (name === 'unavailable') t.equal(((await res.json()) as { applyBlockerReason: string }).applyBlockerReason, 'Applications are closed');
  }
  t.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ blocker: 'other' }) })).status, 401);
  t.equal((await fetch(`${httpUrl}/api/agent/jobs/${encodeJobId('https://example.com/jobs/missing')}/blocker`, { method: 'POST', headers, body: JSON.stringify({ blocker: 'job-not-found' }) })).status, 404);
  for (const body of [{ blocker: 'invalid' }, { blocker: 'other' }, { blocker: 'other', reason: '   ' }, { blocker: 'other', reason: 1 }, { blocker: 'other', reason: 'x'.repeat(501) }]) {
    t.equal((await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body) })).status, 400);
  }
  const restore = await fetch(`${httpUrl}/api/jobs/${ids.ineligible}/flags`, { method: 'PUT', headers, body: JSON.stringify({ archived: false }) });
  t.equal(restore.status, 200);
  const restored = (await (await fetch(`${httpUrl}/api/jobs/${ids.ineligible}`)).json() as { job: Record<string, unknown> }).job;
  t.equal(restored.applyBlocker, 'candidate-ineligible');
  await fetch(`${httpUrl}/api/jobs/${ids.ineligible}/flags`, { method: 'PUT', headers, body: JSON.stringify({ applied: 'user-confirmed' }) });
  const manuallyApplied = (await (await fetch(`${httpUrl}/api/jobs/${ids.ineligible}`)).json() as { job: Record<string, unknown> }).job;
  t.equal(manuallyApplied.applyBlocker, null);
  await fetch(`${httpUrl}/api/jobs/${ids.other}/apply-proof`, { method: 'POST', headers, body: JSON.stringify({ submittedAt: new Date().toISOString(), url: 'https://example.com/jobs/other', fields: { name: 'Candidate' } }) });
  const proofApplied = (await (await fetch(`${httpUrl}/api/jobs/${ids.other}`)).json() as { job: Record<string, unknown> }).job;
  t.equal(proofApplied.applyBlocker, null);
  await fetch(`${httpUrl}/api/jobs/${ids.unavailable}/apply`, { method: 'POST' });
  const reapplied = (await (await fetch(`${httpUrl}/api/jobs/${ids.unavailable}`)).json() as { job: Record<string, unknown> }).job;
  t.equal(reapplied.applyBlocker, null);
  t.equal(reapplied.archived, false);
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


