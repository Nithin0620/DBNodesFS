import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QdrantClient } from "@qdrant/js-client-rest";
import { Queue } from "bullmq";
import express from "express";
import { Redis } from "ioredis";
import mongoose from "mongoose";
import {
  DEFAULT_TOP_K,
  PAYG_RATES,
  PLANS,
  adminSubscriptionUpdateSchema,
  askRequestSchema,
  billingSelectSchema,
  googleAuthSchema,
  heartbeatSchema,
  nodeStatusUpdateSchema,
  QUEUE_GC,
  QUEUE_INDEX,
  QUEUE_REPAIR,
  searchRequestSchema,
  settingsUpdateSchema,
  uploadMetaSchema,
  type PlanId,
} from "@dbnodesfs/shared";
import { createHttpLogger, createLogger } from "@dbnodesfs/shared/logger";
import { isAdminEmail, signToken, verifyGoogleIdToken, verifyToken, type TokenPayload } from "./auth.js";
import { File, PaymentEvent, Settings, StorageNode, Subscription, UsageLedger, User } from "./models.js";
import { chooseNodes } from "./placement.js";

const log = createLogger("coordinator");
const app = express();
const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const gcQueue = new Queue(QUEUE_GC, { connection: redis });
const indexQueue = new Queue(QUEUE_INDEX, { connection: redis });
const repairQueue = new Queue(QUEUE_REPAIR, { connection: redis });
const qdrant = new QdrantClient({
  url: process.env.QDRANT_URL ?? "http://localhost:6333",
  ...(process.env.QDRANT_API_KEY ? { apiKey: process.env.QDRANT_API_KEY } : {}),
});
const EMBEDDER_URL = process.env.EMBEDDER_URL ?? "http://localhost:8000";
const LLM_API_KEY = process.env.LLM_API_KEY ?? "";
const LLM_BASE_URL = (process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, "");
const LLM_MODEL = process.env.LLM_MODEL ?? "gpt-4o-mini";
const COLLECTION = "chunks";
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

import type { ChildProcess } from "node:child_process";
const spawnedNodes = new Map<string, ChildProcess>();

const CORS_ORIGIN = process.env.CORS_ORIGIN ?? "*";
const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN ?? "";

function internalHeaders(): Record<string, string> {
  return INTERNAL_TOKEN ? { "x-internal-token": INTERNAL_TOKEN } : {};
}

app.use(createHttpLogger(log));
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});
app.use(express.json({ limit: "1mb" }));

const API_TOKEN = process.env.API_TOKEN ?? "";

declare global {
  namespace Express {
    interface Request {
      user?: TokenPayload;
    }
  }
}

function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({ error: { code: "FORBIDDEN", message: "admin access required" } });
  }
  next();
}

app.use((req, res, next) => {
  if (req.path === "/health" || req.path === "/auth/google") {
    return next();
  }
  if (req.path.startsWith("/internal/")) {
    if (INTERNAL_TOKEN && req.headers["x-internal-token"] !== INTERNAL_TOKEN) {
      return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "invalid internal token" } });
    }
    return next();
  }
  const auth = req.headers.authorization ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) {
    return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "missing token" } });
  }
  if (API_TOKEN && token === API_TOKEN) {
    req.user = {
      userId: "service",
      email: "service@local",
      role: "admin",
      workspaceId: "demo",
      exp: Number.MAX_SAFE_INTEGER,
    };
    return next();
  }
  const payload = verifyToken(token);
  if (!payload) {
    return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "invalid or expired token" } });
  }
  req.user = payload;
  next();
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", mongo: mongoose.connection.readyState === 1 });
});

app.post("/auth/google", async (req, res) => {
  const parsed = googleAuthSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "INVALID_INPUT", message: parsed.error.message } });
  }
  const profile = await verifyGoogleIdToken(parsed.data.credential);
  if (!profile) {
    return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "invalid Google credential" } });
  }
  const role = isAdminEmail(profile.email) ? "admin" : "user";
  const user = await User.findOneAndUpdate(
    { googleSub: profile.sub },
    {
      $set: { email: profile.email, name: profile.name, picture: profile.picture, role },
      $setOnInsert: { workspaceId: `ws_${profile.sub.slice(0, 12)}` },
    },
    { upsert: true, new: true },
  );
  const token = signToken({
    userId: user.id,
    email: user.email,
    role: user.role,
    workspaceId: user.workspaceId,
  });
  res.json({
    token,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      picture: user.picture,
      role: user.role,
      workspaceId: user.workspaceId,
      createdAt: user.createdAt,
    },
  });
});

app.get("/auth/me", async (req, res) => {
  if (req.user!.userId === "service") {
    return res.json({
      user: {
        id: req.user!.userId,
        email: req.user!.email,
        name: "Service",
        picture: "",
        role: req.user!.role,
        workspaceId: req.user!.workspaceId,
      },
    });
  }
  const user = await User.findById(req.user!.userId);
  if (!user) {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "user not found" } });
  }
  res.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      picture: user.picture,
      role: user.role,
      workspaceId: user.workspaceId,
      createdAt: user.createdAt,
    },
  });
});

app.post("/internal/heartbeat", async (req, res) => {
  const parsed = heartbeatSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "INVALID_INPUT", message: parsed.error.message } });
  }
  const { nodeId, ...metrics } = parsed.data;
  await StorageNode.findOneAndUpdate(
    { nodeId },
    { $set: { ...metrics, lastHeartbeatAt: new Date() }, $setOnInsert: { status: "healthy" } },
    { upsert: true },
  );
  await StorageNode.updateOne({ nodeId, status: "down" }, { $set: { status: "healthy" } });
  res.json({ status: "ok" });
});

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

async function getOrCreateSubscription(userId: string, workspaceId: string) {
  const existing = await Subscription.findOne({ userId });
  if (existing) return existing;
  return Subscription.create({ userId, workspaceId, billingMode: "plan", planId: "free", status: "active" });
}

async function getOrCreateUsage(workspaceId: string, month = currentMonth()) {
  const existing = await UsageLedger.findOne({ workspaceId, month });
  if (existing) return existing;
  return UsageLedger.create({ workspaceId, month });
}

function computeEstimatedBillUsd(
  sub: { billingMode: string; planId: string },
  usage: { replicatedBytes: number; downloadBytes: number; aiQueries: number },
): number {
  if (sub.billingMode === "plan") {
    return PLANS[(sub.planId as PlanId) in PLANS ? (sub.planId as PlanId) : "free"].priceMonthlyUsd;
  }
  const gb = 1024 ** 3;
  const raw =
    (usage.replicatedBytes / gb) * PAYG_RATES.perReplicatedGbUsd +
    (usage.downloadBytes / gb) * PAYG_RATES.perDownloadGbUsd +
    usage.aiQueries * PAYG_RATES.perAiQueryUsd;
  return Number(raw.toFixed(4));
}

app.get("/billing/summary", async (req, res) => {
  const sub = await getOrCreateSubscription(req.user!.userId, req.user!.workspaceId);
  const usage = await getOrCreateUsage(req.user!.workspaceId);
  const plan = PLANS[(sub.planId as PlanId) in PLANS ? (sub.planId as PlanId) : "free"];
  res.json({
    subscription: sub,
    plan,
    usage,
    estimatedBillUsd: computeEstimatedBillUsd(sub, usage),
    plans: PLANS,
    paygRates: PAYG_RATES,
  });
});

app.post("/billing/checkout", async (req, res) => {
  const parsed = billingSelectSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "INVALID_INPUT", message: parsed.error.message } });
  }
  const { billingMode, planId = "free" } = parsed.data;
  const sub = await Subscription.findOneAndUpdate(
    { userId: req.user!.userId },
    {
      $set: {
        workspaceId: req.user!.workspaceId,
        billingMode,
        planId: billingMode === "plan" ? planId : "free",
        status: "active",
        updatedAt: new Date(),
      },
    },
    { upsert: true, new: true },
  );
  const amountUsd = billingMode === "plan" ? PLANS[planId].priceMonthlyUsd : 0;
  const event = await PaymentEvent.create({
    userId: req.user!.userId,
    workspaceId: req.user!.workspaceId,
    email: req.user!.email,
    billingMode,
    planId: billingMode === "plan" ? planId : "payg",
    amountUsd,
    status: "succeeded",
  });
  res.json({ subscription: sub, event });
});

app.get("/admin/billing/overview", requireAdmin, async (_req, res) => {
  const month = currentMonth();
  const [subs, usages, recentEvents] = await Promise.all([
    Subscription.find().lean(),
    UsageLedger.find({ month }).lean(),
    PaymentEvent.find().sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  const usageMap = new Map(usages.map((u) => [u.workspaceId, u]));
  const planCounts = { free: 0, pro: 0, scale: 0, payg: 0 };
  let mrrUsd = 0;
  let paygAccruedUsd = 0;

  for (const sub of subs) {
    if (sub.billingMode === "payg") {
      planCounts.payg += 1;
      const u = usageMap.get(sub.workspaceId);
      if (u) paygAccruedUsd += computeEstimatedBillUsd(sub, u);
    } else {
      const pid = (sub.planId as PlanId) in PLANS ? (sub.planId as PlanId) : "free";
      planCounts[pid] += 1;
      if (sub.status === "active") mrrUsd += PLANS[pid].priceMonthlyUsd;
    }
  }

  const totalReplicatedBytes = usages.reduce((s, u) => s + u.replicatedBytes, 0);
  const totalLogicalBytes = usages.reduce((s, u) => s + u.logicalBytes, 0);

  res.json({
    month,
    mrrUsd: Number(mrrUsd.toFixed(2)),
    paygAccruedUsd: Number(paygAccruedUsd.toFixed(4)),
    planCounts,
    totalReplicatedBytes,
    totalLogicalBytes,
    recentEvents,
  });
});

app.get("/admin/users", requireAdmin, async (_req, res) => {
  const month = currentMonth();
  const [users, subs, usages] = await Promise.all([
    User.find().sort({ createdAt: -1 }).lean(),
    Subscription.find().lean(),
    UsageLedger.find({ month }).lean(),
  ]);
  const subMap = new Map(subs.map((s) => [s.userId, s]));
  const usageMap = new Map(usages.map((u) => [u.workspaceId, u]));

  const rows = users.map((u) => {
    const id = String(u._id);
    const sub = subMap.get(id) ?? { billingMode: "plan", planId: "free", status: "active" };
    const usage = usageMap.get(u.workspaceId) ?? {
      logicalBytes: 0,
      replicatedBytes: 0,
      downloadBytes: 0,
      aiQueries: 0,
    };
    return {
      id,
      email: u.email,
      name: u.name,
      role: u.role,
      workspaceId: u.workspaceId,
      billingMode: sub.billingMode,
      planId: sub.planId,
      status: sub.status,
      logicalBytes: usage.logicalBytes,
      replicatedBytes: usage.replicatedBytes,
      aiQueries: usage.aiQueries,
      estimatedBillUsd: computeEstimatedBillUsd(sub, usage),
      createdAt: u.createdAt,
    };
  });

  res.json({ users: rows });
});

app.patch("/admin/users/:userId/subscription", requireAdmin, async (req, res) => {
  const parsed = adminSubscriptionUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "INVALID_INPUT", message: parsed.error.message } });
  }
  const user = await User.findById(req.params.userId);
  if (!user) {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "user not found" } });
  }
  const sub = await Subscription.findOneAndUpdate(
    { userId: user.id },
    {
      $set: { ...parsed.data, updatedAt: new Date() },
      $setOnInsert: { workspaceId: user.workspaceId },
    },
    { upsert: true, new: true },
  );
  res.json({ subscription: sub });
});

app.get("/nodes", requireAdmin, async (_req, res) => {
  const nodes = await StorageNode.find().sort({ nodeId: 1 });
  res.json({ nodes });
});

app.patch("/admin/nodes/:nodeId", requireAdmin, async (req, res) => {
  const parsed = nodeStatusUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "INVALID_INPUT", message: parsed.error.message } });
  }
  const node = await StorageNode.findOneAndUpdate(
    { nodeId: req.params.nodeId },
    { $set: { status: parsed.data.status } },
    { new: true },
  );
  if (!node) {
    return res.status(404).json({ error: { code: "NODE_NOT_FOUND", message: "node not found" } });
  }
  if (parsed.data.status === "draining") {
    await repairQueue.add("repair-node", { nodeId: node.nodeId });
  }
  res.json({ node });
});

async function getSettings() {
  const existing = await Settings.findOne({ key: "cluster" });
  return existing ?? Settings.create({ key: "cluster" });
}

function settingsView(settings: { replicationFactor: number; chunkSizeBytes: number; desiredNodeCount: number; updatedAt: Date }) {
  return {
    replicationFactor: settings.replicationFactor,
    chunkSizeBytes: settings.chunkSizeBytes,
    desiredNodeCount: settings.desiredNodeCount,
    updatedAt: settings.updatedAt,
  };
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function splitChunks(
  data: Buffer,
  size: number,
): { index: number; sha256: string; size: number; data: Buffer }[] {
  const chunks: { index: number; sha256: string; size: number; data: Buffer }[] = [];
  for (let offset = 0; offset < data.length; offset += size) {
    const part = data.subarray(offset, offset + size);
    chunks.push({ index: chunks.length, sha256: sha256(part), size: part.length, data: part });
  }
  return chunks;
}

app.get("/admin/settings", requireAdmin, async (_req, res) => {
  const settings = await getSettings();
  res.json({ settings: settingsView(settings) });
});

app.put("/admin/settings", requireAdmin, async (req, res) => {
  const parsed = settingsUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "INVALID_INPUT", message: parsed.error.message } });
  }
  const healthyNodes = await StorageNode.countDocuments({ status: "healthy" });
  if (parsed.data.replicationFactor > healthyNodes) {
    return res.status(400).json({
      error: {
        code: "TOO_FEW_NODES",
        message: `replicationFactor ${parsed.data.replicationFactor} exceeds ${healthyNodes} healthy nodes`,
      },
    });
  }
  if (parsed.data.desiredNodeCount < parsed.data.replicationFactor) {
    return res.status(400).json({
      error: {
        code: "INVALID_SETTINGS",
        message: `desiredNodeCount ${parsed.data.desiredNodeCount} cannot be less than replicationFactor ${parsed.data.replicationFactor}`,
      },
    });
  }
  const settings = await Settings.findOneAndUpdate(
    { key: "cluster" },
    { $set: { ...parsed.data, updatedAt: new Date() } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  if (!settings) {
    return res.status(500).json({ error: { code: "IO_ERROR", message: "settings not saved" } });
  }
  void reconcileNodes();
  res.json({ settings: settingsView(settings) });
});

app.post(
  "/files",
  express.raw({ type: "application/octet-stream", limit: "50mb" }),
  async (req, res, next) => {
    try {
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body)) {
      return res.status(400).json({
        error: { code: "INVALID_INPUT", message: "send the file as application/octet-stream" },
      });
    }
    const workspaceId =
      req.user!.role === "admin" && typeof req.query.workspaceId === "string"
        ? req.query.workspaceId
        : req.user!.workspaceId;
    const rawRf = typeof req.query.replicationFactor === "string" ? Number(req.query.replicationFactor) : undefined;
    const parsed = uploadMetaSchema.safeParse({
      filename: req.query.filename,
      mime: req.query.mime,
      size: body.length,
      workspaceId,
      ...(rawRf !== undefined ? { replicationFactor: rawRf } : {}),
    });
    if (!parsed.success) {
      return res.status(400).json({ error: { code: "INVALID_INPUT", message: parsed.error.message } });
    }
    const settings = await getSettings();
    const sub = await getOrCreateSubscription(req.user!.userId, parsed.data.workspaceId);
    const usage = await getOrCreateUsage(parsed.data.workspaceId);
    if (sub.status === "past_due") {
      return res.status(402).json({ error: { code: "PAYMENT_REQUIRED", message: "subscription past due" } });
    }
    const plan = PLANS[(sub.planId as PlanId) in PLANS ? (sub.planId as PlanId) : "free"];
    const factor =
      parsed.data.replicationFactor ??
      (sub.billingMode === "plan" ? Math.min(settings.replicationFactor, plan.maxReplicationFactor) : settings.replicationFactor);

    if (sub.billingMode === "plan" && req.user!.role !== "admin") {
      if (factor > plan.maxReplicationFactor) {
        return res.status(403).json({
          error: {
            code: "PLAN_LIMIT",
            message: `${plan.name} plan allows up to ${plan.maxReplicationFactor}x replication`,
          },
        });
      }
      if (usage.logicalBytes + body.length > plan.storageQuotaBytes) {
        return res.status(403).json({
          error: {
            code: "QUOTA_EXCEEDED",
            message: `${plan.name} storage quota exceeded`,
          },
        });
      }
    }

    const nodes = await StorageNode.find({ status: "healthy" }).sort({ nodeId: 1 });
    if (nodes.length < factor) {
      return res.status(503).json({
        error: {
          code: "NOT_ENOUGH_NODES",
          message: `need ${factor} healthy nodes, have ${nodes.length}`,
        },
      });
    }
    const chunks = splitChunks(body, settings.chunkSizeBytes);
    const storedChunks: { index: number; sha256: string; size: number; nodeIds: string[] }[] = [];
    const written: { url: string; sha256: string }[] = [];
    async function rollbackWritten() {
      for (const item of written) {
        const refs = await File.countDocuments({ "chunks.sha256": item.sha256, status: { $ne: "deleted" } });
        if (refs === 0) {
          await fetch(`${item.url}/internal/chunks/${item.sha256}`, {
            method: "DELETE",
            headers: internalHeaders(),
          }).catch(() => {});
        }
      }
    }
    for (const chunk of chunks) {
      const targets = chooseNodes(nodes, factor, chunk.index);
      const results = await Promise.all(
        targets.map(async (node) => {
          const response = await fetch(`${node.advertiseUrl}/internal/chunks/${chunk.sha256}`, {
            method: "PUT",
            headers: { "content-type": "application/octet-stream", ...internalHeaders() },
            body: chunk.data,
          }).catch(() => null);
          return { node, ok: Boolean(response?.ok) };
        }),
      );
      for (const r of results) {
        if (r.ok) written.push({ url: r.node.advertiseUrl, sha256: chunk.sha256 });
      }
      const failed = results.find((r) => !r.ok);
      if (failed) {
        await rollbackWritten();
        return res.status(502).json({
          error: {
            code: "WRITE_FAILED",
            message: `failed to write chunk ${chunk.index} to ${failed.node.nodeId}`,
          },
        });
      }
      storedChunks.push({
        index: chunk.index,
        sha256: chunk.sha256,
        size: chunk.size,
        nodeIds: targets.map((node) => node.nodeId),
      });
    }
    const file = await File.create({
      workspaceId: parsed.data.workspaceId,
      ownerId: req.user!.userId,
      filename: parsed.data.filename,
      mime: parsed.data.mime,
      size: parsed.data.size,
      sha256: sha256(body),
      status: "committed",
      indexStatus: "pending",
      chunks: storedChunks,
    });
    await UsageLedger.findOneAndUpdate(
      { workspaceId: file.workspaceId, month: currentMonth() },
      { $inc: { logicalBytes: file.size, replicatedBytes: file.size * factor } },
      { upsert: true },
    );
    await indexQueue.add("index-file", { fileId: file.id, workspaceId: file.workspaceId });
    res.status(201).json({ file });
    } catch (err) {
      next(err);
    }
  },
);

app.get("/files", async (req, res) => {
  const workspaceId =
    req.user!.role === "admin" && typeof req.query.workspaceId === "string"
      ? req.query.workspaceId
      : req.user!.workspaceId;
  const files = await File.find({ status: { $ne: "deleted" }, workspaceId }).sort({ createdAt: -1 });
  res.json({ files });
});

app.get("/files/:id/locations", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "file not found" } });
  }
  const file = await File.findById(req.params.id);
  if (!file || file.status === "deleted") {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "file not found" } });
  }
  if (file.workspaceId !== req.user!.workspaceId && req.user!.role !== "admin") {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "file not found" } });
  }
  const nodeIds = [...new Set(file.chunks.flatMap((c) => c.nodeIds))];
  const nodeDocs = await StorageNode.find(
    { nodeId: { $in: nodeIds } },
    "nodeId status lastHeartbeatAt",
  ).lean();
  const nodes = Object.fromEntries(
    nodeDocs.map((n) => [n.nodeId, { status: n.status, lastHeartbeatAt: n.lastHeartbeatAt }]),
  );
  const settings = await getSettings();
  res.json({
    file: {
      id: file.id,
      filename: file.filename,
      size: file.size,
      sha256: file.sha256,
      chunks: file.chunks,
    },
    replicationFactor: file.chunks[0]?.nodeIds.length ?? settings.replicationFactor,
    nodes,
  });
});

app.get("/files/:id/download", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "file not found" } });
  }
  const file = await File.findById(req.params.id);
  if (!file || file.status === "deleted") {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "file not found" } });
  }
  if (file.workspaceId !== req.user!.workspaceId && req.user!.role !== "admin") {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "file not found" } });
  }
  const nodes = await StorageNode.find({ status: "healthy" });
  const healthy = new Map(nodes.map((node) => [node.nodeId, node.advertiseUrl]));
  const parts: Buffer[] = [];
  for (const chunk of file.chunks) {
    const candidateUrls = chunk.nodeIds
      .map((id) => healthy.get(id))
      .filter((url): url is string => Boolean(url));
    if (candidateUrls.length === 0) {
      return res.status(503).json({
        error: { code: "NO_REPLICA", message: `no healthy replica for chunk ${chunk.index}` },
      });
    }
    let data: Buffer | null = null;
    for (const url of candidateUrls) {
      const response = await fetch(`${url}/internal/chunks/${chunk.sha256}`, {
        headers: internalHeaders(),
      }).catch(() => null);
      if (!response?.ok) continue;
      const buf = Buffer.from(await response.arrayBuffer());
      if (sha256(buf) === chunk.sha256) {
        data = buf;
        break;
      }
    }
    if (!data) {
      return res.status(502).json({
        error: { code: "READ_FAILED", message: `failed to read chunk ${chunk.index} from any healthy replica` },
      });
    }
    parts.push(data);
  }
  await UsageLedger.findOneAndUpdate(
    { workspaceId: file.workspaceId, month: currentMonth() },
    { $inc: { downloadBytes: file.size } },
    { upsert: true },
  );
  const safeName = file.filename.replace(/[\r\n"\\]/g, "_");
  res.setHeader("content-disposition", `attachment; filename="${safeName}"`);
  res.type(file.mime).send(Buffer.concat(parts));
});

app.delete("/files/:id", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "file not found" } });
  }
  const existing = await File.findById(req.params.id);
  if (!existing || existing.status === "deleted" || (existing.workspaceId !== req.user!.workspaceId && req.user!.role !== "admin")) {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "file not found" } });
  }
  const file = await File.findByIdAndUpdate(
    req.params.id,
    { $set: { status: "deleted" } },
    { new: true },
  );
  if (!file) {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "file not found" } });
  }
  const factor = file.chunks[0]?.nodeIds.length ?? 1;
  await UsageLedger.updateOne(
    { workspaceId: file.workspaceId, month: currentMonth(), logicalBytes: { $gte: file.size } },
    { $inc: { logicalBytes: -file.size } },
  );
  await UsageLedger.updateOne(
    { workspaceId: file.workspaceId, month: currentMonth(), replicatedBytes: { $gte: file.size * factor } },
    { $inc: { replicatedBytes: -(file.size * factor) } },
  );
  await gcQueue.add("delete-file", { fileId: file.id });
  res.json({ file });
});

app.post("/search", async (req, res) => {
  const parsed = searchRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "INVALID_INPUT", message: parsed.error.message } });
  }
  const { query, topK = DEFAULT_TOP_K, fileIds } = parsed.data;
  const workspaceId = req.user!.role === "admin" ? parsed.data.workspaceId : req.user!.workspaceId;
  const sub = await getOrCreateSubscription(req.user!.userId, workspaceId);
  const usage = await getOrCreateUsage(workspaceId);
  const plan = PLANS[(sub.planId as PlanId) in PLANS ? (sub.planId as PlanId) : "free"];
  if (sub.billingMode === "plan" && req.user!.role !== "admin" && usage.aiQueries >= plan.aiQueriesLimit) {
    return res.status(403).json({ error: { code: "QUOTA_EXCEEDED", message: "AI query quota exceeded" } });
  }
  await UsageLedger.findOneAndUpdate(
    { workspaceId, month: currentMonth() },
    { $inc: { aiQueries: 1 } },
    { upsert: true },
  );

  const [denseRes, sparseRes] = await Promise.all([
    fetch(`${EMBEDDER_URL}/embed/dense`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ texts: [query] }),
    }),
    fetch(`${EMBEDDER_URL}/embed/sparse`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ texts: [query] }),
    }),
  ]);

  if (!denseRes.ok || !sparseRes.ok) {
    return res.status(502).json({ error: { code: "EMBEDDER_ERROR", message: "embedder unavailable" } });
  }

  const { vectors: denseVectors } = (await denseRes.json()) as { vectors: number[][] };
  const { vectors: sparseVectors } = (await sparseRes.json()) as {
    vectors: { indices: number[]; values: number[] }[];
  };
  const denseVec = denseVectors[0]!;
  const sparseVec = sparseVectors[0]!;

  const filter: Record<string, unknown> = {
    must: [{ key: "workspaceId", match: { value: workspaceId } }],
  };
  if (fileIds && fileIds.length > 0) {
    (filter.must as unknown[]).push({ key: "fileId", match: { any: fileIds } });
  }

  const result = await qdrant.query(COLLECTION, {
    prefetch: [
      { query: { indices: sparseVec.indices, values: sparseVec.values }, using: "sparse", limit: topK * 3, filter },
      { query: denseVec, using: "dense", limit: topK * 3, filter },
    ],
    query: { rrf: {} },
    limit: topK,
    with_payload: true,
  });

  const rawHits = result.points.map((pt) => ({
    fileId: pt.payload?.["fileId"] as string,
    chunkIndex: pt.payload?.["chunkIndex"] as number,
    text: pt.payload?.["text"] as string,
    score: pt.score,
  }));

  const hitFileIds = [...new Set(rawHits.map((h) => h.fileId))];
  const fileDocs = await File.find({ _id: { $in: hitFileIds }, status: "committed" }, "filename").lean();
  const nameMap = new Map(fileDocs.map((f) => [String(f._id), f.filename as string]));

  const hits = rawHits
    .filter((h) => nameMap.has(h.fileId))
    .map((h) => ({ ...h, filename: nameMap.get(h.fileId)! }));

  res.json({ hits });
});

async function synthesizeAnswer(question: string, context: string): Promise<string | null> {
  if (!LLM_API_KEY) return null;
  const res = await fetch(`${LLM_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        {
          role: "system",
          content: "Answer the question using only the provided snippets. Cite snippet numbers like [1], [2].",
        },
        { role: "user", content: `Question: ${question}\n\nSnippets:\n${context}` },
      ],
    }),
  }).catch(() => null);
  if (!res?.ok) return null;
  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string } }[];
  } | null;
  return data?.choices?.[0]?.message?.content?.trim() || null;
}

app.post("/ask", async (req, res) => {
  const parsed = askRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "INVALID_INPUT", message: parsed.error.message } });
  }
  const { question, topK = DEFAULT_TOP_K, fileIds } = parsed.data;
  const workspaceId = req.user!.role === "admin" ? parsed.data.workspaceId : req.user!.workspaceId;
  const sub = await getOrCreateSubscription(req.user!.userId, workspaceId);
  const usage = await getOrCreateUsage(workspaceId);
  const plan = PLANS[(sub.planId as PlanId) in PLANS ? (sub.planId as PlanId) : "free"];
  if (sub.billingMode === "plan" && req.user!.role !== "admin" && usage.aiQueries >= plan.aiQueriesLimit) {
    return res.status(403).json({ error: { code: "QUOTA_EXCEEDED", message: "AI query quota exceeded" } });
  }
  await UsageLedger.findOneAndUpdate(
    { workspaceId, month: currentMonth() },
    { $inc: { aiQueries: 1 } },
    { upsert: true },
  );

  const [denseRes, sparseRes] = await Promise.all([
    fetch(`${EMBEDDER_URL}/embed/dense`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ texts: [question] }),
    }),
    fetch(`${EMBEDDER_URL}/embed/sparse`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ texts: [question] }),
    }),
  ]);

  if (!denseRes.ok || !sparseRes.ok) {
    return res.status(502).json({ error: { code: "EMBEDDER_ERROR", message: "embedder unavailable" } });
  }

  const { vectors: denseVectors } = (await denseRes.json()) as { vectors: number[][] };
  const { vectors: sparseVectors } = (await sparseRes.json()) as {
    vectors: { indices: number[]; values: number[] }[];
  };
  const denseVec = denseVectors[0]!;
  const sparseVec = sparseVectors[0]!;

  const filter: Record<string, unknown> = {
    must: [{ key: "workspaceId", match: { value: workspaceId } }],
  };
  if (fileIds && fileIds.length > 0) {
    (filter.must as unknown[]).push({ key: "fileId", match: { any: fileIds } });
  }

  const result = await qdrant.query(COLLECTION, {
    prefetch: [
      { query: { indices: sparseVec.indices, values: sparseVec.values }, using: "sparse", limit: topK * 3, filter },
      { query: denseVec, using: "dense", limit: topK * 3, filter },
    ],
    query: { rrf: {} },
    limit: topK,
    with_payload: true,
  });

  if (result.points.length === 0) {
    return res.json({ answer: "No relevant content found.", citations: [] });
  }

  const rawHits = result.points.map((pt) => ({
    fileId: pt.payload?.["fileId"] as string,
    chunkIndex: pt.payload?.["chunkIndex"] as number,
    text: pt.payload?.["text"] as string,
  }));

  const askFileIds = [...new Set(rawHits.map((h) => h.fileId))];
  const askFileDocs = await File.find({ _id: { $in: askFileIds }, status: "committed" }, "filename").lean();
  const askNameMap = new Map(askFileDocs.map((f) => [String(f._id), f.filename as string]));
  const liveHits = rawHits.filter((h) => askNameMap.has(h.fileId));

  if (liveHits.length === 0) {
    return res.json({ answer: "No relevant content found.", citations: [] });
  }

  const context = liveHits.map((h, i) => `[${i + 1}] (${askNameMap.get(h.fileId)!}) ${h.text}`).join("\n\n");
  const synthesized = await synthesizeAnswer(question, context);
  const answer = synthesized ?? `Based on the indexed content:\n\n${context}`;

  const citations = liveHits.map((h, i) => ({
    index: i + 1,
    fileId: h.fileId,
    filename: askNameMap.get(h.fileId)!,
    chunkIndex: h.chunkIndex,
  }));

  res.json({ answer, citations });
});

app.get("/admin/nodes/spawned", requireAdmin, (_req, res) => {
  res.json({ spawned: [...spawnedNodes.keys()] });
});

app.use((_req, res) => {
  res.status(404).json({ error: { code: "NOT_FOUND", message: "route not found" } });
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : "internal server error";
  log.error({ err }, "unhandled route error");
  res.status(500).json({ error: { code: "INTERNAL_ERROR", message } });
});

function spawnNode(nodeId: string, port: number) {
  if (process.env.NODE_ENV === "production" || process.env.IS_DOCKER) {
    log.info({ nodeId, port }, "in container environment, skipping local process spawn");
    return;
  }
  const env = {
    ...process.env,
    STORAGE_NODE_ID: nodeId,
    STORAGE_NODE_PORT: String(port),
    STORAGE_NODE_ADVERTISE_URL: `http://localhost:${port}`,
    STORAGE_NODE_DATA_DIR: `${ROOT_DIR}/data/${nodeId}`,
  };
  const child = spawn(
    "pnpm",
    ["--filter", "@dbnodesfs/storage-node", "dev"],
    { cwd: ROOT_DIR, env, stdio: "inherit", detached: false },
  );
  child.on("error", (err) => {
    log.warn({ nodeId, err: err.message }, "could not spawn storage node process");
    spawnedNodes.delete(nodeId);
  });
  child.on("exit", () => spawnedNodes.delete(nodeId));
  spawnedNodes.set(nodeId, child);
  log.info({ nodeId, port }, "spawned storage node");
}

function killNode(nodeId: string) {
  const child = spawnedNodes.get(nodeId);
  if (!child) return;
  child.kill("SIGTERM");
  spawnedNodes.delete(nodeId);
  log.info({ nodeId }, "killed storage node");
}

function scaleK8sStorageNodes(replicas: number): Promise<void> {
  const host = process.env.KUBERNETES_SERVICE_HOST;
  const port = process.env.KUBERNETES_SERVICE_PORT ?? "443";
  if (!host) return Promise.resolve();
  const saDir = "/var/run/secrets/kubernetes.io/serviceaccount";
  const token = readFileSync(`${saDir}/token`, "utf8").trim();
  const ca = readFileSync(`${saDir}/ca.crt`);
  const ns = readFileSync(`${saDir}/namespace`, "utf8").trim();
  const body = JSON.stringify({ spec: { replicas } });

  return new Promise((resolve) => {
    const req = httpsRequest(
      {
        host,
        port,
        ca,
        method: "PATCH",
        path: `/apis/apps/v1/namespaces/${ns}/statefulsets/storage-node/scale`,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/merge-patch+json",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          if ((res.statusCode ?? 500) >= 300) {
            log.warn({ status: res.statusCode, body: data, replicas }, "failed to scale k8s storage-node");
          } else {
            log.info({ replicas }, "scaled k8s storage-node statefulset");
          }
          resolve();
        });
      },
    );
    req.on("error", (err) => {
      log.warn({ err: err.message, replicas }, "k8s scale request failed");
      resolve();
    });
    req.write(body);
    req.end();
  });
}

async function reconcileNodes() {
  const settings = await getSettings();
  const desired = settings.desiredNodeCount;

  const activeNodes = await StorageNode.find({ status: { $in: ["healthy", "draining"] } }).sort({ nodeId: 1 });
  const healthyNodes = activeNodes.filter((n) => n.status === "healthy");
  const current = healthyNodes.length;

  if (process.env.KUBERNETES_SERVICE_HOST) {
    if (current < desired) {
      const draining = activeNodes.filter((n) => n.status === "draining").slice(0, desired - current);
      for (const node of draining) {
        await StorageNode.updateOne({ nodeId: node.nodeId }, { $set: { status: "healthy" } });
      }
      await scaleK8sStorageNodes(desired);
    } else if (current > desired) {
      const excess = healthyNodes.slice(desired);
      for (const node of excess) {
        await StorageNode.updateOne({ nodeId: node.nodeId }, { $set: { status: "draining" } });
        await repairQueue.add("repair-node", { nodeId: node.nodeId });
        log.info({ nodeId: node.nodeId }, "node set to draining, repair enqueued");
      }
      setTimeout(() => void scaleK8sStorageNodes(desired), 15_000);
    }
    return;
  }

  if (current < desired) {
    const activeIds = new Set(activeNodes.map((n) => n.nodeId));
    let needed = desired - current;
    for (let i = 1; needed > 0; i++) {
      const nodeId = `node-${i}`;
      if (activeIds.has(nodeId) || spawnedNodes.has(nodeId)) continue;
      spawnNode(nodeId, 5000 + i);
      needed -= 1;
    }
  } else if (current > desired) {
    const excess = healthyNodes.slice(desired);
    for (const node of excess) {
      const already = activeNodes.some((n) => n.nodeId === node.nodeId && n.status === "draining");
      if (already) continue;
      await StorageNode.updateOne({ nodeId: node.nodeId }, { $set: { status: "draining" } });
      await repairQueue.add("repair-node", { nodeId: node.nodeId });
      log.info({ nodeId: node.nodeId }, "node set to draining, repair enqueued");
    }
  }
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI ?? "mongodb://localhost:27017/dbnodesfs");
  await Promise.all([
    File.init(),
    StorageNode.init(),
    Settings.init(),
    User.init(),
    Subscription.init(),
    UsageLedger.init(),
    PaymentEvent.init(),
  ]);
  const port = Number(process.env.COORDINATOR_PORT ?? 4000);
  app.listen(port, () => log.info({ port }, "coordinator listening"));

  setTimeout(() => void reconcileNodes(), 15_000);

  const HEARTBEAT_TIMEOUT_MS = 30_000;
  setInterval(async () => {
    const cutoff = new Date(Date.now() - HEARTBEAT_TIMEOUT_MS);
    const stale = await StorageNode.find({ status: "healthy", lastHeartbeatAt: { $lt: cutoff } });
    for (const node of stale) {
      await StorageNode.updateOne({ nodeId: node.nodeId }, { $set: { status: "down" } });
      await repairQueue.add("repair-node", { nodeId: node.nodeId });
      log.warn({ nodeId: node.nodeId }, "node marked down, repair enqueued");
    }

    const drainingNodes = await StorageNode.find({ status: "draining" });
    if (drainingNodes.length > 0) {
      const settings = await getSettings();
      const healthyIds = new Set(
        (await StorageNode.find({ status: "healthy" }, "nodeId")).map((n) => n.nodeId),
      );
      for (const node of drainingNodes) {
        const affectedFiles = await File.find({ status: "committed", "chunks.nodeIds": node.nodeId }, "chunks");
        const canDrain = affectedFiles.every((file) =>
          file.chunks
            .filter((c) => c.nodeIds.includes(node.nodeId))
            .every((c) => c.nodeIds.filter((id) => id !== node.nodeId && healthyIds.has(id)).length >= settings.replicationFactor),
        );
        if (canDrain) {
          if (spawnedNodes.has(node.nodeId)) killNode(node.nodeId);
          await StorageNode.updateOne({ nodeId: node.nodeId }, { $set: { status: "down" } });
          log.info({ nodeId: node.nodeId }, "drain complete, node marked down");
        }
      }
    }

    await reconcileNodes();
  }, 10_000);
}

main().catch((err) => {
  log.error(err);
  process.exit(1);
});
