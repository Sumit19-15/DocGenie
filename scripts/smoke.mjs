import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

const base = process.env.DOCGENIE_URL || 'http://localhost:5080';
const fixture = (name) => readFile(new URL(`../sample-data/pdfs/${name}`, import.meta.url));

function check(path, { cookie, body, method, headers = {} } = {}) {
  if (cookie) headers.cookie = cookie;
  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(body);
  }
  return fetch(base + path, { method: method || (body ? 'POST' : 'GET'), body, headers });
}
async function requestJSON(path, options) {
  const response = await check(path, options);
  assert(response.ok, `${path} returned ${response.status}: ${response.ok ? '' : await response.text()}`);
  return response.json();
}
async function login(account) {
  const response = await check('/api/auth/login', {
    body: { email: `${account}@docgenie.local`, password: 'MeridianDemo!26' },
  });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}
async function ask(cookie, question) {
  const session = await requestJSON('/api/chat/sessions', { cookie, body: { title: 'Access and version smoke test' } });
  const response = await check('/api/chat/stream', { cookie, body: { sessionId: session.id, question } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const events = await response.text();
  assert.match(events, /event: sources/);
  assert.match(events, /event: delta/);
  assert.match(events, /event: done/);
  assert.doesNotMatch(events, /event: error/);
  const result = JSON.parse(events.match(/event: done\ndata: (.*)/)[1]);
  return { session, result, events };
}

const admin = await login('admin');
const a = await login('engineer.a');
const b = await login('engineer.b');
const head = await login('head');
let documents = [];
for (let attempt = 0; attempt < 90; attempt += 1) {
  documents = await requestJSON('/api/documents', { cookie: admin });
  if (documents.length === 18 && documents.every(({ status }) => status === 'ready')) break;
  await setTimeout(1000);
}
assert(documents.length === 18 && documents.every(({ status }) => status === 'ready'));

const river = documents.find(({ fixtureKey }) => fixtureKey === 'mom-b-01');
const spec = documents.find(({ fixtureKey }) => fixtureKey === 'spec');
const aDocuments = await requestJSON('/api/documents', { cookie: a });
assert(!aDocuments.some(({ id }) => id === river.id));
const bFact = await ask(b, 'What is the river crossing permit reference?');
assert.match(bFact.result.text, /RIVER-ONYX-27/);
const riverSource = bFact.result.claims[0].sources[0];
const path = `/api/documents/${river.id}`;
assert.equal((await check(path + '/file', { cookie: a })).status, 404);
assert.equal((await check(path + '/status', { cookie: a })).status, 404);
assert.equal((await check(path + `/citations/${riverSource.chunkId}`, { cookie: a })).status, 404);
assert.equal((await check(path + `/citations/${riverSource.chunkId}`, { cookie: head })).status, 200);
const partial = await check(path + '/file', { cookie: b, headers: { range: 'bytes=0-4' } });
assert.equal(partial.status, 206);
assert.equal(await partial.text(), '%PDF-');
assert.equal((await check(`/api/chat/sessions/${bFact.session.id}/messages`, { cookie: a })).status, 404);
assert.equal((await check('/api/feedback', { cookie: a, body: { messageId: bFact.result.id, rating: 'up' } })).status, 404);
assert.equal((await check('/api/admin/feedback', { cookie: b })).status, 403);
await requestJSON('/api/feedback', { cookie: b,
  body: { messageId: bFact.result.id, rating: 'up', comment: 'Smoke test feedback' } });
assert((await requestJSON('/api/admin/feedback', { cookie: admin })).some((row) => row.comment === 'Smoke test feedback'));
const restricted = await ask(a, 'What is the river crossing permit reference?');
assert.equal(restricted.result.status, 'abstained');
assert.doesNotMatch(restricted.events, /RIVER-ONYX-27|River crossing/);
console.log('Role restrictions, direct file and citation access, Range, chat ownership, and feedback passed.');

const old = await ask(a, 'What is the median opening width at the temporary diversion?');
assert.match(old.result.text, /8 metres/);
const oldSource = old.result.claims[0].sources[0];
const metadata = Object.fromEntries(['title', 'type', 'issueDate', 'effectiveDate', 'scope',
  'amendmentTargetDocumentId', 'amendmentClauseIds'].map((key) => [key, spec[key]]));
async function replace(bytes, expected, previousVersion = spec.activeVersionId) {
  const form = new FormData();
  form.set('metadata', JSON.stringify(metadata));
  form.set('pdf', new Blob([bytes], { type: 'application/pdf' }), 'replacement.pdf');
  const response = await check(`/api/documents/${spec.id}`, { cookie: admin, method: 'PUT', body: form });
  assert.equal(response.status, 202, await response.text());
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const status = await requestJSON(`/api/documents/${spec.id}/status`, { cookie: admin });
    const correctVersion = expected === 'ready' ? status.activeVersionId !== previousVersion
      : status.activeVersionId === previousVersion;
    if (status.status === expected && correctVersion) return status;
    await setTimeout(300);
  }
  assert.fail(`Replacement did not reach ${expected}`);
}
const failed = await replace(Buffer.from('%PDF-1.7\ninvalid fixture'), 'failed');
assert(failed.failure);
assert.equal(failed.activeVersionId, spec.activeVersionId);
const afterFailure = await ask(a, 'What is the median opening width at the temporary diversion?');
assert.match(afterFailure.result.text, /8 metres/);
const ready = await replace(await fixture('spec-corrected.pdf'), 'ready');
try {
  const current = await ask(a, 'What is the corrected median opening width at the temporary diversion?');
  assert.match(current.result.text, /11 metres/);
  assert.doesNotMatch(current.result.text, /8 metres/);
  const history = await requestJSON(`/api/chat/sessions/${old.session.id}/messages`, { cookie: a });
  assert.equal(history[0].status, 'stale');
  assert.equal(history[0].claims.length, 0);
  assert.equal((await check(`/api/documents/${spec.id}/file?v=${oldSource.versionId}`, { cookie: a })).status, 409);
  assert.equal((await check(`/api/documents/${spec.id}/citations/${oldSource.chunkId}?v=${oldSource.versionId}`, { cookie: a })).status, 409);
} finally {
  await replace(await fixture('spec.pdf'), 'ready', ready.activeVersionId);
}
console.log('Failed replacement, corrected replacement, stale citations, historical redaction, and SSE passed.');
