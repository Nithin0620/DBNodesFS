import { createHash } from "node:crypto";
import { QdrantClient } from "@qdrant/js-client-rest";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import mongoose, { Schema } from "mongoose";
import { IndexJobData, QUEUE_GC, QUEUE_INDEX, QUEUE_REPAIR, TEXT_MIME_ALLOWLIST } from "@dbnodesfs/shared";
import { createLogger } from "@dbnodesfs/shared/logger";
import mammoth from "mammoth";
// @ts-expect-error pdf-parse lacks export map for internal lib entry
import pdfParse from "pdf-parse/lib/pdf-parse.js";

const log = createLogger("worker");
const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const EMBEDDER_URL = process.env.EMBEDDER_URL ?? "http://localhost:8000";
const QDRANT_URL = process.env.QDRANT_URL ?? "http://localhost:6333";
const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN ?? "";
const CHUNK_TIMEOUT_MS = Number(process.env.CHUNK_TIMEOUT_MS ?? 5000);
const internalHeaders: Record<string, string> = INTERNAL_TOKEN
  ? { "x-internal-token": INTERNAL_TOKEN }
  : {};
const COLLECTION = "chunks";
const DENSE_DIM = 384;
const TEXT_CHUNK_SIZE = 512;
const TEXT_CHUNK_OVERLAP = 64;

const qdrant = new QdrantClient({
  url: QDRANT_URL,
  ...(process.env.QDRANT_API_KEY ? { apiKey: process.env.QDRANT_API_KEY } : {}),
});

await mongoose.connect(process.env.MONGO_URI ?? "mongodb://localhost:27017/dbnodesfs");

const files = mongoose.connection.collection<{
  status: string;
  indexStatus: string;
  mime: string;
  chunks: { index: number; sha256: string; nodeIds: string[] }[];
  workspaceId: string;
}>("files");

const nodes = mongoose.connection.collection<{ nodeId: string; advertiseUrl: string; status: string }>("storagenodes");

const textChunkSchema = new Schema({
  fileId: { type: Schema.Types.ObjectId, required: true, index: true },
  workspaceId: { type: String, required: true, index: true },
  chunkIndex: { type: Number, required: true },
  text: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
});
const TextChunk = mongoose.model("TextChunk", textChunkSchema);

async function ensureCollection() {
  const { collections } = await qdrant.getCollections();
  if (!collections.some((c) => c.name === COLLECTION)) {
    await qdrant.createCollection(COLLECTION, {
      vectors: {
        dense: { size: DENSE_DIM, distance: "Cosine" },
      },
      sparse_vectors: {
        sparse: { modifier: "idf" },
      },
    });
    log.info({ collection: COLLECTION }, "qdrant collection created");
  }
  await qdrant.createPayloadIndex(COLLECTION, {
    field_name: "workspaceId",
    field_schema: "keyword",
  });
  await qdrant.createPayloadIndex(COLLECTION, {
    field_name: "fileId",
    field_schema: "keyword",
  });
}

await ensureCollection();

function chunkId(fileId: string, chunkIndex: number): string {
  const bytes = createHash("sha256").update(`${fileId}:${chunkIndex}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function splitText(text: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    chunks.push(text.slice(start, start + TEXT_CHUNK_SIZE));
    start += TEXT_CHUNK_SIZE - TEXT_CHUNK_OVERLAP;
  }
  return chunks;
}

new Worker<{ fileId: string }>(
  QUEUE_GC,
  async (job) => {
    const oid = new mongoose.Types.ObjectId(job.data.fileId);
    const file = await files.findOne({ _id: oid });
    if (!file || file.status !== "deleted") {
      return { deleted: 0 };
    }
    await TextChunk.deleteMany({ fileId: oid });
    await qdrant
      .delete(COLLECTION, {
        filter: { must: [{ key: "fileId", match: { value: job.data.fileId } }] },
      })
      .catch((err) => log.warn({ err, fileId: job.data.fileId }, "qdrant delete failed"));
    const hashes = [...new Set(file.chunks.map((chunk) => chunk.sha256))];
    const urls = (await nodes.find().toArray()).map((node) => node.advertiseUrl);
    let deleted = 0;
    for (const sha256 of hashes) {
      const referenced = await files.countDocuments({
        "chunks.sha256": sha256,
        status: { $ne: "deleted" },
      });
      if (referenced > 0) {
        continue;
      }
      for (const url of urls) {
        const response = await fetch(`${url}/internal/chunks/${sha256}`, {
          method: "DELETE",
          headers: internalHeaders,
          signal: AbortSignal.timeout(CHUNK_TIMEOUT_MS),
        }).catch(() => null);
        if (response?.ok) {
          deleted += 1;
        }
      }
    }
    log.info({ fileId: job.data.fileId, deleted }, "gc complete");
    return { deleted };
  },
  { connection },
);

new Worker<IndexJobData>(
  QUEUE_INDEX,
  async (job) => {
    const { fileId, workspaceId } = job.data;
    const oid = new mongoose.Types.ObjectId(fileId);

    const file = await files.findOne({ _id: oid });
    if (!file || file.status !== "committed") {
      log.info({ fileId }, "index skip: file not committed");
      return { status: "skipped" };
    }

    const allowlist: readonly string[] = TEXT_MIME_ALLOWLIST;
    if (!allowlist.includes(file.mime)) {
      await files.updateOne({ _id: oid }, { $set: { indexStatus: "skipped" } });
      log.info({ fileId, mime: file.mime }, "index skip: mime not allowlisted");
      return { status: "skipped" };
    }

    await files.updateOne({ _id: oid }, { $set: { indexStatus: "extracting" } });

    try {
      const healthyNodes = await nodes.find({ status: "healthy" }).toArray();
      const healthy = new Map(healthyNodes.map((n) => [n.nodeId, n.advertiseUrl]));

      const parts: Buffer[] = [];
      for (const chunk of file.chunks) {
        const candidateUrls = chunk.nodeIds
          .map((id) => healthy.get(id))
          .filter((url): url is string => Boolean(url));
        if (candidateUrls.length === 0) {
          await files.updateOne({ _id: oid }, { $set: { indexStatus: "failed" } });
          log.error({ fileId, chunk: chunk.sha256 }, "index failed: no healthy replica");
          return { status: "failed" };
        }
        let data: Buffer | null = null;
        for (const url of candidateUrls) {
          const res = await fetch(`${url}/internal/chunks/${chunk.sha256}`, {
            headers: internalHeaders,
            signal: AbortSignal.timeout(CHUNK_TIMEOUT_MS),
          }).catch(() => null);
          if (!res?.ok) continue;
          data = Buffer.from(await res.arrayBuffer());
          break;
        }
        if (!data) {
          await files.updateOne({ _id: oid }, { $set: { indexStatus: "failed" } });
          log.error({ fileId, chunk: chunk.sha256 }, "index failed: fetch error");
          return { status: "failed" };
        }
        parts.push(data);
      }

      const rawBuffer = Buffer.concat(parts);
      let fullText = "";
      if (file.mime === "application/pdf") {
        const parsed = await pdfParse(rawBuffer);
        fullText = parsed.text ?? "";
      } else if (
        file.mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      ) {
        const parsed = await mammoth.extractRawText({ buffer: rawBuffer });
        fullText = parsed.value ?? "";
      } else {
        fullText = rawBuffer.toString("utf8");
      }

      const textChunks = splitText(fullText.trim());
      if (textChunks.length === 0) {
        await files.updateOne({ _id: oid }, { $set: { indexStatus: "skipped" } });
        log.info({ fileId }, "index skip: empty extracted text");
        return { status: "skipped" };
      }

      await files.updateOne({ _id: oid }, { $set: { indexStatus: "indexing" } });

      const [denseRes, sparseRes] = await Promise.all([
        fetch(`${EMBEDDER_URL}/embed/dense`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ texts: textChunks }),
        }),
        fetch(`${EMBEDDER_URL}/embed/sparse`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ texts: textChunks }),
        }),
      ]);

      if (!denseRes.ok || !sparseRes.ok) {
        await files.updateOne({ _id: oid }, { $set: { indexStatus: "failed" } });
        log.error({ fileId }, "index failed: embedder error");
        return { status: "failed" };
      }

      const { vectors: denseVectors } = (await denseRes.json()) as { vectors: number[][] };
      const { vectors: sparseVectors } = (await sparseRes.json()) as {
        vectors: { indices: number[]; values: number[] }[];
      };

      await TextChunk.deleteMany({ fileId: oid });

      const docs = textChunks.map((text, i) => ({
        fileId: oid,
        workspaceId,
        chunkIndex: i,
        text,
      }));
      await TextChunk.insertMany(docs);

      await qdrant.upsert(COLLECTION, {
        points: docs.map((doc, i) => ({
          id: chunkId(fileId, doc.chunkIndex),
          vector: {
            dense: denseVectors[i]!,
            sparse: {
              indices: sparseVectors[i]!.indices,
              values: sparseVectors[i]!.values,
            },
          },
          payload: {
            fileId,
            workspaceId: doc.workspaceId,
            chunkIndex: doc.chunkIndex,
            text: doc.text,
          },
        })),
      });

      await files.updateOne({ _id: oid }, { $set: { indexStatus: "indexed" } });
      log.info({ fileId, chunks: docs.length }, "index complete");
      return { status: "indexed", chunks: docs.length };
    } catch (err) {
      await files.updateOne({ _id: oid }, { $set: { indexStatus: "failed" } });
      log.error({ fileId, err }, "index failed");
      return { status: "failed" };
    }
  },
  { connection },
);

new Worker<{ nodeId?: string; fileId?: string; reason?: string }>(
  QUEUE_REPAIR,
  async (job) => {
    const { nodeId, fileId, reason } = job.data ?? {};
    log.info({ nodeId, fileId, reason }, "repair start");

    const settings = await mongoose.connection
      .collection("settings")
      .findOne<{ replicationFactor: number }>({ key: "cluster" });
    const replicationFactor = settings?.replicationFactor ?? 3;

    const allNodes = await nodes.find({ status: { $in: ["healthy", "draining"] } }).toArray();
    const healthy = new Map(
      allNodes.filter((n) => n.status === "healthy").map((n) => [n.nodeId, n.advertiseUrl]),
    );
    const reachable = new Map(allNodes.map((n) => [n.nodeId, n.advertiseUrl]));

    const query =
      fileId && mongoose.isValidObjectId(fileId)
        ? { _id: new mongoose.Types.ObjectId(fileId), status: "committed" }
        : { status: "committed" };
    const committedFiles = await files.find(query).toArray();

    let replicatedChunks = 0;

    for (const file of committedFiles) {
      for (const chunk of file.chunks) {
        const liveIds = chunk.nodeIds.filter((id) => healthy.has(id));
        if (liveIds.length >= replicationFactor) continue;

        const need = replicationFactor - liveIds.length;
        const candidates = allNodes.filter(
          (n) => n.status === "healthy" && !chunk.nodeIds.includes(n.nodeId),
        );
        if (candidates.length === 0) continue;

        const sourceIds = chunk.nodeIds
          .filter((id) => reachable.has(id))
          .sort((a, b) => (healthy.has(a) ? 0 : 1) - (healthy.has(b) ? 0 : 1));
        let data: Buffer | null = null;
        for (const sourceId of sourceIds) {
          const sourceUrl = reachable.get(sourceId);
          if (!sourceUrl) continue;
          try {
            const dataRes = await fetch(`${sourceUrl}/internal/chunks/${chunk.sha256}`, {
              headers: internalHeaders,
              signal: AbortSignal.timeout(CHUNK_TIMEOUT_MS),
            });
            if (!dataRes.ok) continue;
            const buf = Buffer.from(await dataRes.arrayBuffer());
            if (createHash("sha256").update(buf).digest("hex") === chunk.sha256) {
              data = buf;
              break;
            }
          } catch {
            continue;
          }
        }
        if (!data) continue;

        const addedIds: string[] = [];
        for (const target of candidates) {
          if (addedIds.length >= need) break;
          try {
            const putRes = await fetch(`${target.advertiseUrl}/internal/chunks/${chunk.sha256}`, {
              method: "PUT",
              headers: { "content-type": "application/octet-stream", ...internalHeaders },
              body: data,
              signal: AbortSignal.timeout(CHUNK_TIMEOUT_MS),
            });
            if (putRes.ok) {
              addedIds.push(target.nodeId);
              replicatedChunks += 1;
            }
          } catch {
            continue;
          }
        }

        if (addedIds.length > 0) {
          await files.updateOne(
            { _id: file._id, "chunks.index": chunk.index },
            { $addToSet: { "chunks.$.nodeIds": { $each: addedIds } } },
          );
        }
      }
    }

    log.info({ nodeId, fileId, reason, replicatedChunks }, "repair complete");
    return { replicatedChunks };
  },
  { connection },
);

log.info({ queues: [QUEUE_GC, QUEUE_INDEX, QUEUE_REPAIR] }, "workers started");
