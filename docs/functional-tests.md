# Functional tests

Functional tests use tap and `light-my-request` to exercise the app's HTTP handler without listening on a port. Use synthetic fixtures from `test/fixtures/`; tests never use shared app data.

Create an app with `testApp(t)` from `test/functional/helpers.ts`. It creates an isolated temporary data directory and registers cleanup with the supplied tap test. By default, `testApp` throws on JEV calls and Job Page fetches so tests don't reach the paid service or real posting sites. Pass `jev` or `fetchPage` to supply controlled responses. Prefer one app per test file, attached to the root `t`, and share it between that file's tests. Tests may create additional apps when isolation is needed. Shared tests see each other's writes, so choose inputs accordingly.

Use `fixture('jobs')` to read the raw JSON fixture for a request. Add fixture names to the helper as fixtures are introduced.

```typescript
import t from 'tap';
import { inject } from 'light-my-request';
import { fixture, testApp } from './helpers.ts';

const app = testApp(t);

t.test('accepts a batch', async t => {
  const response = await inject(app.handler, {
    method: 'POST', url: '/api/intake', payload: fixture('jobs'),
  });
  t.equal(response.statusCode, 200);
});
```

For asynchronous Pipeline behavior, wait with `await app.pipeline.idle()` before asserting persisted outcomes; it waits for the runnable queue to drain, not for future Job Page deferrals. Stub `jev` and `fetchPage` with controlled responses, and assert deferral state or resume behavior without making real network calls.

Run the functional suite with `npm run test:functional`.
