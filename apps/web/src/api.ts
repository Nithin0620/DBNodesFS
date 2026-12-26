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

export async function rawUpload(
  file: File,
  workspaceId?: string,
  replicationFactor?: number,
): Promise<FileRecord> {
  const headers: Record<string, string> = { "content-type": "application/octet-stream" };
  const token = getStoredToken();
  if (token) headers.authorization = `Bearer ${token}`;

  const params = new URLSearchParams({
    filename: file.name,
    mime: file.type || "application/octet-stream",
  });
  if (workspaceId) params.set("workspaceId", workspaceId);
  if (replicationFactor) params.set("replicationFactor", String(replicationFactor));

  const res = await fetch(`${API_BASE}/files?${params}`, {
    method: "POST",
    headers,
    body: file,
  });

  const payload = await res.json().catch(() => null);
  if (res.status === 401) {
    clearStoredAuth();
    unauthorizedHandler?.();
  }
  if (!res.ok) {
    const message = payload?.error?.message ?? res.statusText;
    throw new Error(message);
  }
  return (payload as { file: FileRecord }).file;
}
