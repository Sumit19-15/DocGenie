import { setTimeout as delay } from "node:timers/promises";
import { ApiError, config } from "./config.js";
import { db, id } from "./db.js";

const collectionURL = `${config.qdrant}/collections/${encodeURIComponent(config.collection)}`;
const unavailable = () =>
  new ApiError(
    503,
    "INDEX_UNAVAILABLE",
    "The document index is warming up or temporarily unavailable. Try again shortly.",
  );

export async function qdrant(path, body) {
  let response;
  try {
    response = await fetch(collectionURL + path, {
      method: body ? "POST" : "GET",
      signal: AbortSignal.timeout(9000),
      ...(body
        ? {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!response.ok) throw unavailable();
    return (await response.json()).result;
  } catch {
    throw unavailable();
  }
}

export function searchFilter(versionIds, user, extra = []) {
  if (!versionIds.length)
    throw new Error("A search requires authorized version IDs.");
  const must = [{ key: "versionId", match: { any: versionIds } }];
  if (user.role === "engineer")
    must.push({ key: "scope", match: { any: ["all", ...user.packageIds] } });
  return { must: [...must, ...extra] };
}

export async function scroll(filter, limit = 30, all = false) {
  const points = [];
  let offset;
  do {
    const result = await qdrant("/points/scroll", {
      filter,
      limit,
      offset,
      with_payload: true,
      with_vector: false,
    });
    points.push(...result.points.map(({ payload }) => payload));
    offset = result.next_page_offset;
  } while (all && offset != null && points.length < 500);
  return points;
}

export async function query(vector, filter) {
  const result = await qdrant("/points/query", {
    query: vector,
    filter,
    with_payload: true,
    with_vector: false,
    limit: 16,
  });
  return result.points.map(({ payload, score }) => ({ ...payload, score }));
}

export function removeVersion(versionId) {
  return qdrant("/points/delete?wait=true", {
    filter: { must: [{ key: "versionId", match: { value: versionId } }] },
  });
}

export async function embed(text, signal) {
  const _id = id();
  const createdAt = new Date();
  await db.jobs.insertOne({
    _id,
    text,
    type: "query",
    createdAt,
    expiresAt: new Date(+createdAt + 120_000),
    state: "queued",
    attempts: 0,
  });
  try {
    const deadline = Date.now() + 18_000;
    while (Date.now() < deadline) {
      await delay(140, undefined, { signal });
      const job = await db.jobs.findOne({ _id });
      if (job?.state === "done") return job.result;
      if (job?.state === "failed") break;
    }
    throw unavailable();
  } finally {
    await db.jobs.deleteOne({ _id }).catch(() => {});
  }
}
