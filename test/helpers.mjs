import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const coordRequire = createRequire(path.join(ROOT, "apps/coordinator/package.json"));
export const mongoose = coordRequire("mongoose");
const { Redis } = coordRequire("ioredis");

export const MONGO_URI = process.env.CHAOS_MONGO_URI ?? "mongodb://localhost:27017/dbnodesfs_chaos";
export const REDIS_URL = process.env.CHAOS_REDIS_URL ?? "redis://localhost:6379/15";
export const QDRANT_URL = process.env.QDRANT_URL ?? "http://localhost:6333";
export const API_TOKEN = "chaos-test-token";
export const AUTH = { Authorization: `Bearer ${API_TOKEN}` };
export const CHUNK_SIZE = 16384;

export function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function waitFor(fn, label, timeoutMs = 20000, intervalMs = 100) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

export function createCluster(tag, coordPorts = [4201, 4202], nodeBasePort = 5200) {
  const dataRoot = path.join(os.tmpdir(), `dbnodesfs-${tag}-${process.pid}`);
  const procs = new Map();
  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  const coordUrls = coordPorts.map((p) => `http://localhost:${p}`);

  function spawnNode(nodeId, port, coordUrl = coordUrls[coordUrls.length - 1]) {
    const child = spawn("node", ["apps/storage-node/dist/index.js"], {
      cwd: ROOT,
      env: {
        ...process.env,
        STORAGE_NODE_ID: nodeId,
        STORAGE_NODE_PORT: String(port),
        STORAGE_NODE_ADVERTISE_URL: `http://localhost:${port}`,
        STORAGE_NODE_DATA_DIR: path.join(dataRoot, nodeId),
        COORDINATOR_URL: coordUrl,
        NODE_HEARTBEAT_INTERVAL_MS: "500",
      },
      stdio: "ignore",
    });
    procs.set(nodeId, child);
    return child;
  }

  function spawnCoordinator(name, port) {
    const child = spawn("node", ["apps/coordinator/dist/index.js"], {
      cwd: ROOT,
      env: {
        ...process.env,
        COORDINATOR_PORT: String(port),
        API_TOKEN,
        IS_DOCKER: "1",
        MONGO_URI,
        REDIS_URL,
        QDRANT_URL,
        UPLOAD_TTL_MS: "2000",
        UPLOAD_SWEEP_INTERVAL_MS: "600",
      },
      stdio: "ignore",
    });
    procs.set(name, child);
    return child;
  }

  function spawnWorker() {
    const child = spawn("node", ["apps/worker/dist/index.js"], {
      cwd: ROOT,
      env: {
        ...process.env,
        MONGO_URI,
        REDIS_URL,
        QDRANT_URL,
      },
      stdio: "ignore",
    });
    procs.set("worker", child);
    return child;
  }

  function signalProc(name, sig = "SIGKILL") {
    const p = procs.get(name);
    if (p && p.exitCode === null) {
      try {
        p.kill(sig);
      } catch {}
    }
    if (sig === "SIGKILL" || sig === "SIGTERM") {
      procs.delete(name);
    }
  }

  function killNodes(names) {
    for (const name of names) {
      signalProc(name, "SIGCONT");
      signalProc(name, "SIGKILL");
    }
  }

  async function api(baseUrl, method, p, body, extraHeaders = {}) {
    return fetch(`${baseUrl}${p}`, {
      method,
      headers: { ...AUTH, ...extraHeaders },
      body,
    });
  }

  async function countDiskChunks(nodeId) {
    const root = path.join(dataRoot, nodeId, "chunks");
    const prefixes = await readdir(root).catch(() => []);
    let count = 0;
    for (const pre of prefixes) {
      const files = await readdir(path.join(root, pre)).catch(() => []);
      count += files.filter((f) => !f.endsWith(".tmp")).length;
    }
    return count;
  }

  async function waitForChunksOnDisk(nodeId, threshold, timeoutMs = 15000) {
    await waitFor(
      async () => (await countDiskChunks(nodeId)) >= threshold,
      `${nodeId} chunks >= ${threshold}`,
      timeoutMs,
      5,
    );
  }

  async function waitForHealthyNodes(baseUrl, expectedIds) {
    await waitFor(async () => {
      const res = await api(baseUrl, "GET", "/nodes").catch(() => null);
      if (!res?.ok) return false;
      const { nodes } = await res.json();
      const healthyIds = new Set(nodes.filter((n) => n.status === "healthy").map((n) => n.nodeId));
      return expectedIds.every((id) => healthyIds.has(id));
    }, `healthy nodes ${expectedIds.join(",")}`);
  }

  async function startCore() {
    await mongoose.connect(MONGO_URI);
    await mongoose.connection.dropDatabase();
    await redis.flushdb();

    coordPorts.forEach((port, i) => spawnCoordinator(`coord-${i}`, port));
    for (const url of coordUrls) {
      await waitFor(async () => {
        const r = await fetch(`${url}/health`).catch(() => null);
        return Boolean(r?.ok && (await r.json()).mongo === true);
      }, `coordinator healthy at ${url}`);
    }

    spawnWorker();
    await waitFor(async () => {
      const r = await fetch(`${QDRANT_URL}/collections/chunks`).catch(() => null);
      return Boolean(r?.ok);
    }, "worker initialized Qdrant collection");
  }

  async function resetNodes(nodeCount, coordUrl = coordUrls[coordUrls.length - 1]) {
    killNodes(["node-1", "node-2", "node-3", "node-4", "node-5"]);
    await rm(dataRoot, { recursive: true, force: true });
    await mongoose.connection.dropDatabase();
    await redis.flushdb();

    const ids = [];
    for (let i = 1; i <= nodeCount; i++) {
      const id = `node-${i}`;
      spawnNode(id, nodeBasePort + i, coordUrl);
      ids.push(id);
    }
    await waitForHealthyNodes(coordUrl, ids);

    const setRes = await api(
      coordUrl,
      "PUT",
      "/admin/settings",
      JSON.stringify({ replicationFactor: 3, chunkSizeBytes: CHUNK_SIZE, desiredNodeCount: nodeCount }),
      { "content-type": "application/json" },
    );
    assert.equal(setRes.status, 200, "failed to configure cluster settings");
  }

  async function verifyDownload(baseUrl, fileId, expectedHash) {
    const res = await api(baseUrl, "GET", `/files/${fileId}/download`);
    assert.equal(res.status, 200, `download returned ${res.status}`);
    const actualHash = sha256(Buffer.from(await res.arrayBuffer()));
    assert.equal(actualHash, expectedHash, "downloaded SHA-256 mismatch");
  }

  async function cleanup() {
    for (const name of [...procs.keys()]) {
      signalProc(name, "SIGCONT");
      signalProc(name, "SIGKILL");
    }
    await rm(dataRoot, { recursive: true, force: true }).catch(() => {});
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect().catch(() => {});
    await redis.flushdb().catch(() => {});
    redis.disconnect();
  }

  return {
    dataRoot,
    coordUrls,
    nodeBasePort,
    redis,
    spawnNode,
    signalProc,
    killNodes,
    api,
    countDiskChunks,
    waitForChunksOnDisk,
    waitForHealthyNodes,
    startCore,
    resetNodes,
    verifyDownload,
    cleanup,
  };
}
