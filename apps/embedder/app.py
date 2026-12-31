import os

from fastapi import FastAPI
from fastembed import SparseTextEmbedding, TextEmbedding
from pydantic import BaseModel

app = FastAPI(title="DBNodesFS embedder")

otel_endpoint = os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT", "").rstrip("/")
if otel_endpoint:
    from opentelemetry import trace
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    provider = TracerProvider(resource=Resource.create({"service.name": "embedder"}))
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=f"{otel_endpoint}/v1/traces")))
    trace.set_tracer_provider(provider)
    FastAPIInstrumentor.instrument_app(app)

dense_model = TextEmbedding(model_name=os.getenv("EMBEDDING_MODEL", "BAAI/bge-small-en-v1.5"))
sparse_model = SparseTextEmbedding(model_name=os.getenv("SPARSE_MODEL", "Qdrant/bm25"))


class Texts(BaseModel):
    texts: list[str]


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/embed/dense")
def embed_dense(body: Texts) -> dict:
    return {"vectors": [vector.tolist() for vector in dense_model.embed(body.texts)]}


@app.post("/embed/sparse")
def embed_sparse(body: Texts) -> dict:
    return {
        "vectors": [
            {"indices": item.indices.tolist(), "values": item.values.tolist()}
            for item in sparse_model.embed(body.texts)
        ]
    }
