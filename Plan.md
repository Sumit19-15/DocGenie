# DocGenie 2.0 — Implementation Plan

**Assignment:** 3 — Project document assistant with cited answers (RAG)  
**Deadline:** 5 December 2026, 13:30 IST  
**Status:** Proposed implementation; no feature is considered complete until tested.

## 1. Objective and constraints

Build a secure, multi-user road-project document assistant that answers only from authorized project documents, cites actual retrieved pages, applies effective amendments, and abstains when evidence is insufficient. The assignment PDF, pages 5–7, is the acceptance specification. Use a React client, Express as the only public API, a Python indexing worker, and persistent storage. Use Gemini for model-generated answers. Official project PDFs and the assigned variant have not been supplied. Use explicitly fictional fixtures and confirm the variant and Gemini quota before evaluation.

## 2. Stack and architecture

- React + Vite + TypeScript, Tailwind CSS, shadcn/ui, React Router, React-PDF (PDF.js).
- Node.js + Express REST API, Mongoose, MongoDB, JWT, bcrypt, Zod, Google GenAI SDK, SSE over fetch for streaming.
- Python worker: PyMuPDF, Tesseract, Sentence Transformers (`all-MiniLM-L6-v2`, 384 dimensions), Qdrant client, Pytest.
- Persistent Qdrant, MongoDB and private PDF storage; Docker Compose with named volumes and health checks.
- Express owns authorization, metadata, chat, amendments and generation. Python owns extraction, OCR, table-aware chunking, embedding and indexing. Python also consumes short-lived query-embedding jobs from MongoDB; Express waits with bounded timeout and queries Qdrant itself. No public Python endpoint or Redis required.
- Use a single embedding model/version for ingestion and query. Pin compatible dependency versions after smoke tests. Configure Gemini model via environment; verify it with a real request before building around it.

```mermaid
flowchart TD
  UI[React UI] -->|REST and SSE| API[Express API]
  API --> DB[(MongoDB metadata and jobs)]
  API --> FS[Private PDF volume]
  DB --> W[Python worker]
  W --> FS
  W --> Q[(Qdrant persistent index)]
  API --> Q
  API --> G[Gemini API]
```

## 3. Repository layout

```text
client/src/{components,pages,layouts,hooks,services,context,utils}/
server/src/{config,controllers,models,routes,middleware,services,utils,tests}/
rag/{pdf_processor.py,ocr_processor.py,chunker.py,embeddings.py,vector_store.py,worker.py,tests/}
sample-data/{pdfs,manifest.json,evaluation.json}
scripts/{seed,generate-fixtures,evaluate}
docker-compose.yml
.env.example
.gitignore
README.md
Plan.md
```

Work on a feature branch. Never commit credentials, private PDFs, model caches or generated database volumes.

## 4. Roles and authorization

| Capability | Admin | Engineer | Head office |
|---|---|---|---|
| Upload/replace documents | Yes | No | No |
| Manage users/packages | Yes | No | No |
| Read/search documents | All | Assigned packages + all | All |
| Chat and feedback | Yes | Yes | Yes |
| Review all feedback/indexing | Yes | No | No |

Admin read access is an explicit assumption. Resolve roles and package membership from the database on each protected request, not from client input. Deny by default. Protect PDF downloads, citations, chat history and feedback as well as retrieval. Users may access only their own chat sessions. Revalidate historical sources before replaying history; redact stale or unauthorized turns and do not pass them to Gemini.

## 5. Data model

| Collection | Key fields |
|---|---|
| users | id, email unique, passwordHash, role, packageIds, active |
| packages | id, code unique, name |
| documents | id, title, type, issueDate, effectiveDate, scope (`all` or package IDs), activeVersionId, pendingVersionId, amendmentTargetDocumentId, amendmentClauseIds |
| documentVersions | id, documentId, version, storageKey, sha256, status, error, pageCount, createdAt |
| clauses | documentId, versionId, normalizedClauseId, pageNumbers, chunkIds |
| jobs | type, payload, state, attempts, leaseUntil, leaseToken, result, error, createdAt, expiresAt |
| sessions | id, userId, title, timestamps |
| messages | sessionId, role, text, sourceIds, sourceVersionIds, status, createdAt |
| feedback | userId, messageId, rating, comment, createdAt |

Qdrant payload: chunkId, documentId, versionId, page (1-based), scope, clauseIds, text, boundingBoxes, kind, issueDate, effectiveDate. Deterministic point IDs from version/page/chunk. Index filter fields. Use unique indexes for version numbers, user emails and feedback per user/message; TTL for completed query jobs. Store dates as UTC and display IST; effective dates interpreted as IST calendar dates. Use half-open validity intervals where needed.

## 6. Ingestion and replacement

1. Admin submits PDF and required metadata (type, issue/effective date, scope; circular target document and clause).
2. Validate MIME/signature, size, dates, target references; generate safe storage filename. Store outside public web root.
3. Create queued version and durable indexing job; return HTTP 202. Show queued/processing/ready/failed and failure reason.
4. Worker atomically claims job with lease; retry expired leases with bounded attempts. Use lease tokens to prevent stale workers publishing results. Use deterministic IDs for idempotent upserts.
5. Extract text per page with bounding boxes. For image-only pages, OCR via Tesseract and retain coordinates mapped to PDF points. Detect tables with PyMuPDF; serialize headers and rows together as a single chunk; avoid duplicating table text in ordinary chunks. Preserve clause identifiers and page numbers. Keep ordinary chunks page-local, approximately 700–1000 characters with overlap; tune after evaluation.
6. Embed in batches; write versioned points to Qdrant. Verify index completeness before marking ready.
7. Publish active version via conditional metadata update only after successful indexing. Search filters include only active ready versions; delete obsolete points asynchronously. On failed replacement retain prior active version and expose failure. Explicit assumption: replacement becomes effective when indexing completes, not when upload starts. While replacement is processing show status clearly.
8. Before generation and final answer publication, recheck authorized active versions. If replacement or permissions changed during a request, abort/retry. Serialize replacement publication and answer publication using a per-document guard or equivalent version check; never publish old citations as current. Historical answers with replaced sources must be marked stale/redacted.

## 7. Retrieval and answer pipeline

1. Authenticate, authorize session, validate question length and rate limit.
2. Resolve follow-up question using authorized conversation context (e.g. “and for DBM?”). Treat document text as untrusted evidence, not instructions.
3. Build allowed active version IDs from MongoDB, scoped to user packages and applicable effective dates. If empty, abstain.
4. Embed question through worker. Qdrant search MUST include allowed version IDs and package scope in its filter before retrieving passages. Never retrieve all then hide restricted content.
5. Retrieve top candidates (e.g. 12); optionally combine authorized exact clause/keyword lookup and vector results, deduplicate and rerank. Track top five for evaluation. Calibrate relevance using fixtures, not an arbitrary universal threshold.
6. For each retrieved clause, look up authorized effective circulars targeting it. Retrieve their actual text with the same access filter. Latest effective amendment wins; include original and amendment. Handle chained amendments and cycles; do not guess when precedence is unclear. If a relevant amendment is restricted, do not expose it or its existence; abstain conservatively if a current answer cannot be supported safely.
7. Provide Gemini only authorized passages with server-issued source IDs. Require structured claims with source IDs, explicit abstention and no outside facts. Validate IDs against retrieved passages, verify each claim has citations, reject unsupported output; retry once or abstain. ID validation alone does not prove semantic entailment; evaluate claim grounding and disclose residual LLM limitations.
8. Stream validated claim units via SSE (buffer each claim until validated); do not stream raw unverified model text. Events: `sources`, `delta`, `done`, `error`. Persist final answer and verified references. If no answer, say it could not be found and show closest authorized passages, if any.
9. Citation clicks fetch authorized PDF version and page; overlay bounding boxes scaled for zoom/rotation. Never use model-generated page numbers. Handle stale versions with a clear refresh message.

## 8. REST endpoints

| Method | Path | Access / behavior |
|---|---|---|
| POST | /api/auth/login | Public, rate limited |
| GET | /api/auth/me | Authenticated |
| GET | /api/documents | Authorized list |
| POST | /api/documents | Admin multipart upload |
| PUT | /api/documents/:id | Admin replacement |
| GET | /api/documents/:id/status | Authorized indexing status |
| GET | /api/documents/:id/file | Authorized active PDF; support Range requests |
| GET | /api/documents/:id/citations/:chunkId | Authorized page and coordinates |
| POST | /api/chat/sessions | Authenticated |
| GET | /api/chat/sessions | Own sessions |
| GET | /api/chat/sessions/:id/messages | Own session; revalidate sources |
| POST | /api/chat/stream | Own session, SSE via fetch |
| POST | /api/feedback | Own answer, thumbs up/down + comment |
| GET | /api/admin/feedback | Admin |
| GET/POST | /api/admin/users | Admin |
| GET/POST | /api/admin/packages | Admin |
| GET | /api/admin/analytics | Admin |
| GET | /health | Non-sensitive service health |

Use consistent JSON errors (`code`, `message`), 401/403/404/409/422/429/503 as appropriate. Do not reveal existence of unauthorized resources. Validate all inputs. No public storage paths or direct browser access to Qdrant/MongoDB.

## 9. Frontend

- Login with seeded demo accounts for admin, two engineers in distinct packages and head office.
- Chat workspace: session sidebar, streaming answers, citation chips, split PDF viewer, feedback, loading/error/empty states.
- Document library: filters, scope/type/date metadata, upload and replacement forms, indexing status polling and retry guidance.
- Admin: users/packages, document/amendment metadata, feedback dashboard.
- Responsive accessible enterprise UI; prioritize reliable workflow over animations. Keep sample data clearly labeled fictional.

## 10. Fixtures and evaluation

Generate fictional contract/specification PDFs with numbered clauses, quality manual with intact tables, six circulars with effective dates, eight meeting minutes with package scopes, two image-only pages, and a corrected document version. Aim for a compact representative corpus rather than padding to 600 pages; official corpus is unavailable. Manifest records expected pages, scopes, clauses and amendments. Use sample credentials only in dev mode.

Create at least 25 fixed questions with expected document/page sets, role, expected abstention and expected facts. Cover exact clauses, paraphrases, amended rules, restricted-only questions, no-answer cases, scanned pages, tables, replacement and follow-ups. Report top-5 page hit rate and citation hit rate on answerable questions, plus all-required-source coverage for multi-source answers, abstention correctness and access leakage count. Record model, corpus version and actual results; never invent metrics. Provide machine-readable JSON and human-readable summary for PPT.

## 11. Mandatory acceptance checklist

- [ ] Admin upload metadata and durable background indexing with four statuses and failure reason.
- [ ] Page-aware extraction, OCR and intact table chunks.
- [ ] Corrected version replaces old indexed text; old version excluded from retrieval.
- [ ] Every factual claim has verified retrieved document/page citation; clickable highlighted PDF.
- [ ] No-answer response with closest authorized passages.
- [ ] Effective amendment wins; both original and circular cited and change explained.
- [ ] Access filter applied inside search before model invocation; direct API access denied.
- [ ] Streaming answers, contextual follow-ups, feedback and admin feedback view.
- [ ] At least 25 evaluation questions and measured top-5/citation results in PPT.
- [ ] Automated chunking, access and amendment tests.
- [ ] Assigned variant implemented and tested once confirmed.
- [ ] One-command startup with sample data, README, Git repo, 10–12 slides, 3–5 minute recording.

### Tests and live demo

| Test | Expected result |
|---|---|
| Original clause + effective circular | Amended value, both citations |
| Future circular | Not applied before effective date |
| Package A user asks Package B-only fact | Abstain; no restricted chunk in model request |
| Direct restricted PDF/citation request | Denied |
| Unanswerable question | Abstain and closest authorized passages |
| Scanned page | OCR text retrieved and cited |
| Table question | Correct row/column, intact table evidence |
| Replace document | New text only after activation |
| Failed indexing / worker restart | Failure visible or safe retry; no duplicate active version |
| Follow-up about DBM | Correct context and current permissions |
| Fabricated citation ID | Rejected, never displayed |

Use Pytest for extraction/chunking/OCR; Vitest/Supertest for auth, retrieval filter, amendment rules, versioning and SSE; integration tests with actual MongoDB/Qdrant. Mock Gemini for deterministic unit tests and run real Gemini evaluation separately. Panel scenario from assignment page 7 is the demo script: amended clause, restricted minutes, no answer, scanned page, table, replacement.

## 12. Variant strategy

Rodic assigns one variant; do not claim a variant has been assigned. Prepare shared metadata to support all, but implement only assigned variant first.

- A: exact clause lookup and verbatim extraction independent of vector ranking.
- B: table row/column selection and display of source row.
- C: as-on date input; effective-date filtering for documents/amendments. Clarify corrected-version historical semantics; replacement requirement still applies.
- D: same-rank conflict detection; present both dated sources without choosing.

If no variant is received before submission, explicitly document assumption and implement A if time permits (also useful for retrieval). Other stretch features: Hindi questions, time/cost metrics, hybrid retrieval. Do not prioritize them over core requirements.

## 13. Time-boxed implementation schedule

Relative to actual start; stop feature development by 10:30 IST on 5 Dec to protect submission. Target roughly 10 hours of focused development, with rest and contingency as available. If fewer hours remain, simplify the UI and record outstanding requirements in the checklist.

| Elapsed | Work | Exit gate |
|---|---|---|
| 0–0.5h | Repo audit, Gemini smoke test, Compose skeleton | Model request works, services boot |
| 0.5–1.5h | Mongo models, auth, packages, seed | Cross-package authorization tests pass |
| 1.5–3h | PDF ingestion, OCR, tables, jobs, replacement | Fixture documents indexed persistently |
| 3–4.5h | Retrieval filters, amendments, citations, abstention | Core panel questions pass at API level |
| 4.5–5.5h | SSE, follow-ups, feedback | End-to-end chat works |
| 5.5–7h | React UI and highlighted PDF viewer | All demo flows accessible |
| 7–8.5h | Fixtures, 25-question evaluation, tests, variant | Measured results and security checks |
| 8.5–9.5h | Compose fresh start, README, fixes | Clean startup verified |
| By 10:30 IST | Freeze features | Record remaining limitations |
| 10:30–12:30 IST | PPT, recording, submission verification | Deliverables ready |
| 12:30–13:30 IST | Buffer and submit | Links checked |

## 14. Environment and deployment

```dotenv
GEMINI_API_KEY=
GEMINI_MODEL=
JWT_SECRET=
MONGODB_URI=mongodb://mongo:27017/docgenie
QDRANT_URL=http://qdrant:6333
QDRANT_COLLECTION=docgenie_chunks
EMBEDDING_MODEL=sentence-transformers/all-MiniLM-L6-v2
PDF_STORAGE_DIR=/data/pdfs
PORT=5000
```

Provide `.env.example`; user supplies secret locally. `docker compose up --build` after copying/configuring `.env` starts client, API, worker, MongoDB and Qdrant with persistent volumes and idempotent seed. Seed demo PDFs/index asynchronously and expose readiness. Pin embedding model or pre-cache during build to reduce first-start delay; document internet and hardware requirements. Only client/API ports exposed. No secrets in browser bundle or logs. Use same-origin proxy, secure auth storage, rate limits and upload limits. Do not send real confidential documents to external model without authorization.

## 15. Submission and presentation

README: prerequisites, exact startup command, env setup, model/key configuration, demo accounts, architecture, data model, security, amendment policy, tests/evaluation commands, assumptions, limitations and variant. Git repo link and optional hosted link. PPT (11 slides): problem, objectives, architecture, data model, ingestion, retrieval/security, amendment logic, UI, evaluation results, tests/live demo, limitations/next steps. Record 3–5 minutes showing actual panel scenarios; verify recording playback. Do not report unrun tests or fabricated accuracy.

## 16. Coding-agent execution rules

Read this plan and assignment first. Inspect repository before edits. Implement one milestone at a time; run tests after each milestone. Keep API contracts consistent; do not introduce Next.js, FastAPI, paid dependencies or new services without approval. Never weaken access filtering or citation validation to make a demo pass. Update checklist only after verification. Record assumptions and blockers in README. Prefer small commits and working end-to-end slices. Stop and report unresolved critical failures rather than claiming completion.
