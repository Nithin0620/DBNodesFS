import { DEFAULT_CHUNK_SIZE_BYTES, DEFAULT_DESIRED_NODE_COUNT, DEFAULT_REPLICATION_FACTOR } from "@dbnodesfs/shared";
import mongoose, { Schema } from "mongoose";

const chunkSchema = new Schema(
  {
    index: { type: Number, required: true },
    sha256: { type: String, required: true },
    size: { type: Number, required: true },
    nodeIds: { type: [String], required: true },
  },
  { _id: false },
);

const fileSchema = new Schema({
  workspaceId: { type: String, required: true, index: true },
  ownerId: { type: String, required: true },
  filename: { type: String, required: true },
  mime: { type: String, required: true },
  size: { type: Number, required: true },
  sha256: { type: String, default: "" },
  status: {
    type: String,
    enum: ["uploading", "committed", "deleted"],
    default: "uploading",
  },
  indexStatus: {
    type: String,
    enum: ["pending", "extracting", "indexing", "indexed", "skipped", "failed"],
    default: "pending",
  },
  idempotencyKey: { type: String },
  uploadExpiresAt: { type: Date },
  replicationFactor: { type: Number },
  chunkSizeBytes: { type: Number },
  totalChunks: { type: Number },
  chunks: { type: [chunkSchema], default: [] },
  createdAt: { type: Date, default: Date.now },
});
fileSchema.index(
  { workspaceId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $exists: true, $type: "string" } } },
);
fileSchema.index({ status: 1, uploadExpiresAt: 1 });

const storageNodeSchema = new Schema({
  nodeId: { type: String, required: true, unique: true },
  advertiseUrl: { type: String, required: true },
  status: { type: String, enum: ["healthy", "down", "draining"], default: "healthy" },
  usedBytes: { type: Number, default: 0 },
  freeBytes: { type: Number, default: 0 },
  chunkCount: { type: Number, default: 0 },
  lastHeartbeatAt: { type: Date, default: Date.now },
});

const settingsSchema = new Schema({
  key: { type: String, required: true, unique: true, default: "cluster" },
  replicationFactor: { type: Number, default: DEFAULT_REPLICATION_FACTOR },
  chunkSizeBytes: { type: Number, default: DEFAULT_CHUNK_SIZE_BYTES },
  desiredNodeCount: { type: Number, default: DEFAULT_DESIRED_NODE_COUNT },
  updatedAt: { type: Date, default: Date.now },
});

const textChunkSchema = new Schema({
  fileId: { type: Schema.Types.ObjectId, required: true, index: true },
  workspaceId: { type: String, required: true, index: true },
  chunkIndex: { type: Number, required: true },
  text: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
});

const userSchema = new Schema({
  googleSub: { type: String, required: true, unique: true },
  email: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  picture: { type: String, default: "" },
  role: { type: String, enum: ["user", "admin"], default: "user" },
  workspaceId: { type: String, required: true, index: true },
  createdAt: { type: Date, default: Date.now },
});

const subscriptionSchema = new Schema({
  userId: { type: String, required: true, unique: true },
  workspaceId: { type: String, required: true, index: true },
  billingMode: { type: String, enum: ["plan", "payg"], default: "plan" },
  planId: { type: String, enum: ["free", "pro", "scale"], default: "free" },
  status: { type: String, enum: ["active", "past_due"], default: "active" },
  updatedAt: { type: Date, default: Date.now },
});

const usageLedgerSchema = new Schema({
  workspaceId: { type: String, required: true },
  month: { type: String, required: true },
  logicalBytes: { type: Number, default: 0 },
  replicatedBytes: { type: Number, default: 0 },
  downloadBytes: { type: Number, default: 0 },
  aiQueries: { type: Number, default: 0 },
});
usageLedgerSchema.index({ workspaceId: 1, month: 1 }, { unique: true });

const paymentEventSchema = new Schema({
  userId: { type: String, required: true },
  workspaceId: { type: String, required: true },
  email: { type: String, required: true },
  billingMode: { type: String, enum: ["plan", "payg"], required: true },
  planId: { type: String, required: true },
  amountUsd: { type: Number, required: true },
  status: { type: String, enum: ["succeeded", "failed"], default: "succeeded" },
  createdAt: { type: Date, default: Date.now },
});

const chatCitationSchema = new Schema(
  {
    index: { type: Number, required: true },
    fileId: { type: String, required: true },
    filename: { type: String, required: true },
    chunkIndex: { type: Number, required: true },
    text: { type: String, default: "" },
  },
  { _id: false },
);

const chatMessageSchema = new Schema({
  role: { type: String, enum: ["user", "assistant"], required: true },
  content: { type: String, required: true },
  citations: { type: [chatCitationSchema], default: [] },
  createdAt: { type: Date, default: Date.now },
});

const chatSessionSchema = new Schema({
  userId: { type: String, required: true, index: true },
  workspaceId: { type: String, required: true, index: true },
  title: { type: String, default: "New chat" },
  fileIds: { type: [String], default: [] },
  messages: { type: [chatMessageSchema], default: [] },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
chatSessionSchema.index({ userId: 1, workspaceId: 1, updatedAt: -1 });

export const File = mongoose.model("File", fileSchema);
export const StorageNode = mongoose.model("StorageNode", storageNodeSchema);
export const Settings = mongoose.model("Settings", settingsSchema);
export const TextChunk = mongoose.model("TextChunk", textChunkSchema);
export const User = mongoose.model("User", userSchema);
export const Subscription = mongoose.model("Subscription", subscriptionSchema);
export const UsageLedger = mongoose.model("UsageLedger", usageLedgerSchema);
export const PaymentEvent = mongoose.model("PaymentEvent", paymentEventSchema);
export const ChatSession = mongoose.model("ChatSession", chatSessionSchema);
