import { resolve } from 'node:path';

export const config = {
  mongo: process.env.MONGODB_URI || 'mongodb://mongo:27017/docgenie',
  qdrant: process.env.QDRANT_URL || 'http://qdrant:6333',
  collection: process.env.QDRANT_COLLECTION || 'docgenie_chunks',
  storage: resolve(process.env.PDF_STORAGE_DIR || '/data/pdfs'),
  samples: resolve(process.env.SAMPLE_DATA_DIR || '../sample-data'),
  client: resolve(process.env.CLIENT_DIST_DIR || '../client/dist'),
  port: Number(process.env.PORT || 5000),
  demo: process.env.DOCGENIE_DEMO === 'true',
  jwt: process.env.JWT_SECRET,
  secureCookie: process.env.SECURE_COOKIE === 'true',
  geminiKey: process.env.GEMINI_API_KEY?.trim(),
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
  embedding: process.env.EMBEDDING_MODEL || 'sentence-transformers/all-MiniLM-L6-v2',
  revision: process.env.EMBEDDING_REVISION || '1110a243fdf4706b3f48f1d95db1a4f5529b4d41',
};

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

export const missing = () => new ApiError(404, 'NOT_FOUND', 'The requested item is unavailable.');
export const todayIST = (date = new Date()) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', dateStyle: 'short',
}).format(date);

let writes = Promise.resolve();
export function serializeWrite(work) {
  const result = writes.then(work);
  writes = result.catch(() => {});
  return result;
}
