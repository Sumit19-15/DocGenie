import os
import time
import uuid

from qdrant_client import QdrantClient, models


class VectorStore:
    def __init__(self):
        self.name = os.getenv("QDRANT_COLLECTION", "docgenie_chunks")
        self.client = QdrantClient(url=os.getenv("QDRANT_URL", "http://qdrant:6333"), timeout=15, trust_env=False)
        for attempt in range(60):
            try:
                if not self.client.collection_exists(self.name):
                    self.client.create_collection(
                        self.name, vectors_config=models.VectorParams(size=384, distance=models.Distance.COSINE)
                    )
                for field in ("documentId", "versionId", "scope", "clauseIds", "chunkId"):
                    self.client.create_payload_index(self.name, field, models.PayloadSchemaType.KEYWORD, wait=True)
                break
            except Exception:
                if attempt == 59:
                    raise
                time.sleep(2)

    def write(self, rows, model, metadata):
        for start in range(0, len(rows), 32):
            batch = rows[start:start + 32]
            embeddings = model.encode([row["text"] for row in batch])
            points = []
            for offset, (row, embedding) in enumerate(zip(batch, embeddings, strict=True)):
                identity = f'{metadata["versionId"]}/{row["page"]}/{start + offset}'
                point_id = str(uuid.uuid5(uuid.NAMESPACE_URL, identity))
                points.append(models.PointStruct(
                    id=point_id, vector=embedding, payload={**metadata, **row, "chunkId": point_id, "ordinal": start + offset}
                ))
            self.client.upsert(self.name, points, wait=True)
        version_filter = models.Filter(must=[models.FieldCondition(
            key="versionId", match=models.MatchValue(value=metadata["versionId"])
        )])
        if self.client.count(self.name, count_filter=version_filter, exact=True).count != len(rows):
            raise RuntimeError("The vector index did not contain the expected number of chunks.")
