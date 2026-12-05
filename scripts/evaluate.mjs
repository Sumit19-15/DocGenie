import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const base = process.env.DOCGENIE_URL || 'http://localhost:5080';
const out = resolve(process.env.DOCGENIE_EVAL_OUT || 'evaluation/results.json');
const readSample = (name) => readFile(new URL(`../sample-data/${name}`, import.meta.url));
const manifest = JSON.parse(await readSample('manifest.json'));
const questions = JSON.parse(await readSample('evaluation.json'));
const preflight = await fetch(base + '/health').then((response) => response.json());
if (!preflight.demo) throw new Error('Evaluation requires a fresh fictional demo installation.');
if (process.argv.includes('--require-gemini') && preflight.answerMode === 'extractive-demo') {
  throw new Error('Configure GEMINI_API_KEY before running the Gemini evaluation.');
}

async function call(url, { cookie, method, body } = {}) {
  const headers = cookie ? { cookie } : {};
  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(base + url, { headers, method: method || (body ? 'POST' : 'GET'), body,
    signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`${url}: ${response.status} ${await response.text()}`);
  return response;
}
const json = (...args) => call(...args).then((response) => response.json());
const cookies = {};
for (const [role, name] of Object.entries({ a: 'engineer.a', b: 'engineer.b', head: 'head', admin: 'admin' })) {
  const response = await call('/api/auth/login', { body: { email: `${name}@docgenie.local`, password: 'MeridianDemo!26' } });
  cookies[role] = response.headers.get('set-cookie').split(';')[0];
}
const admin = cookies.admin;
let documents;
for (let attempt = 0; attempt < 90; attempt += 1) {
  documents = await json('/api/documents', { cookie: admin });
  if (documents.length >= manifest.documents.length && documents.every((doc) => doc.status === 'ready')) break;
  if (documents.some((doc) => doc.status === 'failed')) {
    throw new Error('A seeded PDF failed to index: ' + documents.filter((doc) => doc.status === 'failed')
      .map((doc) => doc.title + ' ' + doc.failure).join(', '));
  }
  await wait(2000);
}
if (documents.length < manifest.documents.length || documents.some((doc) => doc.status !== 'ready')) {
  throw new Error('The demo corpus did not become ready.');
}
const docById = new Map(documents.map((document) => [document.id, document]));
const spec = documents.find((document) => document.fixtureKey === 'spec');
const meta = Object.fromEntries(['title', 'type', 'issueDate', 'effectiveDate', 'scope', 'amendmentTargetDocumentId', 'amendmentClauseIds']
  .map((key) => [key, spec[key]]));

async function replaceSpec(file) {
  const previous = await json(`/api/documents/${spec.id}/status`, { cookie: admin });
  const form = new FormData();
  form.set('metadata', JSON.stringify(meta));
  form.set('pdf', new Blob([await readSample(`pdfs/${file}`)], { type: 'application/pdf' }), file);
  await call(`/api/documents/${spec.id}`, { cookie: admin, method: 'PUT', body: form });
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const status = await json(`/api/documents/${spec.id}/status`, { cookie: admin });
    if (status.status === 'failed') throw new Error(status.failure);
    if (status.status === 'ready' && status.activeVersionId !== previous.activeVersionId) return status;
    await wait(500);
  }
  throw new Error('The replacement did not become active.');
}

async function ask(cookie, sessionId, question) {
  const response = await call('/api/chat/stream', { cookie, body: { sessionId, question } });
  const events = (await response.text()).split('\n\n').flatMap((block) => {
    const event = block.match(/^event: (.*)$/m)?.[1];
    const data = block.match(/^data: (.*)$/m)?.[1];
    return event && data ? [[event, JSON.parse(data)]] : [];
  });
  const error = events.find(([event]) => event === 'error');
  if (error) throw new Error(error[1].message);
  const done = events.find(([event]) => event === 'done')?.[1];
  const sources = events.find(([event]) => event === 'sources')?.[1];
  if (!done || !sources) throw new Error('Incomplete SSE response.');
  return { ...done, topFive: sources.topFive, streamedClaims: events.filter(([event]) => event === 'delta').length };
}

const identity = (source) => [docById.get(source.documentId)?.fixtureKey || 'unknown', source.page].join(':');
const permitted = (source, role) => {
  const document = docById.get(source.documentId);
  return Boolean(document && (role === 'head' || role === 'admin' || document.scope.includes('all') ||
    document.scope.includes(role === 'a' ? 'PKG-A' : 'PKG-B')));
};
const results = [];
let corrected = false;
try {
  for (const item of questions) {
    if (item.phase === 'corrected' && !corrected) {
      const activated = await replaceSpec('spec-corrected.pdf');
      corrected = true;
      if (activated.activeVersionId === spec.activeVersionId) throw new Error('Replacement reused the active version ID.');
    }
    const cookie = cookies[item.role];
    try {
      const session = await json('/api/chat/sessions', { cookie, body: { title: `Evaluation ${item.id}` } });
      if (item.followUp) await ask(cookie, session.id, item.followUp);
      const result = await ask(cookie, session.id, item.question);
      const citations = result.claims.flatMap((claim) => claim.sources);
      const topFive = result.topFive.map(identity);
      const cited = citations.map(identity);
      const expected = item.requiredPages.map((pair) => pair.join(':'));
      const leaks = [...result.topFive, ...result.closest, ...citations].filter((source) => !permitted(source, item.role));
      const record = { id: item.id, question: item.question, role: item.role, mode: result.mode, status: result.status,
        expected, topFive, cited, text: result.text,
        top5Hit: expected.some((source) => topFive.includes(source)),
        citationHit: expected.some((source) => cited.includes(source)),
        allSourcesCited: expected.length > 0 && expected.every((source) => cited.includes(source)),
        factsMatch: item.facts.every((fact) => result.text.toLowerCase().includes(fact.toLowerCase())),
        abstentionCorrect: (result.status === 'abstained') === item.abstain,
        leakage: leaks.map(identity), streamedClaims: result.streamedClaims };
      results.push(record);
      console.log(item.id, record.status, record.cited.join(', '), record.factsMatch && record.abstentionCorrect ? '✓' : 'CHECK');
    } catch (error) {
      results.push({ id: item.id, question: item.question, role: item.role, error: error.message });
      console.error(item.id, error.message);
    }
  }
} finally {
  if (corrected) await replaceSpec('spec.pdf');
}

const answerable = results.filter((_, index) => !questions[index].abstain);
const multi = results.filter((_, index) => questions[index].requiredPages.length > 1);
const count = (rows, property) => rows.filter((row) => row[property]).length;
const metrics = {
  answerable: answerable.length, questions: results.length,
  top5PageHits: count(answerable, 'top5Hit'), citationHits: count(answerable, 'citationHit'),
  allRequiredPageHits: count(answerable, 'allSourcesCited'),
  multiSourceCoverage: { hits: count(multi, 'allSourcesCited'), total: multi.length },
  expectedFactsPresent: count(answerable, 'factsMatch'),
  abstentionCorrect: count(results, 'abstentionCorrect'),
  requiredAbstentions: { hits: count(results.filter((_, index) => questions[index].abstain), 'abstentionCorrect'),
    total: questions.filter((item) => item.abstain).length },
  accessLeakageCount: results.reduce((sum, row) => sum + (row.leakage?.length || 0), 0),
  errors: results.filter((row) => row.error).length,
};
const report = { generatedAt: new Date().toISOString(), corpus: manifest.corpus, mode: preflight.answerMode,
  embedding: preflight.embeddingModel, embeddingRevision: preflight.embeddingRevision, metrics, results };
await mkdir(dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(report, null, 2) + '\n');
const summary = `# Fictional corpus evaluation

- Corpus \`${report.corpus}\`
- Answer mode \`${report.mode}\`
- Embeddings \`${report.embedding}\` at revision \`${report.embeddingRevision}\`
- The right page appeared in the top five for ${metrics.top5PageHits} of ${metrics.answerable} answerable questions.
- Answers cited a required page for ${metrics.citationHits} of ${metrics.answerable} answerable questions.
- Answers cited every required page for ${metrics.allRequiredPageHits} of ${metrics.answerable} answerable questions, including ${metrics.multiSourceCoverage.hits} of ${metrics.multiSourceCoverage.total} multi-source cases.
- Answers included the expected facts for ${metrics.expectedFactsPresent} of ${metrics.answerable} answerable questions.
- The app made the correct answer or abstention decision on ${metrics.abstentionCorrect} of ${metrics.questions} questions. It abstained in ${metrics.requiredAbstentions.hits} of ${metrics.requiredAbstentions.total} cases that required abstention.
- The evaluation API exposed ${metrics.accessLeakageCount} unauthorized retrieved or cited references and encountered ${metrics.errors} request failures.

Top-five scoring uses the initial authorized candidate list. Citation scoring uses final answer sources after amendment expansion. Expected fact scoring checks fixed substrings. These measurements describe this corpus and answer mode.
`;
await writeFile(out.replace(/\.json$/, '.md'), summary);
console.log(JSON.stringify(metrics, null, 2));
if (metrics.errors || metrics.accessLeakageCount) process.exitCode = 1;
