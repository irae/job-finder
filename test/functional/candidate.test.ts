import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import { testApp } from './helpers.ts';

type App = { handler: Parameters<typeof inject>[0] };
type Document = { id: number; kind: string; title: string; markdown: string; createdDate: string; savedDate: string;
  archivedDate: string | null; inUse: boolean };

const list = async (app: App, kind = 'profile') => {
  const response = await inject(app.handler, `/api/candidate/documents?kind=${kind}`);
  t.equal(response.statusCode, 200, response.body);
  return response.json().documents as Document[];
};
const create = (app: App, payload: object) => inject(app.handler, { method: 'POST', url: '/api/candidate/documents', payload });
const save = (app: App, id: number, payload: object) => inject(app.handler, { method: 'PUT', url: `/api/candidate/documents/${id}`, payload });
const use = (app: App, id: number) => inject(app.handler, { method: 'POST', url: `/api/candidate/documents/${id}/use`, headers: { 'content-type': 'application/json' } });
const archive = (app: App, id: number) => inject(app.handler, { method: 'POST', url: `/api/candidate/documents/${id}/archive`, headers: { 'content-type': 'application/json' } });
const restore = (app: App, id: number) => inject(app.handler, { method: 'POST', url: `/api/candidate/documents/${id}/restore`, headers: { 'content-type': 'application/json' } });

t.test('the first document created of a kind is in use and is listed with its dates', async t => {
  const app = testApp(t);
  t.same(await list(app), []);
  t.same(await list(app, 'preferences'), []);
  const response = await create(app, { kind: 'profile', title: ' Staff engineer ', markdown: '# Jane\n\nStaff engineer' });
  t.equal(response.statusCode, 201, response.body);
  const created = response.json() as Document;
  t.match(created, { id: Number, kind: 'profile', title: 'Staff engineer', markdown: '# Jane\n\nStaff engineer',
    createdDate: /Z$/, archivedDate: null, inUse: true });
  t.equal(created.savedDate, created.createdDate);
  t.same(await list(app), [created]);
  t.same(await list(app, 'preferences'), []);

  const second = (await create(app, { kind: 'profile', title: 'Manager', markdown: 'Manager' })).json() as Document;
  t.equal(second.inUse, false);
  t.same((await list(app)).map(document => [document.title, document.inUse]), [['Manager', false], ['Staff engineer', true]]);

  const preferences = (await create(app, { kind: 'preferences', title: 'Staff engineer', markdown: 'Remote' })).json() as Document;
  t.match(preferences, { kind: 'preferences', inUse: true });

  const reopened = createApp(app.dataDir);
  t.teardown(reopened.close);
  t.same((await list(reopened)).map(document => [document.title, document.inUse]), [['Manager', false], ['Staff engineer', true]]);
});

t.test('Use in Judgments switches the in-use document of that kind only', async t => {
  const app = testApp(t);
  const first = (await create(app, { kind: 'profile', title: 'First', markdown: 'One' })).json() as Document;
  const second = (await create(app, { kind: 'profile', title: 'Second', markdown: 'Two' })).json() as Document;
  const preferences = (await create(app, { kind: 'preferences', title: 'Wants', markdown: 'Remote' })).json() as Document;
  const response = await use(app, second.id);
  t.equal(response.statusCode, 200, response.body);
  t.match(response.json(), { id: second.id, inUse: true, savedDate: second.savedDate });
  t.same((await list(app)).map(document => [document.id, document.inUse]), [[first.id, false], [second.id, true]]);
  t.same((await list(app, 'preferences')).map(document => document.inUse), [true]);
  t.equal((await use(app, preferences.id)).statusCode, 200);
  t.same((await list(app)).map(document => document.inUse), [false, true]);
  t.equal((await use(app, 9999)).statusCode, 404);
  t.equal((await inject(app.handler, { method: 'POST', url: `/api/candidate/documents/${first.id}/use` })).statusCode, 415);
});

t.test('saving changes the title and Markdown and the saved date; an unchanged save keeps it', async t => {
  const app = testApp(t);
  const created = (await create(app, { kind: 'preferences', title: 'Wants', markdown: 'Remote' })).json() as Document;
  await new Promise(resolve => setTimeout(resolve, 5));
  const response = await save(app, created.id, { title: 'Wants v2', markdown: 'Remote or hybrid', lastSavedDate: created.savedDate });
  t.equal(response.statusCode, 200, response.body);
  const saved = response.json() as Document;
  t.match(saved, { id: created.id, title: 'Wants v2', markdown: 'Remote or hybrid', createdDate: created.createdDate, inUse: true });
  t.not(saved.savedDate, created.savedDate);
  t.same(await list(app, 'preferences'), [saved]);

  await new Promise(resolve => setTimeout(resolve, 5));
  const unchanged = await save(app, created.id, { title: 'Wants v2', markdown: 'Remote or hybrid', lastSavedDate: saved.savedDate });
  t.equal(unchanged.statusCode, 200);
  t.same(unchanged.json(), saved);
  t.equal((await save(app, 9999, { title: 'X', markdown: 'Y', lastSavedDate: saved.savedDate })).statusCode, 404);
});

t.test('a save based on an older saved date is refused with 409 and changes nothing', async t => {
  const app = testApp(t);
  const created = (await create(app, { kind: 'profile', title: 'Profile', markdown: 'One' })).json() as Document;
  await new Promise(resolve => setTimeout(resolve, 5));
  const elsewhere = (await save(app, created.id, { title: 'Profile', markdown: 'Two', lastSavedDate: created.savedDate })).json() as Document;
  const stale = await save(app, created.id, { title: 'Profile', markdown: 'Three', lastSavedDate: created.savedDate });
  t.equal(stale.statusCode, 409);
  t.match(stale.json(), { error: /changed elsewhere, reload/i });
  t.equal((await save(app, created.id, { title: 'Profile', markdown: 'Three' })).statusCode, 409);
  t.same(await list(app), [elsewhere]);

  const other = (await create(app, { kind: 'profile', title: 'Other', markdown: 'Four' })).json() as Document;
  t.equal((await save(app, created.id, { title: 'Other', markdown: 'Three', lastSavedDate: created.savedDate })).statusCode, 409);
  t.equal((await save(app, other.id, { title: 'Other', markdown: '', lastSavedDate: created.savedDate })).statusCode, 409);
});

t.test('back-to-back changed saves get strictly increasing saved dates', async t => {
  const app = testApp(t);
  const RealDate = Date;
  const frozen = RealDate.parse('2026-11-28T12:00:00.000Z');
  globalThis.Date = class extends RealDate {
    constructor(...args: [] | [string | number]) { super(...(args.length ? args : [frozen]) as [number]); }
    static now() { return frozen; }
  } as DateConstructor;
  t.teardown(() => { globalThis.Date = RealDate; });
  let document = (await create(app, { kind: 'profile', title: 'Fast', markdown: 'v0' })).json() as Document;
  for (let n = 1; n <= 5; n++) {
    const saved = (await save(app, document.id, { title: 'Fast', markdown: `v${n}`, lastSavedDate: document.savedDate })).json() as Document;
    t.ok(saved.savedDate > document.savedDate, `save ${n} moved the saved date forward`);
    document = saved;
  }
});

t.test('blank Markdown, an empty title, a duplicate title and an unknown kind are refused with 400', async t => {
  const app = testApp(t);
  const created = (await create(app, { kind: 'profile', title: 'Staff Engineer', markdown: 'One' })).json() as Document;
  const other = (await create(app, { kind: 'profile', title: 'Manager', markdown: 'Two' })).json() as Document;
  for (const payload of [
    { kind: 'profile', title: 'New', markdown: ' \n' },
    { kind: 'profile', title: 'New' },
    { kind: 'profile', title: '  ', markdown: 'Three' },
    { kind: 'profile', markdown: 'Three' },
    { kind: 'profile', title: 'staff engineer', markdown: 'Three' },
    { kind: 'profile', title: ' MANAGER ', markdown: 'Three' },
    { kind: 'resume', title: 'New', markdown: 'Three' },
    { title: 'New', markdown: 'Three' },
  ]) {
    const response = await create(app, payload);
    t.equal(response.statusCode, 400, JSON.stringify(payload));
    t.type(response.json().error, 'string');
  }
  t.match((await create(app, { kind: 'profile', title: 'STAFF ENGINEER', markdown: 'x' })).json(),
    { error: 'A Profile titled "Staff Engineer" already exists' });
  for (const payload of [
    { title: 'Staff Engineer', markdown: '', lastSavedDate: created.savedDate },
    { title: '', markdown: 'One', lastSavedDate: created.savedDate },
    { title: 'manager', markdown: 'One', lastSavedDate: created.savedDate },
  ]) t.equal((await save(app, created.id, payload)).statusCode, 400, JSON.stringify(payload));
  t.equal((await save(app, created.id, { title: 'STAFF ENGINEER', markdown: 'One', lastSavedDate: created.savedDate })).statusCode, 200);
  t.equal((await create(app, { kind: 'preferences', title: 'Manager', markdown: 'Remote' })).statusCode, 201);
  t.same((await list(app)).map(document => document.title), ['Manager', 'STAFF ENGINEER']);
  t.equal(other.inUse, false);
  t.equal((await inject(app.handler, '/api/candidate/documents')).statusCode, 400);
  t.equal((await inject(app.handler, '/api/candidate/documents?kind=resume')).statusCode, 400);
  t.equal((await inject(app.handler, { method: 'POST', url: '/api/candidate/documents', payload: 'x', headers: { 'content-type': 'text/plain' } })).statusCode, 415);
});

t.test('archiving keeps a document listed with its archived date and restoring clears it', async t => {
  const app = testApp(t);
  const inUse = (await create(app, { kind: 'profile', title: 'In use', markdown: 'One' })).json() as Document;
  const spare = (await create(app, { kind: 'profile', title: 'Spare', markdown: 'Two' })).json() as Document;
  const archived = await archive(app, spare.id);
  t.equal(archived.statusCode, 200, archived.body);
  t.match(archived.json(), { id: spare.id, title: 'Spare', markdown: 'Two', savedDate: spare.savedDate, archivedDate: /Z$/, inUse: false });
  t.same(await list(app), [{ ...inUse }, archived.json()]);
  t.equal((await archive(app, spare.id)).json().archivedDate, archived.json().archivedDate);

  const reopened = createApp(app.dataDir);
  t.teardown(reopened.close);
  t.same((await list(reopened)).map(document => document.archivedDate), [null, archived.json().archivedDate]);

  const restored = await restore(app, spare.id);
  t.equal(restored.statusCode, 200, restored.body);
  t.same(restored.json(), { ...spare, archivedDate: null });
  t.equal((await restore(app, spare.id)).statusCode, 200);
  t.same(await list(app), [inUse, spare]);
  t.equal((await archive(app, 9999)).statusCode, 404);
  t.equal((await restore(app, 9999)).statusCode, 404);
  t.equal((await inject(app.handler, { method: 'POST', url: `/api/candidate/documents/${spare.id}/archive` })).statusCode, 415);
});

t.test('the in-use document cannot be archived and an archived one cannot be put in use', async t => {
  const app = testApp(t);
  const first = (await create(app, { kind: 'profile', title: 'First', markdown: 'One' })).json() as Document;
  const second = (await create(app, { kind: 'profile', title: 'Second', markdown: 'Two' })).json() as Document;
  const blocked = await archive(app, first.id);
  t.equal(blocked.statusCode, 400);
  t.match(blocked.json(), { error: 'Put another Profile in use before archiving First' });

  t.equal((await archive(app, second.id)).statusCode, 200);
  const refused = await use(app, second.id);
  t.equal(refused.statusCode, 400);
  t.match(refused.json(), { error: 'Restore Second before putting it in use' });
  t.same((await list(app)).map(document => [document.title, document.inUse, !!document.archivedDate]),
    [['First', true, false], ['Second', false, true]]);

  t.equal((await restore(app, second.id)).statusCode, 200);
  t.equal((await use(app, second.id)).statusCode, 200);
  t.equal((await archive(app, first.id)).statusCode, 200);
  t.same((await list(app)).map(document => [document.title, document.inUse, !!document.archivedDate]),
    [['First', false, true], ['Second', true, false]]);
});

t.test('an archived title still counts as taken', async t => {
  const app = testApp(t);
  await create(app, { kind: 'profile', title: 'In use', markdown: 'One' });
  const spare = (await create(app, { kind: 'profile', title: 'Old CV', markdown: 'Two' })).json() as Document;
  await archive(app, spare.id);
  const response = await create(app, { kind: 'profile', title: 'old cv', markdown: 'Three' });
  t.equal(response.statusCode, 400);
  t.match(response.json(), { error: 'A Profile titled "Old CV" already exists' });
  const other = (await create(app, { kind: 'profile', title: 'Other', markdown: 'Four' })).json() as Document;
  t.equal((await save(app, other.id, { title: 'OLD CV', markdown: 'Four', lastSavedDate: other.savedDate })).statusCode, 400);
  t.equal((await save(app, spare.id, { title: 'Old CV v2', markdown: 'Two', lastSavedDate: spare.savedDate })).statusCode, 200);
});

t.test('the file-backed Candidate endpoints are gone', async t => {
  const app = testApp(t);
  t.equal((await inject(app.handler, '/api/profile')).statusCode, 404);
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/profile/selected', payload: { path: 'a.md' } })).statusCode, 404);
  t.equal((await inject(app.handler, '/api/candidate/preferences')).statusCode, 404);
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/candidate/preferences/selected', payload: { path: null } })).statusCode, 404);
  t.equal((await inject(app.handler, { method: 'POST', url: '/api/candidate/refresh', payload: {} })).statusCode, 404);
});
