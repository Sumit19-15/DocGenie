export type Role = 'admin' | 'engineer' | 'head';
export interface User {
  id: string; email: string; name: string; role: Role; packageIds: string[]; active: boolean;
}
export interface Package { _id: string; code: string; name: string }
export interface Health { api: string; index: string; queued: number; demo: boolean; answerMode: string }
export interface Metadata {
  title: string; type: string; issueDate: string; effectiveDate: string; scope: string[];
  amendmentTargetDocumentId: string | null; amendmentClauseIds: string[];
}
export interface DocumentInfo extends Metadata {
  id: string; activeVersionId: string | null; activeVersion: number | null; activeMetadata?: Metadata;
  status: string; pageCount: number | null; pendingVersion?: number; failure?: string;
}
export interface Source {
  chunkId: string; documentId: string; versionId: string; title: string; page: number; kind: string;
}
export interface Passage extends Source {
  text: string; boundingBoxes: number[][]; pageWidth: number; pageHeight: number;
}
export interface Claim { text: string; sources: Source[] }
export interface Turn {
  id: string; question: string; status: string; text: string; claims: Claim[];
  closest: Array<Source & { excerpt: string }>; createdAt: string; mode?: string;
}
export interface Session { id: string; title: string; updatedAt: string }

export class RequestError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
async function errorFor(response: Response) {
  const body = await response.json().catch(() => ({}));
  return new RequestError(response.status, body.message || 'The server could not complete this request.');
}
export async function api<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string') headers.set('content-type', 'application/json');
  const response = await fetch(url, { ...init, headers, credentials: 'same-origin' });
  if (!response.ok) throw await errorFor(response);
  return response.status === 204 ? undefined as T : await response.json() as T;
}
export const post = (value: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(value) });

export async function chat(sessionId: string, question: string, signal: AbortSignal, update: (claim: Claim) => void) {
  const response = await fetch('/api/chat/stream', {
    ...post({ sessionId, question }), headers: { 'content-type': 'application/json' }, signal,
  });
  if (!response.ok) throw await errorFor(response);
  if (!response.body) throw new Error('The server returned an empty stream.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let result: Turn | undefined;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let next = buffer.indexOf('\n\n');
      while (next >= 0) {
        const block = buffer.slice(0, next);
        buffer = buffer.slice(next + 2);
        const event = block.match(/^event: (.*)$/m)?.[1];
        const data = block.match(/^data: (.*)$/m)?.[1];
        if (event && data) {
          const payload = JSON.parse(data);
          if (event === 'delta') update(payload);
          if (event === 'done') result = payload;
          if (event === 'error') throw new Error(payload.message);
        }
        next = buffer.indexOf('\n\n');
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (!result) throw new Error('The connection closed before the answer was saved.');
  return result;
}
export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Try again.';
export const istDate = (stamp: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' })
    .format(new Date(stamp.length === 10 ? stamp + 'T00:00:00+05:30' : stamp));
export const titleCase = (value: string) => value[0].toUpperCase() + value.slice(1);
