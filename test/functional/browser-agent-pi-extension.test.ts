import t from 'tap';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { writeConfig, writeStoredToken } from '../../skills/job-finder-apply/scripts/state.ts';
import extension from '../../skills/job-finder-apply/pi-extension/index.ts';

async function until(condition: () => boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return true;
}

t.test('Pi extension authenticates, forwards Apply messages, and disconnects on shutdown', async t => {
  const stateDir = mkdtempSync(join(tmpdir(), 'jf-pi-extension-'));
  t.teardown(() => rmSync(stateDir, { recursive: true, force: true }));
  const copiedSkill = join(stateDir, 'skill');
  cpSync(join(import.meta.dirname, '../../skills/job-finder-apply'), copiedSkill, { recursive: true });
  const loaded = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(new URL(`file://${join(copiedSkill, 'pi-extension/index.ts')}`).href)})`], { encoding: 'utf8' });
  t.equal(loaded.status, 0, loaded.stderr);
  writeConfig(stateDir, { url: 'http://127.0.0.1:0' });
  const server = new WebSocketServer({ port: 0 });
  await once(server, 'listening');
  t.teardown(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  const url = `http://127.0.0.1:${address.port}`;
  writeConfig(stateDir, { url });
  const authFile = join(stateDir, 'custom-token.json');
  writeStoredToken(authFile, { token: 'saved-secret', expiresAt: new Date(Date.now() + 60000).toISOString(), url });
  const previousAuthFile = process.env.JOB_FINDER_AUTH_FILE;
  process.env.JOB_FINDER_AUTH_FILE = authFile;
  t.teardown(() => { if (previousAuthFile === undefined) delete process.env.JOB_FINDER_AUTH_FILE; else process.env.JOB_FINDER_AUTH_FILE = previousAuthFile; });
  let authenticated = false;
  let closed = false;
  let connections = 0;
  let latestSocket: import('ws').WebSocket | undefined;
  server.on('connection', socket => {
    connections += 1;
    latestSocket = socket;
    socket.on('message', raw => {
      const message = JSON.parse(String(raw)) as { type: string; token: string };
      authenticated = message.type === 'auth' && message.token === 'saved-secret';
      socket.send(JSON.stringify({ type: 'auth:ok', expiresAt: new Date(Date.now() + 60_000).toISOString(), candidate: [] }));
      socket.send(JSON.stringify({ type: 'apply', job: { id: 'job-1' }, pending: [], candidate: {} }));
    });
    socket.on('close', () => { closed = true; });
  });
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const commands = new Map<string, { handler: (...args: any[]) => unknown }>();
  const messages: unknown[] = [];
  const executions: unknown[][] = [];
  const fake = {
    on: (event: string, handler: (...args: any[]) => unknown) => { handlers.set(event, handler); return () => {}; },
    registerCommand: (name: string, command: { handler: (...args: any[]) => unknown }) => commands.set(name, command),
    sendMessage: (message: unknown, options: unknown) => messages.push({ message, options }),
    exec: async (command: string, args: string[]) => { executions.push([command, ...args]); return { stdout: '', stderr: '', code: 0 }; },
  };
  extension(fake as never, stateDir);
  await handlers.get('session_start')?.({}, {});
  t.ok(await until(() => authenticated && messages.length === 2), 'reports connection and forwards the first Apply message');
  const connected = messages[0] as { message: { customType: string; content: string }; options: Record<string, unknown> };
  t.equal(connected.message.customType, 'job-finder-apply');
  t.match(connected.message.content, /connected.*Browser Agent/i);
  t.match(connected.message.content, url);
  t.notOk(connected.options.triggerTurn);
  t.notOk(connected.options.deliverAs);
  latestSocket?.close();
  t.ok(await until(() => connections === 2 && messages.length === 4), 'reconnects after a transient drop');
  await commands.get('apply-pending')?.handler('', { ui: { notify: () => {} } });
  t.match(executions[0], ['node', /cli\.ts$/, 'pending']);
  t.equal(messages.length, 4);
  t.equal((messages[1] as { message: { customType: string } }).message.customType, 'job-finder-apply');
  t.equal((messages[2] as { message: { customType: string } }).message.customType, 'job-finder-apply');
  await commands.get('apply-disconnect')?.handler('', { ui: { notify: () => {} } });
  await new Promise(resolve => setTimeout(resolve, 1_100));
  t.equal(connections, 2);
  await handlers.get('session_shutdown')?.({}, {});
  t.ok(await until(() => closed), 'closes the socket on shutdown');
});
