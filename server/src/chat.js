import { z } from 'zod';
import { ApiError, missing, serializeWrite } from './config.js';
import { answer, expandQuestion } from './answers.js';
import { db, id } from './db.js';
import { canRead, entityID, snapshot } from './documents.js';

const requestSchema = z.object({ sessionId: entityID, question: z.string().trim().min(2).max(1200) });
export const feedbackSchema = z.object({
  messageId: entityID, rating: z.enum(['up', 'down']), comment: z.string().trim().max(1000).default(''),
});

export async function ownedSession(sessionId, user) {
  const session = await db.sessions.findOne({ _id: sessionId, userId: user._id });
  if (!session) throw missing();
  return session;
}

export async function docsNow() {
  return db.documents.find({ active: { $exists: true } }, { projection: { pending: 0, retired: 0 } }).toArray();
}

export function validHistory(message, user, docs, fingerprint) {
  if (message.fingerprint !== fingerprint) return false;
  return message.sources.every((source) => {
    const doc = docs.find((item) => item._id === source.documentId);
    return doc?.active.id === source.versionId && canRead(user, doc.active.metadata.scope);
  });
}

export async function history(req, res) {
  const sessionId = entityID.parse(req.params.id);
  await ownedSession(sessionId, req.user);
  const docs = await docsNow();
  const fingerprint = snapshot(docs, req.user);
  const messages = await db.messages.find({ sessionId }).sort({ createdAt: -1 }).limit(80).toArray();
  res.json(messages.reverse().map((message) => validHistory(message, req.user, docs, fingerprint)
    ? publicMessage(message)
    : { id: message._id, status: 'stale', question: '', text: 'This turn is no longer available. Ask again for current sources.',
      claims: [], closest: [], createdAt: message.createdAt }));
}

function publicMessage(message) {
  const { _id, question, status, text, claims, closest, createdAt, mode } = message;
  return { id: _id, question, status, text, claims, closest, createdAt, mode };
}

const busySessions = new Set();

export async function stream(req, res) {
  const { sessionId, question } = requestSchema.parse(req.body);
  await ownedSession(sessionId, req.user);
  if (busySessions.has(sessionId)) throw new ApiError(409, 'CHAT_BUSY', 'Wait for the current answer in this chat.');
  busySessions.add(sessionId);
  const controller = new AbortController();
  const disconnected = () => controller.abort();
  res.on('close', disconnected);
  const send = (event, data) => {
    if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  let heartbeat;
  try {
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    heartbeat = setInterval(() => { if (!res.destroyed) res.write(': waiting\n\n'); }, 3000);
    const docs = await docsNow();
    const fingerprint = snapshot(docs, req.user);
    const latest = await db.messages.findOne({ sessionId, status: { $ne: 'greeting' } }, { sort: { createdAt: -1 } });
    const previous = latest?.status === 'answered' && validHistory(latest, req.user, docs, fingerprint)
      ? latest.resolvedQuestion : null;
    const resolvedQuestion = expandQuestion(question, previous).slice(0, 2400);
    async function readCurrentUser() {
      const current = await db.users.findOne({ _id: req.user._id, active: true });
      if (!current || snapshot(await docsNow(), current) !== fingerprint) {
        throw new ApiError(409, 'SOURCES_CHANGED', 'Sources or access changed while answering. Ask again for current sources.');
      }
      return current;
    }
    function withCurrentAccess(generate) {
      return serializeWrite(async () => {
        if (controller.signal.aborted) throw controller.signal.reason;
        await readCurrentUser();
        return generate();
      });
    }
    const result = await answer({ user: req.user, docs, question: resolvedQuestion,
      signal: controller.signal, withCurrentAccess });
    await serializeWrite(async () => {
      if (controller.signal.aborted) return;
      const currentUser = await readCurrentUser();
      const sources = [...result.claims.flatMap((claim) => claim.sources), ...result.closest];
      const message = { _id: id(), sessionId, question, resolvedQuestion, ...result, sources,
        fingerprint, createdAt: new Date() };
      await db.messages.insertOne(message);
      await db.sessions.updateOne({ _id: sessionId, userId: currentUser._id }, { $set: { updatedAt: message.createdAt } });
      send('sources', { sources, closest: result.closest, topFive: result.topFive });
      if (result.claims.length) {
        result.claims.forEach((claim) => send('delta', { ...claim }));
      } else {
        send('delta', { text: result.text, sources: [] });
      }
      send('done', publicMessage(message));
    });
  } catch (error) {
    if (!controller.signal.aborted) {
      const message = error instanceof ApiError || error.code === 'GEMINI_UNAVAILABLE'
        ? error.message : 'The answer could not be completed. Try again.';
      send('error', { code: error.code || 'ANSWER_FAILED', message });
      if (!(error instanceof ApiError) && error.code !== 'GEMINI_UNAVAILABLE') {
        console.error('Answer pipeline failed:', error.name);
      }
    }
  } finally {
    clearInterval(heartbeat);
    busySessions.delete(sessionId);
    res.off('close', disconnected);
    if (!res.destroyed) res.end();
  }
}

export async function sendFeedback(req, res) {
  const input = feedbackSchema.parse(req.body);
  const message = await db.messages.findOne({ _id: input.messageId });
  if (!message) throw missing();
  await ownedSession(message.sessionId, req.user);
  const docs = await docsNow();
  if (!validHistory(message, req.user, docs, snapshot(docs, req.user))) throw missing();
  await db.feedback.updateOne({ messageId: message._id, userId: req.user._id }, {
    $set: { ...input, updatedAt: new Date() },
    $setOnInsert: { _id: id(), userId: req.user._id, createdAt: new Date() },
  }, { upsert: true });
  res.status(201).json({ saved: true });
}
