import os
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from pymongo import MongoClient, ReturnDocument

from embeddings import Embeddings
from pdf_processor import PDFProcessor
from vector_store import VectorStore

MAX_ATTEMPTS = 3
LEASE = timedelta(seconds=120)


def now():
    return datetime.now(timezone.utc)


def queue_filter(prefix):
    return {
        "$or": [{prefix + "state": "queued"}, {
            prefix + "state": "processing", prefix + "leaseUntil": {"$lte": now()}
        }],
        prefix + "attempts": {"$lt": MAX_ATTEMPTS},
    }


def claim(collection, prefix):
    return collection.find_one_and_update(
        queue_filter(prefix),
        {"$set": {prefix + "state": "processing", prefix + "leaseToken": uuid.uuid4().hex,
                  prefix + "leaseUntil": now() + LEASE}, "$inc": {prefix + "attempts": 1}},
        sort=[(prefix + "createdAt", 1)], return_document=ReturnDocument.AFTER,
    )


def fail_exhausted(collection, prefix):
    collection.update_many(
        {prefix + "state": "processing", prefix + "leaseUntil": {"$lte": now()},
         prefix + "attempts": {"$gte": MAX_ATTEMPTS}},
        {"$set": {prefix + "state": "failed", prefix + "error": "Worker lease expired repeatedly."}},
    )


def process_document(doc, collection, vectors, model, storage):
    pending = doc["pending"]
    predicate = {"_id": doc["_id"], "pending.leaseToken": pending["leaseToken"],
                 "pending.state": "processing", "pending.leaseUntil": {"$gt": now()}}

    def renew():
        while not stopped.wait(30):
            renewal = {**predicate, "pending.leaseUntil": {"$gt": now()}}
            if not collection.update_one(renewal, {"$set": {"pending.leaseUntil": now() + LEASE}}).matched_count:
                break

    stopped = threading.Event()
    heartbeat = threading.Thread(target=renew, daemon=True)
    heartbeat.start()
    try:
        metadata = pending["metadata"]
        pages, rows = PDFProcessor().process_pdf(storage / pending["storageKey"])
        if not rows:
            raise ValueError("No readable text was found. Check scan quality and OCR language.")
        if metadata["type"] == "circular":
            extracted = {clause for row in rows for clause in row["clauseIds"]}
            missing_clauses = set(metadata["amendmentClauseIds"]) - extracted
            if missing_clauses:
                raise ValueError("The circular did not identify these indexed clauses: " +
                                 ", ".join(sorted(missing_clauses)))
        vectors.write(rows, model, {
            "documentId": str(doc["_id"]), "versionId": pending["id"], "scope": metadata["scope"],
            "title": metadata["title"], "issueDate": metadata["issueDate"], "effectiveDate": metadata["effectiveDate"],
        })
        result = {"pending.state": "indexed", "pending.pageCount": pages, "pending.chunkCount": len(rows)}
    except Exception as error:
        reason = str(error)[:300] if isinstance(error, ValueError) else "Extraction or vector indexing failed. Check the worker logs, then retry."
        print(f"Indexing {doc['_id']} failed ({type(error).__name__})", flush=True)
        result = {"pending.state": "failed", "pending.error": reason}
    finally:
        stopped.set()
        heartbeat.join()
    predicate["pending.leaseUntil"] = {"$gt": now()}
    collection.update_one(predicate, {"$set": result})


def serve_queries(database, model):
    while True:
        try:
            fail_exhausted(database.jobs, "")
            job = claim(database.jobs, "")
            if not job:
                time.sleep(0.15)
                continue
            guard = {"_id": job["_id"], "leaseToken": job["leaseToken"],
                     "state": "processing", "leaseUntil": {"$gt": now()}}
            try:
                vector = model.encode([job["text"]])[0]
                fields = {"state": "done", "result": vector}
            except Exception:
                fields = {"state": "failed", "error": "Query embedding failed."}
            database.jobs.update_one(guard, {"$set": fields})
        except Exception as error:
            print(f"Query worker retrying ({type(error).__name__})", flush=True)
            time.sleep(2)


def main():
    database = MongoClient(os.getenv("MONGODB_URI", "mongodb://mongo:27017/docgenie")).get_default_database()
    storage = Path(os.getenv("PDF_STORAGE_DIR", "/data/pdfs"))
    vectors = VectorStore()
    model = Embeddings()
    threading.Thread(target=serve_queries, args=(database, model), daemon=True).start()
    print("DocGenie indexing worker ready.", flush=True)
    while True:
        try:
            fail_exhausted(database.documents, "pending.")
            document = claim(database.documents, "pending.")
            if document:
                process_document(document, database.documents, vectors, model, storage)
            else:
                time.sleep(0.4)
        except Exception as error:
            print(f"Index worker retrying ({type(error).__name__})", flush=True)
            time.sleep(2)


if __name__ == "__main__":
    main()
