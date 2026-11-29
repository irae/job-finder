import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import t from 'tap';

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  t.test(`the standalone server closes its streams and exits cleanly on ${signal}`, async t => {
    const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-standalone-'));
    const child = spawn(process.execPath, ['src/main.ts'], {
      env: { ...process.env, JOB_FINDER_DATA_DIR: dataDir, JOB_FINDER_PORT: '0', JOB_FINDER_HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = once(child, 'close');
    t.teardown(async () => {
      child.kill('SIGKILL');
      await exited;
      rmSync(dataDir, { recursive: true, force: true });
    });
    const lines = createInterface({ input: child.stdout });
    const port = await Promise.race([once(lines, 'line').then(([line]) => /port (\d+)$/.exec(line)?.[1]), exited.then(() => undefined)]);
    if (!port) throw new Error('Standalone server did not start');
    const response = await fetch(`http://127.0.0.1:${port}/api/agent/stream`, { headers: { connection: 'close' } });
    t.equal(response.status, 200);
    const reader = response.body!.getReader();
    t.match(Buffer.from((await reader.read()).value!).toString(), 'disconnected');
    child.kill(signal);
    t.same(await exited, [0, null]);
    t.same(await reader.read().catch(() => null), { done: true, value: undefined });
  });
}
