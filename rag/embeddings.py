import os


class Embeddings:
    def __init__(self):
        from sentence_transformers import SentenceTransformer

        self.model = SentenceTransformer(
            os.getenv("EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2"),
            revision=os.getenv("EMBEDDING_REVISION", "1110a243fdf4706b3f48f1d95db1a4f5529b4d41"),
            device="cpu",
        )

    def encode(self, texts):
        return self.model.encode(texts, normalize_embeddings=True, batch_size=32).tolist()
