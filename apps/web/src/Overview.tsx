import { useEffect, useState } from "react";
import { getBillingSummary, listFiles, rawUpload, type AuthUser, type FileRecord, type Health } from "./api";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function Overview({
  user,
  health,
  onOpenFiles,
}: {
  user: AuthUser;
  health: Health | null;
  onOpenFiles: () => void;
}) {
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [uploading, setUploading] = useState(false);
  const [replicationFactor, setReplicationFactor] = useState<number | undefined>(undefined);
  const [maxRf, setMaxRf] = useState<number>(3);
  const [error, setError] = useState("");

  async function load() {
    try {
      const { files: list } = await listFiles();
      setFiles(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load files");
    }
  }

  useEffect(() => {
    void load();
    getBillingSummary()
      .then((b) => {
        const cap = b.subscription.billingMode === "payg" ? 5 : b.plan.maxReplicationFactor;
        setMaxRf(cap);
        if (cap === 1) setReplicationFactor(1);
      })
      .catch(() => {});
  }, []);

  async function handleUpload(file: File | undefined) {
    if (!file) return;
    setError("");
    setUploading(true);
    try {
      await rawUpload(file, undefined, replicationFactor);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const totalChunks = files.reduce((sum, f) => sum + (f.chunks?.length ?? 0), 0);
  const indexedCount = files.filter((f) => f.indexStatus === "indexed").length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <h1 style={{ fontFamily: "var(--f-serif)", fontSize: 28, fontWeight: 400, marginBottom: 6 }}>
          Overview
        </h1>
        <p style={{ color: "var(--c-secondary)", fontSize: 14 }}>
          Workspace <code style={{ fontFamily: "var(--f-mono)" }}>{user.workspaceId}</code>
          {" · "}
          Coordinator {health?.status === "ok" ? "online" : "offline"}
          {health ? (health.mongo ? " · MongoDB connected" : " · MongoDB disconnected") : ""}
        </p>
      </div>

      <div style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(min(150px, 100%), 1fr))",
        gap: 16,
      }}>
        <StatCard label="Files" value={String(files.length)} />
        <StatCard label="Logical Size" value={formatBytes(totalBytes)} />
        <StatCard label="Total Chunks" value={String(totalChunks)} />
        <StatCard label="AI Indexed" value={`${indexedCount} / ${files.length}`} />
      </div>

      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void handleUpload(e.dataTransfer.files[0]);
        }}
        style={{
          background: "var(--c-surface)",
          border: "1px dashed var(--c-border)",
          borderRadius: "var(--r-lg)",
          padding: 28,
          textAlign: "center",
        }}
      >
        <p style={{ fontSize: 15, fontWeight: 500, marginBottom: 6 }}>
          {uploading ? "Uploading and replicating chunks..." : "Quick Upload"}
        </p>
        <p style={{ fontSize: 13, color: "var(--c-secondary)", marginBottom: 16 }}>
          Drag and drop a file here, or pick one from your computer (max 50 MB).
        </p>
        <div style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", flexWrap: "wrap", gap: 10 }}>
          <select
            value={replicationFactor ?? ""}
            onChange={(e) => setReplicationFactor(e.target.value ? Number(e.target.value) : undefined)}
            aria-label="Replication factor"
            disabled={maxRf === 1}
            style={{
              height: 38,
              padding: "0 12px",
              borderRadius: "var(--r-md)",
              border: "1px solid var(--c-border)",
              background: "var(--c-surface)",
              fontSize: 13,
              fontFamily: "var(--f-mono)",
            }}
          >
            {maxRf > 1 && <option value="">Auto replication</option>}
            {Array.from({ length: maxRf }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}x ({n} {n === 1 ? "node" : "nodes"})
              </option>
            ))}
          </select>
          <label style={{
          display: "inline-flex",
          alignItems: "center",
          height: 38,
          padding: "0 18px",
          borderRadius: "var(--r-full)",
          background: "var(--c-primary)",
          color: "var(--c-neutral)",
          fontSize: 14,
          fontWeight: 500,
          cursor: uploading ? "not-allowed" : "pointer",
          opacity: uploading ? 0.6 : 1,
        }}>
          {uploading ? "Uploading..." : "Choose file"}
          <input
            type="file"
            disabled={uploading}
            style={{ display: "none" }}
            onChange={(e) => {
              void handleUpload(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
        </div>
        {error && <p style={{ color: "var(--c-error)", fontSize: 13, marginTop: 12 }}>{error}</p>}
      </div>

      <div style={{
        background: "var(--c-surface)",
        border: "1px solid var(--c-border)",
        borderRadius: "var(--r-lg)",
        padding: 24,
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>Recent Files</h2>
          <button
            onClick={onOpenFiles}
            style={{
              background: "transparent",
              border: "none",
              color: "var(--c-tertiary)",
              fontSize: 13,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            View all →
          </button>
        </div>

        {files.length === 0 ? (
          <p style={{ color: "var(--c-secondary)", fontSize: 14 }}>
            No files uploaded yet. Upload a file above to see chunk replication in action.
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {files.slice(0, 5).map((f) => (
              <div
                key={f._id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "10px 12px",
                  borderRadius: "var(--r-md)",
                  background: "var(--c-neutral)",
                  fontSize: 14,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {f.filename}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--c-secondary)" }}>
                    {formatBytes(f.size)} · {f.chunks?.length ?? 0} chunks · {f.indexStatus}
                  </div>
                </div>
                <span style={{ fontSize: 12, color: "var(--c-secondary)", flexShrink: 0, whiteSpace: "nowrap" }}>
                  {new Date(f.createdAt).toLocaleDateString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div style={{
      background: "var(--c-surface)",
      border: "1px solid var(--c-border)",
      borderRadius: "var(--r-lg)",
      padding: 20,
    }}>
      <div style={{ fontSize: 12, color: "var(--c-secondary)", marginBottom: 6 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 600, fontFamily: "var(--f-mono)" }}>{value}</div>
    </div>
  );
}
