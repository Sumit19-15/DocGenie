import mongoose from 'mongoose';
import { config } from './config.js';

export const db = {};
export const id = () => new mongoose.Types.ObjectId().toHexString();

export async function connect() {
  await mongoose.connect(config.mongo, { serverSelectionTimeoutMS: 8000 });
  for (const name of ['users', 'packages', 'documents', 'jobs', 'sessions', 'messages', 'feedback']) {
    db[name] = mongoose.connection.collection(name);
  }
  await Promise.all([
    db.users.createIndex({ email: 1 }, { unique: true }),
    db.packages.createIndex({ code: 1 }, { unique: true }),
    db.documents.createIndex({ fixtureKey: 1 }, { unique: true, sparse: true }),
    db.documents.createIndex({ 'pending.state': 1, 'pending.createdAt': 1 }),
    db.documents.createIndex({ 'active.metadata.effectiveDate': 1 }),
    db.jobs.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.jobs.createIndex({ state: 1, createdAt: 1 }),
    db.sessions.createIndex({ userId: 1, updatedAt: -1 }),
    db.messages.createIndex({ sessionId: 1, createdAt: 1 }),
    db.feedback.createIndex({ userId: 1, messageId: 1 }, { unique: true }),
  ]);
}
