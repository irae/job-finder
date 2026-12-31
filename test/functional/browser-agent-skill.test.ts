import t from 'tap';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { inject } from 'light-my-request';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { openSse, seedJobPage, setCandidateDocument, testApp } from './helpers.ts';

const cliPath = resolve('skills/job-finder-apply/scripts/cli.ts');
const skillPath = resolve('skills/job-finder-apply/SKILL.md');

t.test('hosted skill manifest lists stable hashes and serves only listed files', async t => {
  const app = testApp(t);
  const junkPath = resolve('skills/job-finder-apply/.editor.txt');
  writeFileSync(junkPath, 'untracked editor data');
  t.teardown(() => unlinkSync(junkPath));
  const first = await inject(app.handler, '/api/agent/skill');
  const second = await inject(app.handler, '/api/agent/skill');
  t.equal(first.statusCode, 200);
  t.equal(first.headers['cache-control'], 'no-store');
  const manifest = first.json() as { name: string; version: string; files: { path: string; sha256: string; size: number }[] };
  t.equal(manifest.name, 'job-finder-apply');
  t.equal(manifest.version, (second.json() as typeof manifest).version);
  t.ok(manifest.files.every(file => /\.(md|ts)$/.test(file.path)));
  t.ok(manifest.files.some(file => file.path === 'SKILL.md'));
  t.ok(manifest.files.some(file => file.path === 'pi-extension/index.ts'));
  for (const file of manifest.files) {
    t.match(file.sha256, /^[a-f0-9]{64}$/);
    t.ok(file.size > 0);
    const download = await inject(app.handler, `/api/agent/skill/files/${file.path}`);
    t.equal(download.statusCode, 200, file.path);
    t.equal(Number(download.headers['content-length']), file.size);
    t.equal(download.headers['cache-control'], 'no-store');
  }
  for (const path of ['not-listed.txt', '../package.json', '%2e%2e/package.json', '%252e%252e/package.json']) {
    const download = await inject(app.handler, `/api/agent/skill/files/${path}`);
    t.equal(download.statusCode, 404, path);
  }
});

t.test('CLI installs hosted skill files, skips fresh checks, and records private state', async t => {
  const app = testApp(t);
  const url = await listen(app, t);
  const root = mkdtempSync(join(tmpdir(), 'jf-skill-update-'));
  const installDir = join(root, 'job-finder-apply');
  const stateDir = join(root, 'state');
  cpSync(resolve('skills/job-finder-apply'), installDir, { recursive: true });
  writeFileSync(join(installDir, 'SKILL.md'), 'outdated skill');
  writeFileSync(join(installDir, 'obsolete.txt'), 'remove me');
  mkdirSync(join(installDir, 'obsolete/nested'), { recursive: true });
  writeFileSync(join(installDir, 'obsolete/nested/old.md'), 'remove folder too');
  t.teardown(() => rmSync(root, { recursive: true, force: true }));
  const localCli = join(installDir, 'scripts/cli.ts');
  const run = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolveResult, reject) => {
    const child = spawn(process.execPath, [localCli, ...args], { env: { ...process.env, JOB_FINDER_APPLY_DIR: stateDir }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', code => resolveResult({ code: code ?? 1, stdout, stderr }));
  });
  const first = await run(['update', '--url', url]);
  t.equal(first.code, 0, first.stderr);
  const result = JSON.parse(first.stdout) as { updated: boolean; version: string; previousVersion: string | null };
  t.equal(result.updated, true);
  t.equal(result.previousVersion, null);
  t.notOk(existsSync(join(installDir, 'obsolete.txt')));
  t.notOk(existsSync(join(installDir, 'obsolete')));
  t.equal(readFileSync(join(installDir, 'SKILL.md'), 'utf8'), readFileSync(skillPath, 'utf8'));
  const statePath = join(stateDir, 'skill-update.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8')) as { version: string; url: string; lastCheckedAt: string };
  t.equal(state.version, result.version);
  t.equal(state.url, url);
  if (process.platform !== 'win32') t.equal(statSync(statePath).mode & 0o777, 0o600);
  const current = await run(['update', '--url', url]);
  t.equal(current.code, 0, current.stderr);
  t.equal((JSON.parse(current.stdout) as { updated: boolean }).updated, false);
  const staleSkip = await run(['update', '--if-stale', '--url', url]);
  t.equal(staleSkip.code, 0, staleSkip.stderr);
  t.equal((JSON.parse(staleSkip.stdout) as { updated: boolean }).updated, false);
  const otherUrl = await run(['update', '--if-stale', '--url', 'http://127.0.0.1:1']);
  t.notOk(otherUrl.code === 0);
  const checkout = join(root, 'checkout');
  cpSync(installDir, checkout, { recursive: true });
  writeFileSync(join(checkout, '.git'), 'gitdir: elsewhere');
  const checkoutCli = join(checkout, 'scripts/cli.ts');
  const runCheckout = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolveResult, reject) => {
    const child = spawn(process.execPath, [checkoutCli, ...args], { env: { ...process.env, JOB_FINDER_APPLY_DIR: join(root, 'checkout-state') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', code => resolveResult({ code: code ?? 1, stdout, stderr }));
  });
  const refused = await runCheckout(['update', '--url', url]);
  t.ok(refused.code !== 0);
  t.match(refused.stderr, /git checkout/i);
  const quiet = await runCheckout(['update', '--if-stale', '--url', url]);
  t.equal(quiet.code, 0, quiet.stderr);
  t.same(JSON.parse(quiet.stdout), { updated: false, reason: 'git-checkout' });
  t.ok(JSON.parse(readFileSync(join(root, 'checkout-state/skill-update.json'), 'utf8')).lastCheckedAt);
  const forced = await runCheckout(['update', '--force', '--url', url]);
  t.equal(forced.code, 0, forced.stderr);
});

t.test('CLI stages every hosted file before changing the install', async t => {
  const root = mkdtempSync(join(tmpdir(), 'jf-skill-atomic-'));
  const installDir = join(root, 'skill');
  const stateDir = join(root, 'state');
  cpSync(resolve('skills/job-finder-apply'), installDir, { recursive: true });
  writeFileSync(join(installDir, 'SKILL.md'), 'keep this version');
  writeFileSync(join(installDir, 'obsolete.txt'), 'keep this too');
  const files = [
    { path: 'SKILL.md', content: Buffer.from('replacement skill') },
    { path: 'scripts/cli.ts', content: Buffer.from('replacement cli') },
  ];
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/api/agent/skill') {
      res.end(JSON.stringify({ name: 'job-finder-apply', version: 'next', files: files.map(file => ({ path: file.path, sha256: createHash('sha256').update(file.content).digest('hex'), size: file.content.length })) }));
    } else if (path.endsWith('/SKILL.md')) res.end(files[0]!.content);
    else if (path.endsWith('/cli.ts')) { res.writeHead(503); res.end('offline'); }
    else { res.writeHead(404); res.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.teardown(() => { rmSync(root, { recursive: true, force: true }); server.close(); });
  const port = (server.address() as AddressInfo).port;
  const failed = await runCli(['update', '--url', `http://127.0.0.1:${port}`], { JOB_FINDER_APPLY_DIR: stateDir });
  t.notOk(failed.code === 0);
  t.equal(readFileSync(join(installDir, 'SKILL.md'), 'utf8'), 'keep this version');
  t.equal(readFileSync(join(installDir, 'obsolete.txt'), 'utf8'), 'keep this too');
});

t.test('Windows idle detection uses a parseable PowerShell here-string', async t => {
  const cli = readFileSync(cliPath, 'utf8');
  t.match(cli, /Add-Type @"\\nusing System;[\s\S]*?\\n"@\\n\$i=New-Object/);
  t.match(cli, /GetLastInputInfo/);
});

t.test('skill captures final answers only after the person finishes reviewing', async t => {
  const skill = readFileSync(skillPath, 'utf8');
  const handoff = skill.indexOf('ask the person to tell you when they have finished reviewing');
  const capture = skill.indexOf('capture every field on the form across all steps and frames');
  const save = skill.indexOf('use this one capture for both `answers save`');
  t.ok(handoff >= 0 && handoff < capture && capture < save);
  t.match(skill.slice(capture), /passwords, hidden inputs, and CSRF tokens/);
  t.match(skill.slice(save), /run before proof/);
  t.ok(skill.includes('\n1. At session start, run `node scripts/cli.ts update --if-stale`'));
  t.match(skill, /Finish when current, or after an update re-read this file/);
  t.match(skill, /reload or restart Pi/);
});

t.test('skill checks for an Apply Blocker on opening the posting before filling', async t => {
  const skill = readFileSync(skillPath, 'utf8');
  const open = skill.indexOf('Open the Job URL');
  const blocker = skill.indexOf('If the posting is gone');
  const fill = skill.indexOf('Fill the form through all relevant steps');
  t.ok(open >= 0 && open < blocker && blocker < fill);
  t.match(skill.slice(blocker, fill), /skip the rest of that Job/);
  t.match(skill.slice(blocker, fill), /node scripts\/cli\.ts blocker/);
});

t.test('skill guardrails state the agent operating boundaries', async t => {
  const skill = readFileSync(skillPath, 'utf8');
  const guardrailsStart = skill.indexOf('## Guardrails');
  const guardrailsEnd = skill.indexOf('## Pair, recover, and listen');
  t.ok(guardrailsStart >= 0 && guardrailsEnd > guardrailsStart);
  const guardrails = skill.slice(guardrailsStart, guardrailsEnd);
  t.match(guardrails, /\.\/candidate-notes\.md/);
  t.match(guardrails, /<stateDir>/);
  t.match(guardrails, /Job Finder API/);
  t.match(guardrails, /process/i);
  t.match(guardrails, /source/i);
  t.match(guardrails, /data directory/i);
  t.match(guardrails, /database/i);
  t.match(guardrails, /local ports/i);
  t.match(skill, /\$XDG_DATA_HOME\/job-finder-apply/);
});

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
    const child = spawn(process.execPath, [cliPath, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', code => resolveResult({ code: code ?? 1, stdout, stderr }));
  });
}

function spawnCli(args: string[], env: Record<string, string>) {
  const child: ChildProcess = spawn(process.execPath, [cliPath, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', chunk => { stdout += String(chunk); });
  child.stderr?.on('data', chunk => { stderr += String(chunk); });
  const done = new Promise<{ code: number; stdout: string; stderr: string }>(resolveResult => child.on('close', code => resolveResult({ code: code ?? 1, stdout, stderr })));
  return { child, done };
}

t.test('skill CLI pairs, recovers, acknowledges, saves answers, and posts proof over REST', async t => {
  const app = testApp(t);
  const url = await listen(app, t);
  const stateDir = mkdtempSync(join(tmpdir(), 'jf-skill-e2e-'));
  const env = { JOB_FINDER_APPLY_DIR: stateDir, JOB_FINDER_URL: url };
  t.teardown(() => rmSync(stateDir, { recursive: true, force: true }));

  const pairing = await fetch(`${url}/api/agent/pairing-token`, { method: 'POST' });
  t.equal(pairing.status, 200);
  const { pairingToken } = await pairing.json() as { pairingToken: string };
  const pair = await runCli(['pair', pairingToken, '--url', url, '--name', 'E2E Agent'], env);
  t.equal(pair.code, 0, pair.stderr);
  t.match(pair.stdout, /"ok": true/);
  t.ok(existsSync(join(stateDir, 'token.json')));
  const token = (JSON.parse(readFileSync(join(stateDir, 'token.json'), 'utf8')) as { token: string }).token;
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const rest = await runCli(['rest'], env);
  t.equal(rest.code, 0, rest.stderr);
  t.match(rest.stdout, /GET \/api\/agent\/pending/);
  t.match(rest.stdout, /type.*connected/);
  t.match(rest.stdout, /candidate-documents/);
  t.match(rest.stdout, /\/api\/agent\/jobs\/:id\/blocker/);

  const jobUrl = 'https://example.com/jobs/skill-cli';
  const intake = await fetch(`${url}/api/intake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'skill-test', jobs: [{ url: jobUrl, title: 'Engineer', company: 'Acme' }] }) });
  t.equal(intake.status, 200);
  seedJobPage(app, jobUrl, 'Build software.');
  const jobId = encodeJobId(jobUrl);
  const pending = await runCli(['pending'], env);
  t.equal(pending.code, 0, pending.stderr);
  t.same((JSON.parse(pending.stdout) as { jobs: unknown[] }).jobs.length, 0);
  const applied = await fetch(`${url}/api/jobs/${jobId}/apply`, { method: 'POST' });
  t.equal(applied.status, 200);
  const current = await runCli(['pending'], env);
  t.equal(current.code, 0, current.stderr);
  t.equal((JSON.parse(current.stdout) as { jobs: { id: string }[] }).jobs[0]?.id, jobId);
  const ack = await runCli(['ack', jobId], env);
  t.equal(ack.code, 0, ack.stderr);
  const acknowledged = await runCli(['pending', '--include-acknowledged'], env);
  t.equal((JSON.parse(acknowledged.stdout) as { jobs: { applied: string }[] }).jobs[0]?.applied, 'agent-acknowledged');

  const answerFile = join(stateDir, 'answers.json');
  writeFileSync(answerFile, JSON.stringify({ host: 'jobs.example.com', answers: [{ question: 'Why Acme?', answer: 'Strong mission', field: 'motivation' }] }));
  const save = await runCli(['answers', 'save', jobId, answerFile], env);
  t.equal(save.code, 0, save.stderr);
  const answers = await runCli(['answers', 'get', '--limit', '10'], env);
  t.equal(answers.code, 0, answers.stderr);
  t.equal((JSON.parse(answers.stdout) as { answers: { answer: string }[] }).answers[0]?.answer, 'Strong mission');
  const blocker = await runCli(['blocker', jobId, 'job-unavailable', '--reason', 'Applications are closed'], env);
  t.equal(blocker.code, 0, blocker.stderr);
  t.equal((JSON.parse(blocker.stdout) as { applyBlocker: string; applyBlockerReason: string }).applyBlocker, 'job-unavailable');
  const archived = await fetch(`${url}/api/jobs/${jobId}?view=archived&incomplete=true`);
  t.equal(((await archived.json()) as { job: { applyBlockerReason: string } }).job.applyBlockerReason, 'Applications are closed');
  const closed = await runCli(['blocker', jobId, 'job-closed'], env);
  t.equal(closed.code, 0, closed.stderr);
  t.match(JSON.parse(closed.stdout), { applyBlocker: 'job-closed', closed: true, closedReason: 'agent:job-closed' });
  const reference = await runCli(['rest'], env);
  t.match(reference.stdout, 'job-unavailable, job-closed, candidate-ineligible');
  const skill = await (await fetch(`${url}/api/agent/skill/files/SKILL.md`)).text();
  t.match(skill, '`job-unavailable`, `job-closed`, `candidate-ineligible`');
  await fetch(`${url}/api/jobs/${jobId}/apply`, { method: 'POST' });
  const restarted = await fetch(`${url}/api/jobs/${jobId}?view=started&incomplete=true`);
  t.equal(((await restarted.json()) as { job: { applyBlocker: string | null; archived: boolean } }).job.applyBlocker, null);

  await setCandidateDocument(app, 'profile', '# Candidate Profile\nSynthetic candidate.');
  mkdirSync(join(app.dataDir, 'candidate-files'), { recursive: true });
  writeFileSync(join(app.dataDir, 'candidate-files', 'resume.pdf'), Buffer.from('%PDF-1.4 synthetic fixture'));
  const sync = await runCli(['sync'], env);
  t.equal(sync.code, 0, sync.stderr);
  const synced = JSON.parse(sync.stdout) as { files: { type: string; name: string; path: string }[]; inUse: { profile: string | null } };
  t.equal(synced.files.length, 2);
  t.ok(synced.files.some(file => file.type === 'pdf' && file.name === 'resume.pdf' && statSync(file.path).size > 0));
  t.equal(readFileSync(synced.inUse.profile!, 'utf8'), '# Candidate Profile\nSynthetic candidate.');
  const candidateFiles = await fetch(`${url}/api/agent/candidate-files`, { headers: auth });
  t.equal(candidateFiles.status, 200);
  const proofFile = join(stateDir, 'proof.json');
  writeFileSync(proofFile, JSON.stringify({ submittedAt: new Date().toISOString(), url: jobUrl, fields: { name: 'Synthetic Candidate', 'Middle name': '' } }));
  const proof = await runCli(['proof', jobId, proofFile], env);
  t.equal(proof.code, 0, proof.stderr);
  t.equal((JSON.parse(proof.stdout) as { applied: string }).applied, 'agent-confirmed');
  const idle = await runCli(['idle'], env);
  t.equal(idle.code, 0, idle.stderr);
  t.match(idle.stdout, /"idleSeconds"/);
  t.notOk(existsSync(join(stateDir, 'queue')));
  t.notOk(existsSync(join(stateDir, 'bridge.log')));
  t.notOk(existsSync(join(stateDir, 'bridge.json')));
});

t.test('watch and wait print Apply events from the direct WebSocket', async t => {
  const app = testApp(t);
  const url = await listen(app, t);
  const stateDir = mkdtempSync(join(tmpdir(), 'jf-skill-watch-'));
  const env = { JOB_FINDER_APPLY_DIR: stateDir, JOB_FINDER_URL: url };
  const children: ChildProcess[] = [];
  t.teardown(async () => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
    rmSync(stateDir, { recursive: true, force: true });
  });
  const tokenResponse = await fetch(`${url}/api/agent/pairing-token`, { method: 'POST' });
  const { pairingToken } = await tokenResponse.json() as { pairingToken: string };
  const pair = await runCli(['pair', pairingToken, '--url', url], env);
  t.equal(pair.code, 0, pair.stderr);
  const sse = openSse(`${url}/api/agent/stream`);
  t.teardown(() => sse.close());
  t.same(await sse.next(), { status: 'disconnected' });

  const jobUrl = 'https://example.com/jobs/watch';
  await fetch(`${url}/api/intake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'skill-test', jobs: [{ url: jobUrl, title: 'Engineer', company: 'Acme' }] }) });
  seedJobPage(app, jobUrl, 'Build software.');
  const jobId = encodeJobId(jobUrl);
  const waiting = spawnCli(['wait', '--timeout', '5000'], env);
  children.push(waiting.child);
  t.equal((await sse.next()).status, 'connected');
  const applied = await fetch(`${url}/api/jobs/${jobId}/apply`, { method: 'POST' });
  t.equal(applied.status, 200);
  const event = await waiting.done;
  t.equal(event.code, 0, event.stderr);
  const waitLines = event.stdout.trim().split('\n').map(line => JSON.parse(line) as { type: string; expiresAt?: string; url?: string });
  t.equal(waitLines[0]?.type, 'connected');
  t.equal(waitLines[0]?.url, url);
  t.ok(waitLines[0]?.expiresAt);
  t.equal(waitLines[1]?.type, 'apply');

  const watcher = spawnCli(['watch'], env);
  children.push(watcher.child);
  t.equal((await sse.next()).status, 'disconnected');
  t.equal((await sse.next()).status, 'connected');
  const nextUrl = 'https://example.com/jobs/watch-again';
  await fetch(`${url}/api/intake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'skill-test', jobs: [{ url: nextUrl, title: 'Engineer II', company: 'Acme' }] }) });
  seedJobPage(app, nextUrl, 'Build software.');
  const applyAgain = await fetch(`${url}/api/jobs/${encodeJobId(nextUrl)}/apply`, { method: 'POST' });
  t.equal(applyAgain.status, 200);
  await new Promise(r => setTimeout(r, 150));
  watcher.child.kill('SIGTERM');
  const watchEvent = await watcher.done;
  const watchLines = watchEvent.stdout.trim().split('\n').map(line => JSON.parse(line) as { type: string });
  t.equal(watchLines[0]?.type, 'connected');
  t.equal(watchLines[1]?.type, 'apply');
});
