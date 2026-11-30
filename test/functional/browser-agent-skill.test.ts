import t from 'tap';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { inject } from 'light-my-request';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { openSse, seedJobPage, setCandidateDocument, testApp } from './helpers.ts';

const cliPath = resolve('skills/job-finder-apply/scripts/cli.ts');

async function listen(app: ReturnType<typeof testApp>, test: { teardown: (cb: () => void) => unknown }) {
  app.attachWebSocket(app.server);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  test.teardown(() => new Promise<void>(r => app.server.close(() => r())));
  const { port } = app.server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

function runCli(args: string[], env: Record<string, string>) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolveResult, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', code => resolveResult({ code: code ?? 1, stdout, stderr }));
  });
}

function spawnCli(args: string[], env: Record<string, string>): {
  child: ChildProcess;
  done: Promise<{ code: number; stdout: string; stderr: string }>;
} {
  const child = spawn(process.execPath, [cliPath, ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', chunk => { stdout += String(chunk); });
  child.stderr?.on('data', chunk => { stderr += String(chunk); });
  const done = new Promise<{ code: number; stdout: string; stderr: string }>((resolveResult, reject) => {
    child.on('error', reject);
    child.on('close', code => resolveResult({ code: code ?? 1, stdout, stderr }));
  });
  return { child, done };
}

t.test('bridge.ts + cli.ts end-to-end: OTP pairing, token reuse, Apply queue + log tail, claim, sync, and apply-proof', { skip: 'Depends on OTP pairing removed in ticket 01; re-enabled in ticket 06' }, async t => {
  const app = testApp(t);
  const httpUrl = await listen(app, t);
  const stateDir = mkdtempSync(join(tmpdir(), 'jf-skill-e2e-'));
  const env = { JOB_FINDER_APPLY_DIR: stateDir, JOB_FINDER_URL: httpUrl };
  const children: ChildProcess[] = [];

  t.teardown(async () => {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGTERM');
    }
    try { await runCli(['stop'], env); } catch {}
    try {
      const meta = JSON.parse(readFileSync(join(stateDir, 'bridge.json'), 'utf8')) as { pid?: number };
      if (typeof meta.pid === 'number') process.kill(meta.pid, 'SIGTERM');
    } catch {}
    rmSync(stateDir, { recursive: true, force: true });
  });

  const profileDir = join(app.dataDir, 'profile');
  const filesDir = join(app.dataDir, 'candidate-files');
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(filesDir, { recursive: true });
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
  writeFileSync(join(filesDir, 'resume.pdf'), pdfBytes);
  writeFileSync(join(filesDir, 'cv-en.pdf'), pdfBytes);
  writeFileSync(join(filesDir, '履歴書.pdf'), pdfBytes);
  writeFileSync(join(profileDir, 'old-resume.pdf'), pdfBytes);
  writeFileSync(join(profileDir, 'notes.md'), '# Candidate Profile\nJane Doe\n');
  await setCandidateDocument(app, 'profile', '# Candidate Profile\nJane Doe\n');
  const backend = await inject(app.handler, { method: 'POST', url: '/api/candidate/documents',
    payload: { kind: 'profile', title: 'Backend: platform roles', markdown: '# Backend\n' } });
  t.equal(backend.statusCode, 201);
  await setCandidateDocument(app, 'preferences', 'Remote only, $180k+');
  const listedNames = ['resume.pdf', 'cv-en.pdf', '履歴書.pdf', 'Backend: platform roles', 'Profile', 'Candidate Preferences'];
  const namesOf = (list: unknown) => (list as { name: string }[]).map(entry => entry.name).sort();

  const sse = openSse(`${httpUrl}/api/agent/stream`);
  t.teardown(() => sse.close());
  t.same(await sse.next(), { status: 'disconnected' });

  const startRes = await runCli(['start', '--name', 'E2E Agent'], env);
  t.equal(startRes.code, 0, startRes.stderr);
  const started = JSON.parse(startRes.stdout) as Record<string, unknown>;
  t.equal(started.status, 'handshake');
  t.equal(started.browserProfileDir, join(stateDir, 'browser-profile'));
  t.ok(existsSync(join(stateDir, 'browser-profile')));
  t.equal(Object.hasOwn(started, 'profile'), false);
  t.equal(Object.hasOwn(started, 'candidate'), false);

  const handshake = await sse.next();
  t.equal(handshake.status, 'handshake');
  t.equal(handshake.name, 'E2E Agent');
  const otp = String(handshake.otp);
  t.match(otp, /^\d{6}$/);

  const wrongOtp = otp === '000000' ? '000001' : '000000';
  const badOtpRes = await runCli(['otp', wrongOtp], env);
  t.not(badOtpRes.code, 0);
  const badOtpBody = JSON.parse(badOtpRes.stdout || badOtpRes.stderr) as Record<string, unknown>;
  t.equal(badOtpBody.ok, false);
  t.equal(badOtpBody.attemptsRemaining, 4);

  const okOtpRes = await runCli(['otp', otp], env);
  t.equal(okOtpRes.code, 0, okOtpRes.stderr);
  const okOtpBody = JSON.parse(okOtpRes.stdout) as Record<string, unknown>;
  t.equal(okOtpBody.ok, true);
  t.equal(okOtpBody.status, 'connected');
  t.equal(Object.hasOwn(okOtpBody, 'profile'), false);
  t.equal(Object.hasOwn(okOtpBody, 'preferences'), false);
  t.same(namesOf(okOtpBody.candidate), [...listedNames].sort());
  t.ok(existsSync(join(stateDir, 'token.json')));

  const connected = await sse.next();
  t.equal(connected.status, 'connected');
  t.equal(connected.name, 'E2E Agent');

  const stopRes = await runCli(['stop'], env);
  t.equal(stopRes.code, 0, stopRes.stderr);
  t.same(await sse.next(), { status: 'disconnected' });

  const envWithoutUrl = { JOB_FINDER_APPLY_DIR: stateDir };
  const stoppedStatusRes = await runCli(['status'], envWithoutUrl);
  t.equal(stoppedStatusRes.code, 0, stoppedStatusRes.stderr);
  const stoppedStatus = JSON.parse(stoppedStatusRes.stdout) as Record<string, unknown>;
  t.equal(stoppedStatus.status, 'stopped');
  t.equal(stoppedStatus.url, httpUrl);
  t.equal(stoppedStatus.browserProfileDir, join(stateDir, 'browser-profile'));

  const restartRes = await runCli(['start', '--name', 'E2E Agent'], envWithoutUrl);
  t.equal(restartRes.code, 0, restartRes.stderr);
  const restarted = JSON.parse(restartRes.stdout) as Record<string, unknown>;
  t.equal(restarted.status, 'connected');
  t.equal(restarted.url, httpUrl);
  t.equal(restarted.browserProfileDir, join(stateDir, 'browser-profile'));
  t.equal(Object.hasOwn(restarted, 'profile'), false);
  t.same(namesOf(restarted.candidate), [...listedNames].sort());
  const reconnected = await sse.next();
  t.equal(reconnected.status, 'connected');

  const statusRes = await runCli(['status'], envWithoutUrl);
  t.equal(statusRes.code, 0, statusRes.stderr);
  const statusBody = JSON.parse(statusRes.stdout) as Record<string, unknown>;
  t.equal(statusBody.status, 'connected');
  t.equal(statusBody.browserProfileDir, join(stateDir, 'browser-profile'));
  t.equal(Object.hasOwn(statusBody, 'profile'), false);
  t.same(namesOf(statusBody.candidate), [...listedNames].sort());

  const leftoverName = '2026-11-24T19-00-00-000Z-leftover.json';
  writeFileSync(join(stateDir, 'queue', leftoverName), JSON.stringify({ type: 'apply', leftover: true }));

  const jobUrl = 'https://example.com/jobs/e2e-apply';
  const intakeRes = await fetch(`${httpUrl}/api/intake`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      source: 'e2e',
      jobs: [{ url: jobUrl, title: 'Staff Engineer', company: 'Acme Labs' }],
    }),
  });
  t.equal(intakeRes.status, 200);
  seedJobPage(app, jobUrl, 'Build reliable distributed systems.');
  const jobId = encodeJobId(jobUrl);

  const logOffset = statSync(join(stateDir, 'bridge.log')).size;
  const waitProc = spawnCli(['wait', '--timeout', '5000', '--offset', String(logOffset)], env);
  children.push(waitProc.child);

  const applyRes = await fetch(`${httpUrl}/api/jobs/${jobId}/apply`, { method: 'POST' });
  t.equal(applyRes.status, 200);

  const waited = await waitProc.done;
  t.equal(waited.code, 0, waited.stderr);
  const waitEvent = JSON.parse(waited.stdout.trim()) as {
    event: string;
    file: string;
    jobId: string;
    queue: string[];
  };
  t.equal(waitEvent.event, 'apply');
  t.equal(waitEvent.jobId, jobId);
  t.ok(waitEvent.queue.includes(leftoverName));
  t.ok(waitEvent.queue.includes(waitEvent.file));

  const queuedPath = join(stateDir, 'queue', waitEvent.file);
  t.ok(existsSync(queuedPath));
  const queuedPayload = JSON.parse(readFileSync(queuedPath, 'utf8')) as {
    type: string;
    job: { id: string; url: string; title: string };
  };
  t.equal(queuedPayload.type, 'apply');
  t.equal(queuedPayload.job.id, jobId);
  t.equal(queuedPayload.job.url, jobUrl);
  t.equal(Object.hasOwn(queuedPayload, 'profile'), false);
  t.equal(Object.hasOwn(queuedPayload, 'preferences'), false);
  t.same(namesOf((queuedPayload as { candidate?: unknown }).candidate), [...listedNames].sort());

  const claimRes = await runCli(['claim', waitEvent.file], env);
  t.equal(claimRes.code, 0, claimRes.stderr);
  const claimed = JSON.parse(claimRes.stdout) as { tabId: string; file: string; path: string; candidateChanged: boolean };
  t.match(claimed.tabId, /^[0-9a-f]{12}$/);
  t.equal(claimed.file, waitEvent.file);
  t.equal(claimed.path, join(stateDir, 'tabs', claimed.tabId, waitEvent.file));
  t.notOk(existsSync(queuedPath));
  t.ok(existsSync(claimed.path));
  t.equal(claimed.candidateChanged, true, 'never synced');

  const candidateDir = join(stateDir, 'candidate');
  mkdirSync(join(candidateDir, 'files'), { recursive: true });
  mkdirSync(join(candidateDir, 'profiles'), { recursive: true });
  mkdirSync(join(candidateDir, 'legacy'), { recursive: true });
  writeFileSync(join(candidateDir, 'old-flat.pdf'), pdfBytes);
  writeFileSync(join(candidateDir, 'legacy', 'nested.pdf'), pdfBytes);
  writeFileSync(join(candidateDir, 'files', 'deleted.pdf'), pdfBytes);
  writeFileSync(join(candidateDir, 'profiles', 'Archived.md'), '# Gone');

  const syncRes = await runCli(['sync'], envWithoutUrl);
  t.equal(syncRes.code, 0, syncRes.stderr);
  const synced = JSON.parse(syncRes.stdout) as {
    dir: string;
    inUse: { profile: string | null; preferences: string | null };
    files: { type: string; kind?: string; name: string; inUse?: boolean; path: string }[];
  };
  t.equal(synced.dir, candidateDir);
  const profilePath = join(candidateDir, 'profiles', 'Profile.md');
  const preferencesPath = join(candidateDir, 'preferences', 'Candidate Preferences.md');
  t.same(synced.inUse, { profile: profilePath, preferences: preferencesPath });
  t.same(synced.files.map(entry => [entry.type, entry.kind, entry.name, entry.inUse, entry.path]).sort(), [
    ['markdown', 'preferences', 'Candidate Preferences', true, preferencesPath],
    ['markdown', 'profile', 'Backend: platform roles', false, join(candidateDir, 'profiles', 'Backend- platform roles.md')],
    ['markdown', 'profile', 'Profile', true, profilePath],
    ['pdf', undefined, 'cv-en.pdf', undefined, join(candidateDir, 'files', 'cv-en.pdf')],
    ['pdf', undefined, 'resume.pdf', undefined, join(candidateDir, 'files', 'resume.pdf')],
    ['pdf', undefined, '履歴書.pdf', undefined, join(candidateDir, 'files', '履歴書.pdf')],
  ]);
  t.same(readFileSync(join(candidateDir, 'files', '履歴書.pdf')), pdfBytes);
  t.same(readFileSync(join(candidateDir, 'files', 'resume.pdf')), pdfBytes);
  t.same(readFileSync(join(candidateDir, 'files', 'cv-en.pdf')), pdfBytes);
  t.equal(readFileSync(profilePath, 'utf8'), '# Candidate Profile\nJane Doe\n');
  t.equal(readFileSync(join(candidateDir, 'profiles', 'Backend- platform roles.md'), 'utf8'), '# Backend\n');
  t.equal(readFileSync(preferencesPath, 'utf8'), 'Remote only, $180k+');
  for (const stale of ['old-flat.pdf', 'legacy', join('files', 'deleted.pdf'), join('profiles', 'Archived.md'), join('files', 'old-resume.pdf')]) {
    t.notOk(existsSync(join(candidateDir, stale)), `removed ${stale}`);
  }
  const manifest = JSON.parse(readFileSync(join(candidateDir, 'manifest.json'), 'utf8')) as { syncedAt: string; files: { name: string; path: string }[] };
  t.equal(typeof manifest.syncedAt, 'string');
  t.same(namesOf(manifest.files), [...listedNames].sort());

  async function applyAndClaim(url: string, title: string) {
    const intake = await fetch(`${httpUrl}/api/intake`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'e2e', jobs: [{ url, title, company: 'Acme Labs' }] }),
    });
    t.equal(intake.status, 200);
    seedJobPage(app, url, 'Role details.');
    const before = new Set(readdirSync(join(stateDir, 'queue')));
    const applied = await fetch(`${httpUrl}/api/jobs/${encodeJobId(url)}/apply`, { method: 'POST' });
    t.equal(applied.status, 200);
    let file: string | undefined;
    for (let i = 0; i < 100 && !file; i++) {
      file = readdirSync(join(stateDir, 'queue')).find(name => !before.has(name) && name.endsWith('.json'));
      if (!file) await new Promise(r => setTimeout(r, 30));
    }
    t.ok(file, 'queued the Apply');
    const res = await runCli(['claim', file!], env);
    t.equal(res.code, 0, res.stderr);
    return JSON.parse(res.stdout) as { candidateChanged: boolean };
  }

  t.equal((await applyAndClaim('https://example.com/jobs/e2e-unchanged', 'Unchanged')).candidateChanged, false);

  const deleted = await inject(app.handler, { method: 'DELETE', url: '/api/candidate/files/cv-en.pdf' });
  t.equal(deleted.statusCode < 300, true, deleted.body);
  await setCandidateDocument(app, 'profile', '# Candidate Profile\nJane Doe, updated\n');
  t.equal((await applyAndClaim('https://example.com/jobs/e2e-changed', 'Changed')).candidateChanged, true);

  const resync = await runCli(['sync'], envWithoutUrl);
  t.equal(resync.code, 0, resync.stderr);
  t.notOk(existsSync(join(candidateDir, 'files', 'cv-en.pdf')));
  t.equal(readFileSync(profilePath, 'utf8'), '# Candidate Profile\nJane Doe, updated\n');
  t.equal((await applyAndClaim('https://example.com/jobs/e2e-resynced', 'Resynced')).candidateChanged, false);

  if (process.platform !== 'win32') {
    t.equal(statSync(join(stateDir, 'config.json')).mode & 0o777, 0o600);
    t.equal(statSync(join(stateDir, 'browser-profile')).mode & 0o777, 0o700);
    t.equal(statSync(join(stateDir, 'bridge.log')).mode & 0o777, 0o600);
    t.equal(statSync(join(stateDir, 'tabs', claimed.tabId)).mode & 0o777, 0o700);
    t.equal(statSync(join(stateDir, 'candidate')).mode & 0o777, 0o700);
    t.equal(statSync(join(stateDir, 'candidate', 'files')).mode & 0o777, 0o700);
    t.equal(statSync(join(stateDir, 'candidate', 'files', 'resume.pdf')).mode & 0o777, 0o600);
    t.equal(statSync(profilePath).mode & 0o777, 0o600);
    t.equal(statSync(join(stateDir, 'candidate', 'manifest.json')).mode & 0o777, 0o600);
  }

  const wrongUrlSync = await runCli(['sync', '--url', 'http://127.0.0.1:9'], envWithoutUrl);
  t.not(wrongUrlSync.code, 0);
  t.match(wrongUrlSync.stderr, /paired with/i);

  const proofFile = join(stateDir, 'tabs', claimed.tabId, 'proof.json');
  writeFileSync(proofFile, JSON.stringify({
    submittedAt: '2026-11-24T20:10:00.000Z',
    url: jobUrl,
    fields: { name: 'Jane Doe', email: 'jane@example.com' },
    notes: 'Submitted after user review',
    extraData: { ats: 'greenhouse' },
  }));

  const proofRes = await runCli(['proof', jobId, proofFile], envWithoutUrl);
  t.equal(proofRes.code, 0, proofRes.stderr);
  const proofOut = JSON.parse(proofRes.stdout) as { id: string; applied: 'agent-confirmed'; appliedAt: string; proofPath: string };
  t.equal(proofOut.id, jobId);
  t.equal(proofOut.applied, 'agent-confirmed');
  t.match(proofOut.proofPath, /^apply-proofs\/.+\.json$/);
  t.ok(existsSync(join(app.dataDir, proofOut.proofPath)));

  const jobDetailRes = await fetch(`${httpUrl}/api/jobs/${jobId}`);
  t.equal(jobDetailRes.status, 200);
  const jobDetail = await jobDetailRes.json() as { job: { applied: string | null; appliedAt: string | null } };
  t.equal(jobDetail.job.applied, 'agent-confirmed');
  t.ok(jobDetail.job.appliedAt);
});

t.test('POST /api/agent/disconnect stops the bridge and leaves the server disconnected without re-entering handshake', { skip: 'Depends on OTP pairing removed in ticket 01; re-enabled in ticket 06' }, async t => {
  const app = testApp(t);
  const httpUrl = await listen(app, t);
  const stateDir = mkdtempSync(join(tmpdir(), 'jf-skill-disconnect-'));
  const env = { JOB_FINDER_APPLY_DIR: stateDir, JOB_FINDER_URL: httpUrl };

  t.teardown(async () => {
    try { await runCli(['stop'], env); } catch {}
    try {
      const meta = JSON.parse(readFileSync(join(stateDir, 'bridge.json'), 'utf8')) as { pid?: number };
      if (typeof meta.pid === 'number') process.kill(meta.pid, 'SIGTERM');
    } catch {}
    rmSync(stateDir, { recursive: true, force: true });
  });

  const sse = openSse(`${httpUrl}/api/agent/stream`);
  t.teardown(() => sse.close());
  t.same(await sse.next(), { status: 'disconnected' });

  const startRes = await runCli(['start', '--name', 'Disconnect Agent'], env);
  t.equal(startRes.code, 0, startRes.stderr);
  const handshake = await sse.next();
  t.equal(handshake.status, 'handshake');

  const otpRes = await runCli(['otp', String(handshake.otp)], env);
  t.equal(otpRes.code, 0, otpRes.stderr);
  t.equal((await sse.next()).status, 'connected');
  t.ok(existsSync(join(stateDir, 'token.json')));

  const disconnectRes = await fetch(`${httpUrl}/api/agent/disconnect`, { method: 'POST' });
  t.equal(disconnectRes.status, 200);
  t.same(await sse.next(), { status: 'disconnected' });

  const unexpectedEvent = await Promise.race([
    sse.next(),
    new Promise<null>(r => setTimeout(() => r(null), 1000)),
  ]);
  t.equal(unexpectedEvent, null, 'server must not re-enter handshake after disconnect');
  const stopDeadline = Date.now() + 3000;
  while (Date.now() < stopDeadline && existsSync(join(stateDir, 'bridge.json'))) {
    await new Promise(r => setTimeout(r, 50));
  }
  t.notOk(existsSync(join(stateDir, 'token.json')), 'revoked token file should be cleared');

  const statusRes = await runCli(['status'], env);
  t.equal(statusRes.code, 0, statusRes.stderr);
  const statusOut = JSON.parse(statusRes.stdout) as { status: string };
  t.equal(statusOut.status, 'stopped');

  const freshSse = openSse(`${httpUrl}/api/agent/stream`);
  t.teardown(() => freshSse.close());
  t.same(await freshSse.next(), { status: 'disconnected' });
});
