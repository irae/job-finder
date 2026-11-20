import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';

const backend = createHttpServer((req, res) => {
  res.writeHead(req.url === '/api/jobs?test=1' ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ path: req.url }));
});
let vite: ViteDevServer;
let base: string;
let previousPort: string | undefined;

beforeAll(async () => {
  await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve));
  previousPort = process.env.JOB_FINDER_PORT;
  process.env.JOB_FINDER_PORT = String((backend.address() as AddressInfo).port);
  vite = await createServer({ configFile: 'ui/vite.config.ts', root: 'ui', server: { port: 0, strictPort: false } });
  await vite.listen();
  base = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await vite?.close();
  await new Promise<void>((resolve, reject) => backend.close(error => error ? reject(error) : resolve()));
  if (previousPort === undefined) delete process.env.JOB_FINDER_PORT;
  else process.env.JOB_FINDER_PORT = previousPort;
});

test('proxies API paths unchanged, including unknown paths', async () => {
  const jobs = await fetch(`${base}/api/jobs?test=1`);
  expect(jobs.status).toBe(200);
  expect(await jobs.json()).toEqual({ path: '/api/jobs?test=1' });
  const missing = await fetch(`${base}/api/unknown`, { headers: { accept: 'text/html' } });
  expect(missing.status).toBe(404);
  expect(missing.headers.get('content-type')).toContain('application/json');
  expect(await missing.json()).toEqual({ path: '/api/unknown' });
});

test('serves the SPA for page URLs', async () => {
  for (const path of ['/', '/jobs', '/unknown']) {
    const response = await fetch(base + path, { headers: { accept: 'text/html' } });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<div id="app"></div>');
  }
});
