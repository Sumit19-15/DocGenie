import { join } from 'node:path';
import { access } from 'node:fs/promises';

import bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { z, ZodError } from 'zod';

import { admin, authenticate, login, logout, seedUsers, userSchema, userUpdate, userView, validatePackages } from './auth.js';
import { history, sendFeedback, stream } from './chat.js';
import { ApiError, config, missing, serializeWrite } from './config.js';
import { connect, db, id } from './db.js';
import {
  documentView, entityID, maintainDocuments, packageCode, parseUpload,
  passageDetails, permittedDocument, queueDocument, seedDocuments, visibleDocument,
} from './documents.js';
import { qdrant, scroll, searchFilter } from './vectors.js';

const app = express();
app.disable('x-powered-by');
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: { directives: {
    'upgrade-insecure-requests': config.secureCookie ? [] : null,
    'img-src': ["'self'", 'data:', 'blob:'],
    'worker-src': ["'self'", 'blob:'],
    'font-src': ["'self'", 'data:'],
  } },
}));
app.use(cookieParser());
app.use(express.json({ limit: '32kb' }));
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('Origin');
    const host = req.get('Host');
    if (req.get('Sec-Fetch-Site') === 'cross-site' || (origin && !['http://' + host, 'https://' + host].includes(origin))) {
      throw new ApiError(403, 'ORIGIN_DENIED', 'Open the app directly in this browser to continue.');
    }
  }
  next();
});
const limiter = (limit, keyGenerator) => rateLimit({
  windowMs: 60_000, limit, standardHeaders: 'draft-8', legacyHeaders: false,
  ...(keyGenerator ? { keyGenerator } : {}),
  handler: (_req, res) => res.status(429).json({ code: 'RATE_LIMIT', message: 'Too many requests. Try again in a minute.' }),
});

app.get('/health', async (_req, res) => {
  let index = false;
  try { index = Boolean(await qdrant('')); } catch { /* still warming up */ }
  const queued = await db.documents.countDocuments({ 'pending.state': { $in: ['queued', 'processing', 'indexed'] } });
  res.json({ api: 'ready', index: index ? 'ready' : 'warming', queued, demo: config.demo,
    answerMode: config.geminiKey ? config.geminiModel : 'extractive-demo',
    embeddingModel: config.embedding, embeddingRevision: config.revision });
});

app.post('/api/auth/login', limiter(25), login);
app.post('/api/auth/logout', logout);
app.use('/api', authenticate);
app.get('/api/auth/me', (req, res) => res.json(userView(req.user)));
app.get('/api/packages', async (req, res) => {
  const filter = req.user.role === 'engineer' ? { code: { $in: req.user.packageIds } } : {};
  res.json(await db.packages.find(filter).sort({ code: 1 }).toArray());
});

const upload = multer({ storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024, files: 1, fields: 1, fieldSize: 16_384, parts: 3 } });
app.get('/api/documents', async (req, res) => {
  const docs = await db.documents.find({}).toArray();
  const visible = docs.filter((doc) => visibleDocument(doc, req.user));
  const ids = new Set(visible.map(({ _id }) => _id));
  res.json(visible.map((doc) => documentView(doc, req.user, ids)));
});
async function writeDocument(req, res) {
  const documentId = req.params.id ? entityID.parse(req.params.id) : undefined;
  const metadata = parseUpload(req.body, req.file);
  const result = await serializeWrite(() => queueDocument(req.file.buffer, metadata, documentId));
  res.status(202).json({ id: result, status: 'queued' });
}
app.post('/api/documents', admin, limiter(30, (req) => req.user._id), upload.single('pdf'), writeDocument);
app.put('/api/documents/:id', admin, limiter(30, (req) => req.user._id), upload.single('pdf'), writeDocument);
app.get('/api/documents/:id/status', async (req, res) => {
  const doc = await permittedDocument(entityID.parse(req.params.id), req.user);
  const targetId = doc.active?.metadata.amendmentTargetDocumentId;
  const target = targetId ? await db.documents.findOne({ _id: targetId }) : null;
  const ids = new Set(visibleDocument(target, req.user) && target ? [targetId] : []);
  res.json(documentView(doc, req.user, ids));
});
app.get('/api/documents/:id/file', async (req, res, next) => {
  const doc = await permittedDocument(entityID.parse(req.params.id), req.user);
  if (!doc.active) throw missing();
  if (req.query.v && req.query.v !== doc.active.id) {
    throw new ApiError(409, 'STALE_SOURCE', 'The PDF has changed. Refresh the chat and ask again.');
  }
  res.type('pdf').sendFile(doc.active.storageKey, { root: config.storage, cacheControl: false }, (error) => {
    if (error) next(error.status === 404 ? missing() : error);
  });
});
app.get('/api/documents/:id/citations/:chunkId', async (req, res) => {
  const doc = await permittedDocument(entityID.parse(req.params.id), req.user);
  const chunkId = z.string().uuid().parse(req.params.chunkId);
  if (!doc.active) throw missing();
  if (req.query.v && req.query.v !== doc.active.id) {
    throw new ApiError(409, 'STALE_SOURCE', 'The PDF has changed. Refresh the chat and ask again.');
  }
  const [point] = await scroll(searchFilter([doc.active.id], req.user, [
    { key: 'documentId', match: { value: doc._id } },
    { key: 'chunkId', match: { value: chunkId } },
  ]), 1);
  if (!point) throw missing();
  const current = await db.documents.findOne({ _id: doc._id }, { projection: { 'active.id': 1 } });
  if (current?.active.id !== doc.active.id) throw missing();
  res.json(passageDetails(point));
});

app.post('/api/chat/sessions', async (req, res) => {
  const { title } = z.object({ title: z.string().trim().min(1).max(100).default('New conversation') }).parse(req.body || {});
  const createdAt = new Date();
  const session = { _id: id(), userId: req.user._id, title, createdAt, updatedAt: createdAt };
  await db.sessions.insertOne(session);
  res.status(201).json({ id: session._id, title, updatedAt: createdAt });
});
app.get('/api/chat/sessions', async (req, res) => {
  const rows = await db.sessions.find({ userId: req.user._id }).sort({ updatedAt: -1 }).limit(100).toArray();
  res.json(rows.map(({ _id, title, updatedAt }) => ({ id: _id, title, updatedAt })));
});
app.get('/api/chat/sessions/:id/messages', history);
app.post('/api/chat/stream', limiter(42, (req) => req.user._id), stream);
app.post('/api/feedback', sendFeedback);

app.use('/api/admin', admin);
app.get('/api/admin/feedback', async (_req, res) => {
  const feedback = await db.feedback.find({}).sort({ updatedAt: -1 }).limit(100).toArray();
  const matches = await db.users.find({ _id: { $in: feedback.map((item) => item.userId) } }).toArray();
  const messages = await db.messages.find({ _id: { $in: feedback.map((item) => item.messageId) } }).toArray();
  res.json(feedback.map((entry) => ({
    ...entry, email: matches.find((item) => item._id === entry.userId)?.email,
    question: messages.find((item) => item._id === entry.messageId)?.question,
  })));
});
app.get('/api/admin/users', async (_req, res) => {
  res.json((await db.users.find({}).sort({ email: 1 }).toArray()).map(userView));
});
app.post('/api/admin/users', async (req, res) => {
  const { password, ...input } = userSchema.parse(req.body);
  await validatePackages(input.packageIds);
  const user = { _id: id(), ...input, passwordHash: await bcrypt.hash(password, 10) };
  await serializeWrite(() => db.users.insertOne(user));
  res.status(201).json(userView(user));
});
app.patch('/api/admin/users/:id', async (req, res) => {
  const userId = entityID.parse(req.params.id);
  const { password, ...changes } = userUpdate.parse(req.body);
  if (changes.packageIds) await validatePackages(changes.packageIds);
  if (password) changes.passwordHash = await bcrypt.hash(password, 10);
  if (userId === req.user._id && (changes.active === false || (changes.role && changes.role !== 'admin'))) {
    throw new ApiError(422, 'SELF_ACCESS', 'Your signed-in administrator account must remain active.');
  }
  const user = await serializeWrite(() => db.users.findOneAndUpdate({ _id: userId },
    { $set: changes }, { returnDocument: 'after' }));
  if (!user) throw missing();
  res.json(userView(user));
});
app.get('/api/admin/packages', async (_req, res) => res.json(await db.packages.find({}).sort({ code: 1 }).toArray()));
app.post('/api/admin/packages', async (req, res) => {
  const fields = z.object({ code: packageCode, name: z.string().trim().min(2).max(100) }).parse(req.body);
  const entry = { _id: id(), ...fields };
  await db.packages.insertOne(entry);
  res.status(201).json(entry);
});
app.get('/api/admin/analytics', async (_req, res) => {
  const [users, documents, sessions, responses, feedback] = await Promise.all(
    ['users', 'documents', 'sessions', 'messages', 'feedback'].map((name) => db[name].countDocuments({})),
  );
  const indexing = await db.documents.aggregate([
    { $group: { _id: { $ifNull: ['$pending.state', 'ready'] }, count: { $sum: 1 } } },
  ]).toArray();
  res.json({ users, documents, sessions, responses, feedback, indexing });
});

app.use('/api', (_req, _res) => { throw missing(); });
app.use(express.static(config.client, { index: false, immutable: true, maxAge: '1d' }));
app.get(/.*/, async (_req, res, next) => {
  const index = join(config.client, 'index.html');
  try { await access(index); } catch { throw missing(); }
  res.set('Cache-Control', 'no-cache').sendFile(index, next);
});
app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof ZodError) {
    return res.status(422).json({ code: 'INVALID_INPUT',
      message: error.issues.map((issue) => `${issue.path.join('.') || 'Input'}: ${issue.message}`).join(' ') });
  }
  if (error instanceof multer.MulterError) {
    return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 422)
      .json({ code: error.code, message: error.code === 'LIMIT_FILE_SIZE' ? 'PDFs must be 30 MB or smaller.' : 'Invalid PDF upload.' });
  }
  if (error.code === 11000) return res.status(409).json({ code: 'DUPLICATE', message: 'An item with that identifier already exists.' });
  const status = error.status || 500;
  if (status === 500) console.error('Request failed:', error.name, error.code || '');
  return res.status(status).json({
    code: error instanceof ApiError ? error.code : 'REQUEST_FAILED',
    message: error instanceof ApiError ? error.message : status < 500 ? 'The request could not be processed.' : 'The server could not complete this request.',
  });
});

export async function start() {
  if (!config.jwt || Buffer.byteLength(config.jwt) < 32) throw new Error('JWT_SECRET must contain at least 32 characters.');
  if (!config.demo && !config.geminiKey) throw new Error('Set GEMINI_API_KEY or enable DOCGENIE_DEMO for the fictional demo.');
  await connect();
  await seedUsers();
  if (config.demo) await seedDocuments();
  const maintenance = () => maintainDocuments().catch((error) => console.error('Index maintenance will retry:', error.code || error.name));
  setInterval(maintenance, 1000).unref();
  await maintenance();
  app.listen(config.port, '0.0.0.0', () => console.log(`DocGenie listening on ${config.port}`));
}

export { app };
if (process.env.NODE_ENV !== 'test') start().catch((error) => {
  console.error('Startup failed:', error instanceof ZodError ? 'Check required administrator settings.' : error.message);
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 100).unref();
});
