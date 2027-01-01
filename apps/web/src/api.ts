export interface Health {
  status: string;
  mongo: boolean;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  picture: string;
  role: "user" | "admin";
  workspaceId: string;
}

export interface ChunkRef {
  index: number;
  sha256: string;
  size: number;
  nodeIds: string[];
}

export interface FileRecord {
  _id: string;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
  status: string;
  indexStatus: string;
  chunks: ChunkRef[];
  createdAt: string;
}

export interface FileLocationResponse {
  file: {
    id: string;
    filename: string;
    size: number;
    sha256: string;
    chunks: ChunkRef[];
  };
  replicationFactor: number;
  nodes: Record<string, { status: "healthy" | "draining" | "down"; lastHeartbeatAt: string }>;
}

export interface SearchHit {
  fileId: string;
  filename: string;
  chunkIndex: number;
  text: string;
  score: number;
}

export interface Citation {
  index: number;
  fileId: string;
  filename: string;
  chunkIndex: number;
  text?: string;
}

export interface ChatMessage {
  _id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
  createdAt: string;
}

export interface ChatSessionSummary {
  _id: string;
  title: string;
  fileIds: string[];
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatSession {
  _id: string;
  title: string;
  fileIds: string[];
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface PlanInfo {
  id: "free" | "pro" | "scale";
  name: string;
  priceMonthlyUsd: number;
  maxReplicationFactor: number;
  storageQuotaBytes: number;
  aiQueriesLimit: number;
}

export interface BillingSummary {
  subscription: {
    billingMode: "plan" | "payg";
    planId: "free" | "pro" | "scale";
    status: "active" | "past_due";
    updatedAt: string;
  };
  plan: PlanInfo;
  usage: {
    month: string;
    logicalBytes: number;
    replicatedBytes: number;
    downloadBytes: number;
    aiQueries: number;
  };
  estimatedBillUsd: number;
  plans: Record<"free" | "pro" | "scale", PlanInfo>;
  paygRates: {
    perReplicatedGbUsd: number;
    perDownloadGbUsd: number;
    perAiQueryUsd: number;
  };
}

export interface PaymentEventRecord {
  _id: string;
  email: string;
  billingMode: "plan" | "payg";
  planId: string;
  amountUsd: number;
  status: string;
  createdAt: string;
}

export interface AdminBillingOverview {
  month: string;
  mrrUsd: number;
  paygAccruedUsd: number;
  planCounts: { free: number; pro: number; scale: number; payg: number };
  totalReplicatedBytes: number;
  totalLogicalBytes: number;
  recentEvents: PaymentEventRecord[];
}

export interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  role: "user" | "admin";
  workspaceId: string;
  billingMode: "plan" | "payg";
  planId: "free" | "pro" | "scale";
  status: "active" | "past_due";
  logicalBytes: number;
  replicatedBytes: number;
  aiQueries: number;
  estimatedBillUsd: number;
}

export const API_BASE = import.meta.env.VITE_API_URL
  ? import.meta.env.VITE_API_URL.replace(/\/+$/, "")
  : "/api";

const TOKEN_KEY = "dbnodesfs_token";
const USER_KEY = "dbnodesfs_user";

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function getStoredUser(): AuthUser | null {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function setStoredAuth(token: string, user: AuthUser) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearStoredAuth() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

let unauthorizedHandler: (() => void) | null = null;
export function onUnauthorized(handler: () => void) {
  unauthorizedHandler = handler;
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const token = getStoredToken();
  if (token) headers.authorization = `Bearer ${token}`;

  const init: RequestInit = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch(`${API_BASE}${path}`, init);

  const payload = await res.json().catch(() => null);
  if (res.status === 401 && path !== "/auth/google") {
    clearStoredAuth();
    unauthorizedHandler?.();
  }
  if (!res.ok) {
    const message = payload?.error?.message ?? res.statusText;
    throw new Error(message);
  }
  return payload as T;
}

export async function checkHealth(timeoutMs = 5000): Promise<Health | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}/health`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as Health | null;
    return data?.status === "ok" ? data : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function loginWithGoogle(credential: string): Promise<{ token: string; user: AuthUser }> {
  return api<{ token: string; user: AuthUser }>("/auth/google", "POST", { credential });
}

export async function getMe(): Promise<{ user: AuthUser }> {
  return api<{ user: AuthUser }>("/auth/me");
}

export async function listFiles(workspaceId?: string): Promise<{ files: FileRecord[] }> {
  const q = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
  return api<{ files: FileRecord[] }>(`/files${q}`);
}

export async function getFileLocations(fileId: string): Promise<FileLocationResponse> {
  return api<FileLocationResponse>(`/files/${encodeURIComponent(fileId)}/locations`);
}

export async function deleteFile(fileId: string): Promise<void> {
  await api(`/files/${encodeURIComponent(fileId)}`, "DELETE");
}

export async function listChatSessions(): Promise<{ sessions: ChatSessionSummary[] }> {
  return api<{ sessions: ChatSessionSummary[] }>("/chat/sessions");
}

export async function createChatSession(body?: {
  title?: string;
  fileIds?: string[];
}): Promise<{ session: ChatSession }> {
  return api<{ session: ChatSession }>("/chat/sessions", "POST", body ?? {});
}

export async function getChatSession(id: string): Promise<{ session: ChatSession }> {
  return api<{ session: ChatSession }>(`/chat/sessions/${encodeURIComponent(id)}`);
}

export async function updateChatSession(
  id: string,
  body: { title?: string; fileIds?: string[] },
): Promise<{ session: ChatSession }> {
  return api<{ session: ChatSession }>(`/chat/sessions/${encodeURIComponent(id)}`, "PATCH", body);
}

export async function deleteChatSession(id: string): Promise<void> {
  await api(`/chat/sessions/${encodeURIComponent(id)}`, "DELETE");
}

export async function streamChatMessage(
  id: string,
  body: { content: string; fileIds?: string[]; topK?: number },
  handlers: {
    onDelta: (text: string) => void;
    onCitations?: (citations: Citation[]) => void;
  },
): Promise<{ session: ChatSession; userMessage: ChatMessage; assistantMessage: ChatMessage }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  const token = getStoredToken();
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}/chat/sessions/${encodeURIComponent(id)}/messages?stream=1`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (res.status === 401) {
    clearStoredAuth();
    unauthorizedHandler?.();
  }
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw new Error(payload?.error?.message ?? res.statusText);
  }
  if (!res.body) {
    throw new Error("Streaming response unavailable");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let donePayload: { session: ChatSession; userMessage: ChatMessage; assistantMessage: ChatMessage } | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length === 0) continue;
      const parsed = JSON.parse(dataLines.join("\n"));
      if (eventName === "citations") {
        handlers.onCitations?.((parsed as { citations: Citation[] }).citations);
      } else if (eventName === "delta") {
        handlers.onDelta((parsed as { text: string }).text);
      } else if (eventName === "error") {
        throw new Error((parsed as { message?: string }).message ?? "Streaming failed");
      } else if (eventName === "done") {
        donePayload = parsed as { session: ChatSession; userMessage: ChatMessage; assistantMessage: ChatMessage };
      }
    }
  }

  if (!donePayload) {
    throw new Error("Stream ended unexpectedly");
  }
  return donePayload;
}

export async function getBillingSummary(): Promise<BillingSummary> {
  return api<BillingSummary>("/billing/summary");
}

export async function checkoutBilling(
  billingMode: "plan" | "payg",
  planId?: "free" | "pro" | "scale",
): Promise<void> {
  await api("/billing/checkout", "POST", { billingMode, ...(planId ? { planId } : {}) });
}

export async function getAdminBillingOverview(): Promise<AdminBillingOverview> {
  return api<AdminBillingOverview>("/admin/billing/overview");
}

export async function getAdminUsers(): Promise<{ users: AdminUserRow[] }> {
  return api<{ users: AdminUserRow[] }>("/admin/users");
}

export async function updateAdminUserSubscription(
  userId: string,
  body: { billingMode?: "plan" | "payg"; planId?: "free" | "pro" | "scale"; status?: "active" | "past_due" },
): Promise<void> {
  await api(`/admin/users/${encodeURIComponent(userId)}/subscription`, "PATCH", body);
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries = 4,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.status < 500 || attempt === maxRetries) {
        return res;
      }
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries) throw err;
    }
    await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
  }
  throw lastError instanceof Error ? lastError : new Error("network error");
}

async function fileSha256Hex(file: File): Promise<string | undefined> {
  if (!globalThis.crypto?.subtle) return undefined;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function makeIdempotencyKey(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export async function rawUpload(
  file: File,
  workspaceId?: string,
  replicationFactor?: number,
): Promise<FileRecord> {
  const token = getStoredToken();
  const authHeaders: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const idempotencyKey = makeIdempotencyKey();
  const sha256 = await fileSha256Hex(file);

  const initRes = await fetchWithRetry(`${API_BASE}/uploads/init`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders },
    body: JSON.stringify({
      filename: file.name,
      mime: file.type || "application/octet-stream",
      size: file.size,
      idempotencyKey,
      ...(workspaceId ? { workspaceId } : {}),
      ...(replicationFactor ? { replicationFactor } : {}),
      ...(sha256 ? { sha256 } : {}),
    }),
  });
  const initPayload = await initRes.json().catch(() => null);
  if (initRes.status === 401) {
    clearStoredAuth();
    unauthorizedHandler?.();
  }
  if (!initRes.ok) {
    throw new Error(initPayload?.error?.message ?? initRes.statusText);
  }

  const initData = initPayload as {
    uploadId: string;
    status: string;
    chunkSizeBytes: number;
    totalChunks: number;
    uploadedChunks: number[];
    file?: FileRecord;
  };
  if (initData.status === "committed" && initData.file) {
    return initData.file;
  }

  const done = new Set<number>(initData.uploadedChunks);
  for (let index = 0; index < initData.totalChunks; index++) {
    if (done.has(index)) continue;
    const slice = file.slice(index * initData.chunkSizeBytes, (index + 1) * initData.chunkSizeBytes);
    const chunkRes = await fetchWithRetry(`${API_BASE}/uploads/${encodeURIComponent(initData.uploadId)}/chunks/${index}`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", ...authHeaders },
      body: slice,
    });
    const chunkPayload = await chunkRes.json().catch(() => null);
    if (chunkRes.status === 401) {
      clearStoredAuth();
      unauthorizedHandler?.();
    }
    if (!chunkRes.ok) {
      throw new Error(chunkPayload?.error?.message ?? chunkRes.statusText);
    }
  }

  const completeRes = await fetchWithRetry(`${API_BASE}/uploads/${encodeURIComponent(initData.uploadId)}/complete`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders },
    body: JSON.stringify(sha256 ? { sha256 } : {}),
  });
  const completePayload = await completeRes.json().catch(() => null);
  if (completeRes.status === 401) {
    clearStoredAuth();
    unauthorizedHandler?.();
  }
  if (!completeRes.ok) {
    throw new Error(completePayload?.error?.message ?? completeRes.statusText);
  }
  return (completePayload as { file: FileRecord }).file;
}
