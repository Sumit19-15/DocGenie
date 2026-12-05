import { describe, expect, it } from 'vitest';
import request from 'supertest';

import { effectiveDocuments, canRead, snapshot } from './documents.js';
import { answer, expandQuestion, resolveAmendment, validateSelection } from './answers.js';
import { searchFilter } from './vectors.js';
import { app } from './index.js';

const a = { active: true, role: 'engineer', packageIds: ['A'] };
const head = { active: true, role: 'head', packageIds: [] };
function doc(key, date = '2025-01-01', target = null, scope = ['all']) {
  return { _id: key, active: { id: key + '-ver', metadata: { scope, effectiveDate: date,
    type: target ? 'circular' : 'specification', amendmentTargetDocumentId: target,
    amendmentClauseIds: target ? ['4.12.3'] : [],
  } } };
}

describe('Access and response validation', () => {
  it.each(['hi', 'Hello Gemini', 'Hey, DocGenie!'])('handles a standalone greeting (%s) before accessing documents', async (question) => {
    const result = await answer({ user: a, question });
    expect(result).toMatchObject({ status: 'greeting', text: expect.stringContaining('Hello!'), topFive: [], claims: [], closest: [] });
  });
  it('routes a substantive question with a greeting through the document-answer path', async () => {
    const result = await answer({ user: a, docs: [], question: 'Hello Gemini, what is the DBM threshold?' });
    expect(result.status).toBe('abstained');
  });
  it('denies unauthenticated PDF, chat and administrative requests', async () => {
    for (const path of ['/api/documents/example/file', '/api/chat/sessions/example/messages', '/api/admin/users']) {
      await request(app).get(path).expect(401);
    }
  });
  it('denies cross-origin writes before reading any data', async () => {
    await request(app).post('/api/auth/login').set('Origin', 'https://elsewhere.example')
      .send({}).expect(403);
  });
  it('filters by version IDs and scope inside Qdrant search', () => {
    expect(canRead(a, ['B'])).toBe(false);
    expect(canRead(a, ['all'])).toBe(true);
    expect(canRead(a, ['A', 'B'])).toBe(true);
    expect(canRead({ ...a, active: false }, ['all'])).toBe(false);
    expect(canRead(head, ['B'])).toBe(true);
    expect(searchFilter(['allowed-id'], a)).toEqual({ must: [
      { key: 'versionId', match: { any: ['allowed-id'] } },
      { key: 'scope', match: { any: ['all', 'A'] } },
    ] });
    expect(() => searchFilter([], a)).toThrow();
  });
  it('invalidates historical source snapshots after a change in access or active version', () => {
    const docs = [doc('spec')];
    expect(snapshot(docs, a)).not.toBe(snapshot(docs, { ...a, packageIds: ['B'] }));
    expect(snapshot(docs, a)).not.toBe(snapshot([doc('corrected')], a));
  });
  it('rejects invented citation IDs and incomplete evidence quotes', () => {
    const options = [{ id: 'S1', current: { text: 'Vehicles are not allowed.', kind: 'text' } }];
    expect(() => validateSelection({ abstain: false, selections: [{ id: 'S9', quote: 'Vehicles are not allowed.' }] }, options)).toThrow();
    expect(() => validateSelection({ abstain: false, selections: [{ id: 'S1', quote: 'allowed.' }] }, options)).toThrow();
    expect(validateSelection({ abstain: false, selections: [{ id: 'S1', quote: 'Vehicles are not allowed.' }] }, options)).toHaveLength(1);
  });
  it('resolves a contextual layer follow-up', () => {
    expect(expandQuestion('and for DBM?', 'What is the test frequency for WMM?'))
      .toBe('What is the test frequency for DBM?');
  });
});

describe('Amendment rules', () => {
  const root = doc('spec');
  const first = doc('first', '2025-04-01', 'spec');
  const later = doc('later', '2025-08-01', 'first');
  it('uses the latest effective circular in a chain', () => {
    const future = doc('future', '2099-08-01', 'spec');
    const applicable = effectiveDocuments([root, first, later, future], '2025-08-15');
    expect(resolveAmendment(root, '4.12.3', applicable, a).winner._id).toBe('later');
    expect(resolveAmendment(root, '5.1', applicable, a).winner).toBeUndefined();
  });
  it('blocks restricted and same-day competing circulars', () => {
    const restricted = doc('restricted', '2025-09-01', 'spec', ['B']);
    expect(resolveAmendment(root, '4.12.3', [root, first, restricted], a)).toEqual({ blocked: true });
    expect(resolveAmendment(root, '4.12.3', [root, first, restricted], head).winner._id).toBe('restricted');
    const tie = doc('tie', '2025-04-01', 'spec');
    expect(resolveAmendment(root, '4.12.3', [root, first, tie], a)).toEqual({ blocked: true });
    const sameDateChain = doc('same-date', '2025-04-01', 'first');
    expect(resolveAmendment(root, '4.12.3', [root, first, sameDateChain], a).winner._id).toBe('same-date');
  });
  it('rejects cyclic amendment metadata', () => {
    const malformedRoot = doc('spec', '2025-04-01', 'first');
    expect(resolveAmendment(malformedRoot, '4.12.3', [malformedRoot, first], a)).toEqual({ blocked: true });
  });
});
