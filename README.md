# DocGenie 2.0

DocGenie 2.0 helps road-project teams find and verify answers in contracts, specifications, circulars, and meeting minutes. It searches documents the signed-in user can access, applies effective circulars, and opens cited passages in a PDF viewer with the evidence highlighted.

## Run on Windows

1. Install and start [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) with its WSL 2 backend. Use Linux containers.
2. Extract the entire ZIP to a normal folder, such as `E:\Projects\DocGenie-2.0`.
3. Double-click `Start-DocGenie.cmd` inside the extracted project folder. The script creates a local `.env` with a random session secret and starts the stack. The browser opens to [http://localhost:5080](http://localhost:5080).
4. Select **Engineer A**, click **Sign in**, and wait for the indexing banner to clear. Click **Apply a circular**, then send the suggested question.

The first start needs internet for container images, dependencies, and the embedding model. Allow several minutes, at least 4 GB of Docker memory, and roughly 8 GB of available disk space. Docker supplies Node, Python, MongoDB, Qdrant, and Tesseract. A separate Python or Node installation is optional and is only useful for local development or host-side evaluation.

Use `docker compose stop` in the project folder to stop services while keeping data. Run the launcher again to restart. If port 5080 is busy, edit `DOCGENIE_PORT` in `.env` and rerun the launcher. See startup and indexing logs with `docker compose logs --tail 100 api worker`.

### Demo accounts

| Account | Email | Access |
|---|---|---|
| Administrator | `admin@docgenie.local` | All documents, uploads, users, packages, feedback |
| Engineer A | `engineer.a@docgenie.local` | All-package documents and PKG-A |
| Engineer B | `engineer.b@docgenie.local` | All-package documents and PKG-B |
| Head office | `head@docgenie.local` | All documents and chat |

Demo password for every account is `MeridianDemo!26`. Demo mode uses fictional PDFs and preset credentials. Keep it on localhost. For a clean private-data installation, choose a new Compose project name, set `DOCGENIE_DEMO=false`, and set `ADMIN_EMAIL`, `ADMIN_PASSWORD` (at least 12 characters), `JWT_SECRET`, and `GEMINI_API_KEY` in its `.env` before the first startup. Existing demo volumes retain their demo records.

### Enable Gemini

The ZIP runs with a local extractive answer mode when `GEMINI_API_KEY` is empty. For Gemini, obtain a key from [Google AI Studio](https://aistudio.google.com/apikey), edit `.env` locally, and rerun the launcher. The default is `gemini-3.5-flash-lite`, configurable via `GEMINI_MODEL`. Use a model available to your key. Run the key check in PowerShell to verify structured output, model access, and quota.

```powershell
docker compose exec api node src/check-gemini.js
```

Gemini receives the question and passages that pass authorization and applicability checks. Use approved data for external model calls. The server validates source IDs and requires complete verbatim evidence before displaying an answer. The model still selects which passages answer the question, so relevance and completeness can vary.

## Panel walkthrough

| Scenario | How to demonstrate it |
|---|---|
| Current amendment | As Engineer A ask “What is the current minimum DBM density acceptance threshold?” Expect 98%, comparison with 96%, and Specification p. 1 plus Circular 02 p. 1. The future circular does not apply. |
| Restricted minutes | As Engineer A ask “What is the river crossing permit reference?” Expect abstention. Engineer B can answer this question. |
| Missing fact | Ask “What is the mobile crane operator’s passport number?” Expect abstention with closest authorized passages. |
| Image-only PDF | Ask “What is the flood gauge inspection interval during monsoon alert?” Expect 16 hours and Scanned Field Register p. 1. |
| Intact table | Ask “What is the field density test frequency for WMM?” Then ask “and for DBM?” Expect 500 and 350 square metres respectively, both citing Quality Manual p. 1. |
| Exact clause | Ask “What does clause 13.3 say?” Expect the verbatim provision from Contract Conditions p. 1. |
| Replacement | Sign in as Administrator. Under **Documents**, find **Technical Specification**, click **Replace**, and upload `sample-data/pdfs/spec-corrected.pdf` with the existing metadata. Wait for **Ready**. Ask “What is the corrected median opening width at the temporary diversion?” Expect 11 metres and Specification p. 7. The previous value was 8 metres. |

## Architecture and data

- React, Vite, TypeScript, Tailwind, shadcn/ui button patterns, and React-PDF power the browser UI. Express serves both the UI and the same-origin REST and SSE endpoints.
- MongoDB stores users, packages, document records, query jobs, sessions, verified turns, and feedback. Each document contains its active and pending versions. The pending record is also the durable indexing job, which makes upload metadata and the queued job atomic. Dates are ISO calendar dates interpreted in IST. Activity timestamps are stored as instants.
- The Python worker extracts PDF text with PyMuPDF, runs Tesseract on image-only pages, preserves detected tables, and embeds chunks with Sentence Transformers `all-MiniLM-L6-v2` at revision `1110a243fdf4706b3f48f1d95db1a4f5529b4d41`. Qdrant stores versioned 384-dimensional vectors with pages and bounding boxes. Temporary query-job results expire.
- Express filters Qdrant queries by applicable active version IDs and engineer package scope. It checks current permissions for PDF downloads, citations, chats, and feedback. The API publishes a replacement only after the worker confirms the index count. During indexing or failure, the previous active version remains available.
- Amendments follow matching clause links and IST effective dates. The latest eligible circular supplies the current wording. The answer shows the original clause and the applicable circular. The app abstains when a relevant amendment is outside the user’s scope or precedence is unclear.
- One Express instance serializes version publication, account changes, and final answer publication. Conversation history is invalidated conservatively when its document/access snapshot changes. Multiple API replicas would require a distributed publication guard.
- JWTs use HTTP-only same-site cookies. In the supplied local Compose configuration MongoDB, Qdrant, and the private PDF volume are internal. Only the Express application port is published on the loopback interface.
- The worker uses leases and deterministic vector IDs. Unchanged uploads and query embeddings use the same pinned model. Changing embedding weights requires a new collection and a full reindex.

## Checks and evaluation

Included results under `evaluation/` use a fresh fictional demo, real MongoDB and Qdrant, and the pinned embedding model. The 30 fixed questions are in `sample-data/evaluation.json`. The local extractive mode was calibrated on these representative fixtures. A separate corpus is needed to estimate generalization. The supplied result file records the actual run and answer mode.

With Node.js 22 or newer installed, run the evaluation commands in PowerShell.

```powershell
node scripts/smoke.mjs
node scripts/evaluate.mjs
node scripts/evaluate.mjs --require-gemini
```

Run evaluation in a disposable demo project. The scripts create chats and temporarily replace the seeded specification, then restore its original PDF. Use the Gemini flag only after the key check succeeds. Set `DOCGENIE_URL` if you changed the local port and set `DOCGENIE_EVAL_OUT` to keep a separate result file.

Run the unit tests and frontend build from the project directory.

```powershell
npm --prefix server ci
npm --prefix server test
npm --prefix client ci
npm --prefix client run build
docker compose exec worker python -m pytest -q
```

Worker fixture tests also need the sample directory inside the worker container. The supplied worker image includes it at `/sample-data`.

## Delivery and assumptions

- **Variant A fallback.** Exact clause lookup bypasses vector ranking and quotes indexed wording. Effective amendments still apply. If two documents share the clause number, include the document title in the question. No assigned variant was available during development.
- **Fictional corpus.** 18 indexed sample PDFs and one optional corrected PDF cover contracts, specifications, a quality manual, six circulars, eight meeting minutes, and two scanned pages. Official Rodic project PDFs were unavailable.
- **Review scope.** The client build, unit tests, and local integration were run in Linux. Windows Docker Desktop and live Gemini quota require a check on the target machine.
- **Source archive.** To open the implementation branch from the portable Git bundle, run `git clone -b assignment-3 submission/DocGenie.bundle DocGenie-source`.
- **Presentation.** See `submission/DocGenie-Assignment-3.pptx` and `submission/DocGenie-Demo.mp4`.
