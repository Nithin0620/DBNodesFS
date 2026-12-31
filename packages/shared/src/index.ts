import { z } from "zod";

export type NodeStatus = "healthy" | "down" | "draining";
export type FileStatus = "uploading" | "committed" | "deleted";
export type UserRole = "user" | "admin";
export type BillingMode = "plan" | "payg";
export type PlanId = "free" | "pro" | "scale";

export interface PlanDefinition {
  id: PlanId;
  name: string;
  priceMonthlyUsd: number;
  maxReplicationFactor: number;
  storageQuotaBytes: number;
  aiQueriesLimit: number;
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    id: "free",
    name: "Starter",
    priceMonthlyUsd: 0,
    maxReplicationFactor: 1,
    storageQuotaBytes: 100 * 1024 * 1024,
    aiQueriesLimit: 50,
  },
  pro: {
    id: "pro",
    name: "Pro",
    priceMonthlyUsd: 12,
    maxReplicationFactor: 3,
    storageQuotaBytes: 5 * 1024 * 1024 * 1024,
    aiQueriesLimit: 1000,
  },
  scale: {
    id: "scale",
    name: "Cluster Scale",
    priceMonthlyUsd: 39,
    maxReplicationFactor: 5,
    storageQuotaBytes: 50 * 1024 * 1024 * 1024,
    aiQueriesLimit: 100000,
  },
};

export const PAYG_RATES = {
  perReplicatedGbUsd: 0.05,
  perDownloadGbUsd: 0.02,
  perAiQueryUsd: 0.002,
} as const;

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  picture: string;
  role: UserRole;
  workspaceId: string;
  createdAt: string;
}
export type IndexStatus =
  | "pending"
  | "extracting"
  | "indexing"
  | "indexed"
  | "skipped"
  | "failed";

export interface ChunkRef {
  index: number;
  sha256: string;
  size: number;
  nodeIds: string[];
}

export interface FileRecord {
  id: string;
  workspaceId: string;
  ownerId: string;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
  status: FileStatus;
  indexStatus: IndexStatus;
  chunks: ChunkRef[];
  createdAt: string;
}

export interface StorageNodeRecord {
  nodeId: string;
  advertiseUrl: string;
  status: NodeStatus;
  usedBytes: number;
  freeBytes: number;
  chunkCount: number;
  lastHeartbeatAt: string;
}

export interface SearchHit {
  fileId: string;
  filename: string;
  chunkIndex: number;
  score: number;
  text: string;
}

export interface Citation {
  index?: number;
  fileId: string;
  filename: string;
  chunkIndex: number;
  text?: string;
}

export interface IndexJobData {
  fileId: string;
  workspaceId: string;
}

export const DEFAULT_CHUNK_SIZE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_REPLICATION_FACTOR = 3;
export const DEFAULT_DESIRED_NODE_COUNT = 3;
export const DEFAULT_TOP_K = 8;

export const QUEUE_INDEX = "index";
export const QUEUE_REPAIR = "repair";
export const QUEUE_GC = "gc";

export const QDRANT_VECTORS = { dense: "dense", sparse: "sparse" } as const;

export const TEXT_MIME_ALLOWLIST = [
  "text/plain",
  "text/markdown",
  "application/json",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

export const heartbeatSchema = z.object({
  nodeId: z.string().min(1),
  advertiseUrl: z.string().url(),
  usedBytes: z.number().int().nonnegative(),
  freeBytes: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
});

export const settingsUpdateSchema = z.object({
  replicationFactor: z.number().int().min(1),
  chunkSizeBytes: z.number().int().min(1024).max(8 * 1024 * 1024),
  desiredNodeCount: z.number().int().min(1).max(20),
});

export const nodeStatusUpdateSchema = z.object({
  status: z.enum(["healthy", "draining"]),
});

export const uploadMetaSchema = z.object({
  filename: z.string().min(1).max(512),
  mime: z.string().min(1).max(255),
  size: z.number().int().nonnegative(),
  workspaceId: z.string().min(1),
  replicationFactor: z.number().int().min(1).max(20).optional(),
});

export const searchRequestSchema = z.object({
  workspaceId: z.string().min(1),
  query: z.string().min(1).max(4000),
  topK: z.number().int().min(1).max(50).optional(),
  fileIds: z.array(z.string().min(1)).max(200).optional(),
});

export const askRequestSchema = searchRequestSchema.extend({
  question: z.string().min(1).max(4000),
});

export const chatSessionCreateSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  fileIds: z.array(z.string().min(1)).max(200).optional(),
});

export const chatSessionUpdateSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  fileIds: z.array(z.string().min(1)).max(200).optional(),
});

export const chatMessageCreateSchema = z.object({
  content: z.string().trim().min(1).max(4000),
  topK: z.number().int().min(1).max(50).optional(),
  fileIds: z.array(z.string().min(1)).max(200).optional(),
});

export const googleAuthSchema = z.object({
  credential: z.string().min(1),
});

export const billingSelectSchema = z.object({
  billingMode: z.enum(["plan", "payg"]),
  planId: z.enum(["free", "pro", "scale"]).optional(),
});

export const adminSubscriptionUpdateSchema = z.object({
  billingMode: z.enum(["plan", "payg"]).optional(),
  planId: z.enum(["free", "pro", "scale"]).optional(),
  status: z.enum(["active", "past_due"]).optional(),
});

export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const uploadInitSchema = z.object({
  filename: z.string().min(1).max(512),
  mime: z.string().min(1).max(255),
  size: z.number().int().nonnegative(),
  workspaceId: z.string().min(1).optional(),
  replicationFactor: z.number().int().min(1).max(20).optional(),
  idempotencyKey: z.string().min(1).max(255),
  sha256: sha256Schema.optional(),
});

export const uploadCompleteSchema = z.object({
  sha256: sha256Schema.optional(),
});

export type HeartbeatInput = z.infer<typeof heartbeatSchema>;
export type SettingsUpdateInput = z.infer<typeof settingsUpdateSchema>;
export type NodeStatusUpdateInput = z.infer<typeof nodeStatusUpdateSchema>;
export type UploadMetaInput = z.infer<typeof uploadMetaSchema>;
export type UploadInitInput = z.infer<typeof uploadInitSchema>;
export type UploadCompleteInput = z.infer<typeof uploadCompleteSchema>;
export type SearchRequestInput = z.infer<typeof searchRequestSchema>;
export type AskRequestInput = z.infer<typeof askRequestSchema>;
