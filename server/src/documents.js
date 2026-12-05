import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';
import { ApiError, config, missing, serializeWrite, todayIST } from './config.js';
import { db, id } from './db.js';
import { removeVersion, scroll } from './vectors.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(value);
  return !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === value;
}, 'Enter a valid calendar date.');
export const clauseID = /^\d+(?:\.\d+){1,5}$/;
export const entityID = z.string().regex(/^[0-9a-f]{24}$/);
export const packageCode = z.string().regex(/^[A-Z][A-Z0-9-]{1,24}$/);
export const metadataSchema = z.object({
  title: z.string().trim().min(3).max(120),
  type: z.enum(['contract', 'specification', 'quality', 'circular', 'minutes', 'scanned', 'other']),
  issueDate: date,
  effectiveDate: date,
  scope: z.array(z.union([z.literal('all'), packageCode])).min(1).max(30)
    .transform((scope) => [...new Set(scope)]),
  amendmentTargetDocumentId: entityID.nullable().default(null),
  amendmentClauseIds: z.array(z.string().regex(clauseID)).max(30).default([])
    .transform((clauses) => [...new Set(clauses)]),
}).superRefine((metadata, context) => {
  const issue = (message) => context.addIssue({ code: 'custom', message });
  if (metadata.scope.includes('all') && metadata.scope.length > 1) issue('Choose all packages or specific packages.');
  if (metadata.effectiveDate < metadata.issueDate) issue('Effective date must be on or after the issue date.');
  if (metadata.type === 'circular' && (!metadata.amendmentTargetDocumentId || !metadata.amendmentClauseIds.length)) {
    issue('A circular requires a target document and at least one clause number.');
  }
  if (metadata.type !== 'circular' && (metadata.amendmentTargetDocumentId || metadata.amendmentClauseIds.length)) {
    issue('Amendment metadata is available for circulars.');
  }
});

export function canRead(user, scope) {
  if (!user?.active || !scope?.length) return false;
  if (user.role === 'admin' || user.role === 'head') return true;
  return user.role === 'engineer' &&
    (scope.includes('all') || scope.some((code) => user.packageIds.includes(code)));
}

export function visibleDocument(doc, user) {
  return Boolean(doc && (user.role === 'admin' || canRead(user, doc.active?.metadata.scope)));
}

export function documentView(doc, user, visibleIds) {
  const latest = user.role === 'admin' ? doc.pending : null;
  const version = latest || doc.active;
  const redactTarget = (metadata) => metadata && (user.role === 'admin' || visibleIds.has(metadata.amendmentTargetDocumentId)
    ? metadata : { ...metadata, amendmentTargetDocumentId: null });
  return {
    id: doc._id, fixtureKey: config.demo ? doc.fixtureKey : undefined,
    ...redactTarget(version?.metadata), activeMetadata: redactTarget(doc.active?.metadata),
    activeVersionId: doc.active?.id || null, activeVersion: doc.active?.number || null,
    pageCount: doc.active?.pageCount || null,
    status: latest ? (latest.state === 'indexed' ? 'processing' : latest.state) : 'ready',
    pendingVersion: latest?.number, failure: latest?.error,
  };
}

export async function permittedDocument(documentId, user) {
  const doc = await db.documents.findOne({ _id: documentId });
  if (!visibleDocument(doc, user)) throw missing();
  return doc;
}

export function effectiveDocuments(docs, asOf = todayIST()) {
  return docs.filter((doc) => doc.active && doc.active.metadata.effectiveDate <= asOf);
}

export function snapshot(docs, user, asOf = todayIST()) {
  const versions = effectiveDocuments(docs, asOf).filter((doc) =>
    doc.active.metadata.type === 'circular' || canRead(user, doc.active.metadata.scope)
  ).map((doc) => doc.active.id).sort();
  return createHash('sha256').update(JSON.stringify([user.role, [...user.packageIds].sort(), versions])).digest('hex');
}

export function citation(point) {
  return {
    chunkId: point.chunkId, documentId: point.documentId, versionId: point.versionId,
    title: point.title, page: point.page, kind: point.kind,
  };
}

export function passageDetails(point) {
  return {
    ...citation(point), boundingBoxes: point.boundingBoxes, text: point.text,
    pageWidth: point.pageWidth, pageHeight: point.pageHeight,
  };
}

async function validateReferences(metadata, documentId) {
  const packageIds = metadata.scope.filter((scope) => scope !== 'all');
  if (await db.packages.countDocuments({ code: { $in: packageIds } }) !== packageIds.length) {
    throw new ApiError(422, 'UNKNOWN_PACKAGE', 'One or more packages do not exist.');
  }
  if (!metadata.amendmentTargetDocumentId) {
    if (documentId && await db.documents.findOne({
      $or: [
        { 'active.metadata.amendmentTargetDocumentId': documentId },
        { 'pending.metadata.amendmentTargetDocumentId': documentId },
      ],
    })) {
      const prior = await db.documents.findOne({ _id: documentId });
      if (prior?.active?.metadata.type === 'circular') {
        throw new ApiError(422, 'AMENDMENT_CHAIN', 'This circular is the target of another circular.');
      }
    }
    return;
  }
  let targetId = metadata.amendmentTargetDocumentId;
  const visited = new Set([documentId]);
  while (targetId) {
    if (visited.has(targetId)) throw new ApiError(422, 'AMENDMENT_CYCLE', 'The amendment would create a cycle.');
    visited.add(targetId);
    const target = await db.documents.findOne({ _id: targetId });
    if (!target?.active) throw new ApiError(422, 'AMENDMENT_TARGET', 'Choose an indexed target document.');
    if (target.active.metadata.effectiveDate > metadata.effectiveDate) {
      throw new ApiError(422, 'AMENDMENT_DATE', 'The circular cannot take effect before its target.');
    }
    for (const clause of metadata.amendmentClauseIds) {
      const found = await scroll({
        must: [
          { key: 'versionId', match: { value: target.active.id } },
          { key: 'clauseIds', match: { value: clause } },
        ],
      }, 1);
      if (!found.length) throw new ApiError(422, 'AMENDMENT_CLAUSE', `Clause ${clause} was not found in the target document.`);
    }
    targetId = target.active.metadata.amendmentTargetDocumentId;
  }
}

export function parseUpload(body, file) {
  if (!file || file.mimetype !== 'application/pdf' || file.buffer.subarray(0, 5).toString() !== '%PDF-') {
    throw new ApiError(422, 'PDF_REQUIRED', 'Choose a PDF file with a valid PDF signature.');
  }
  try {
    return metadataSchema.parse(JSON.parse(body.metadata || '{}'));
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiError(422, 'INVALID_METADATA', 'Upload metadata must be valid JSON.');
    throw error;
  }
}

export async function queueDocument(buffer, metadata, documentId, fixtureKey) {
  const doc = documentId ? await db.documents.findOne({ _id: documentId }) : null;
  if (documentId && !doc) throw missing();
  if (doc?.pending && doc.pending.state !== 'failed') {
    throw new ApiError(409, 'INDEX_BUSY', 'Wait for the current indexing job before replacing this PDF.');
  }
  if (!fixtureKey) await validateReferences(metadata, documentId);
  const versionId = id();
  const storageKey = `${versionId}.pdf`;
  const path = join(config.storage, storageKey);
  await mkdir(config.storage, { recursive: true });
  await writeFile(`${path}.tmp`, buffer, { flag: 'wx' });
  try {
    await rename(`${path}.tmp`, path);
  } catch (error) {
    await unlink(`${path}.tmp`).catch(() => {});
    throw error;
  }
  const pending = {
    id: versionId, number: Math.max(doc?.active?.number || 0, doc?.pending?.number || 0) + 1,
    storageKey, sha256: createHash('sha256').update(buffer).digest('hex'),
    metadata, state: 'queued', attempts: 0, createdAt: new Date(),
  };
  try {
    if (doc) {
      const prior = doc.pending;
      const result = await db.documents.updateOne({
        _id: doc._id, ...(prior ? { 'pending.id': prior.id, 'pending.state': 'failed' } : { pending: { $exists: false } }),
      }, {
        $set: { pending },
        ...(prior ? { $push: { retired: { id: prior.id, storageKey: prior.storageKey } } } : {}),
      });
      if (!result.matchedCount) throw new ApiError(409, 'INDEX_BUSY', 'A concurrent update changed this document.');
    } else {
      documentId = id();
      await db.documents.insertOne({ _id: documentId, pending, ...(fixtureKey ? { fixtureKey } : {}) });
    }
  } catch (error) {
    // Keep the file if the database outcome is ambiguous after a transport failure.
    if (error instanceof ApiError || error.code === 11000) await unlink(path).catch(() => {});
    throw error;
  }
  return documentId;
}

export async function seedDocuments() {
  const manifest = JSON.parse(await readFile(join(config.samples, 'manifest.json'), 'utf8'));
  for (const sample of manifest.documents) {
    if (await db.documents.findOne({ fixtureKey: sample.key })) continue;
    const target = sample.targetKey ? await db.documents.findOne({ fixtureKey: sample.targetKey }) : null;
    const metadata = metadataSchema.parse({ ...sample, amendmentTargetDocumentId: target?._id || null });
    await queueDocument(await readFile(join(config.samples, 'pdfs', sample.file)), metadata, undefined, sample.key);
  }
}

let maintaining = false;
export async function maintainDocuments() {
  if (maintaining) return;
  maintaining = true;
  try {
    await serializeWrite(async () => {
      for (const doc of await db.documents.find({ 'pending.state': 'indexed' }).toArray()) {
        const { leaseToken, leaseUntil, attempts, ...version } = doc.pending;
        const changes = { $set: { active: { ...version, state: 'ready' } }, $unset: { pending: '' } };
        if (doc.active) changes.$push = { retired: { id: doc.active.id, storageKey: doc.active.storageKey } };
        await db.documents.updateOne({ _id: doc._id, 'pending.id': version.id, 'pending.state': 'indexed' }, changes);
      }
    });
    for (const doc of await db.documents.find({ 'retired.0': { $exists: true } }).toArray()) {
      for (const version of doc.retired) {
        await removeVersion(version.id);
        await unlink(join(config.storage, version.storageKey)).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
        await db.documents.updateOne({ _id: doc._id }, { $pull: { retired: { id: version.id } } });
      }
    }
  } finally {
    maintaining = false;
  }
}
