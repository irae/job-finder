import t from 'tap';
import { inject } from 'light-my-request';
import { fileURLToPath } from 'node:url';
import { testApp } from './helpers.ts';

const app = testApp(t, { uiDir: fileURLToPath(new URL('../fixtures/ui/', import.meta.url)) });

t.test('serves the Inbox on a direct browser visit', async t => {
  for (const url of ['/', '/inbox?show=incomplete']) {
    const response = await inject(app.handler, { method: 'GET', url });
    t.equal(response.statusCode, 200);
    t.match(response.headers['content-type'], /^text\/html/);
    t.equal(response.body.trimEnd(), '<title>Job Finder</title>');
  }
});

t.test('serves linked public icons and manifest with their real content types', async t => {
  const assets = [
    ['/favicon.svg', 'image/svg+xml'],
    ['/favicon.ico', 'image/vnd.microsoft.icon'],
    ['/apple-touch-icon.png', 'image/png'],
    ['/manifest.webmanifest', 'application/manifest+json'],
    ['/icon-192.png', 'image/png'],
    ['/icon-512.png', 'image/png'],
  ];
  for (const [url, contentType] of assets) {
    const response = await inject(app.handler, { method: 'GET', url });
    t.equal(response.statusCode, 200, url);
    t.match(response.headers['content-type'], contentType, url);
    t.ok(response.rawPayload.length > 0, url);
  }
});

t.test('serves the built JavaScript but does not turn missing assets into pages', async t => {
  const asset = await inject(app.handler, { method: 'GET', url: '/assets/app.js?v=1' });
  t.equal(asset.statusCode, 200);
  t.match(asset.headers['content-type'], /javascript/);
  t.equal(asset.body.trimEnd(), 'console.log("Job Finder");');

  const missing = await inject(app.handler, { method: 'GET', url: '/assets/missing.js' });
  t.equal(missing.statusCode, 404);
});

t.test('keeps API responses separate from the browser fallback', async t => {
  const status = await inject(app.handler, { method: 'GET', url: '/api/status' });
  t.equal(status.statusCode, 200);
  t.equal(status.json().totalJobs, 0);

  const missing = await inject(app.handler, { method: 'GET', url: '/api/missing' });
  t.equal(missing.statusCode, 404);
  t.same(missing.json(), { error: 'Not found' });
});
