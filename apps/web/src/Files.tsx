import { useEffect, useState } from "react";
import {
  API_BASE,
  deleteFile,
  getBillingSummary,
  getFileLocations,
  getStoredToken,
  listFiles,
  rawUpload,
  type FileLocationResponse,
  type FileRecord,
} from "./api";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function Files() {
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [replicationFactor, setReplicationFactor] = useState<number | undefined>(undefined);
  const [maxRf, setMaxRf] = useState<number>(3);
  const [error, setError] = useState("");
  const [locations, setLocations] = useState<FileLocationResponse | null>(null);
  const [loadingLoc, setLoadingLoc] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const { files: list } = await listFiles();
      setFiles(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load files");
    } finally {
      setLoading(false);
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

  async function handleDownload(file: FileRecord) {
    setError("");
    try {
      const token = getStoredToken();
      const res = await fetch(`${API_BASE}/files/${encodeURIComponent(file._id)}/download`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message ?? res.statusText);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed");
    }
  }

  async function handleDelete(fileId: string) {
    setError("");
    try {
      await deleteFile(fileId);
      if (locations?.file.id === fileId) setLocations(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  async function inspectStorage(fileId: string) {
    setError("");
    setLoadingLoc(true);
    try {
      const data = await getFileLocations(fileId);
      setLocations(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load storage locations");
    } finally {
      setLoadingLoc(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 style={{ fontFamily: "var(--f-serif)", fontSize: 28, fontWeight: 400, marginBottom: 4 }}>
            My Files
          </h1>
          <p style={{ color: "var(--c-secondary)", fontSize: 14 }}>
            Upload files, download with SHA-256 verification, and inspect where each chunk is stored.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <select
            value={replicationFactor ?? ""}
            onChange={(e) => setReplicationFactor(e.target.value ? Number(e.target.value) : undefined)}
            aria-label="Replication factor"
            disabled={maxRf === 1}
            style={{
              height: 40,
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
          height: 40,
          padding: "0 18px",
          borderRadius: "var(--r-full)",
          background: "var(--c-primary)",
          color: "var(--c-neutral)",
          fontSize: 14,
          fontWeight: 500,
          cursor: uploading ? "not-allowed" : "pointer",
          opacity: uploading ? 0.6 : 1,
        }}>
          {uploading ? "Uploading..." : "+ Upload File"}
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
      </div>

      {error && (
        <div style={{
          padding: "10px 14px",
          borderRadius: "var(--r-md)",
          background: "rgba(192,57,43,0.08)",
          color: "var(--c-error)",
          fontSize: 13,
        }}>
          {error}
        </div>
      )}

      <div style={{
        background: "var(--c-surface)",
        border: "1px solid var(--c-border)",
        borderRadius: "var(--r-lg)",
        overflow: "hidden",
      }}>
        {loading ? (
          <p style={{ padding: 24, color: "var(--c-secondary)", fontSize: 14 }}>Loading files...</p>
        ) : files.length === 0 ? (
          <p style={{ padding: 24, color: "var(--c-secondary)", fontSize: 14 }}>
            No files yet. Click "+ Upload File" to store your first file.
          </p>
        ) : (
          <div className="table-scroll">
          <table style={{ width: "100%", minWidth: 640, borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr style={{ borderBottom: "1px solid var(--c-border)", textAlign: "left", color: "var(--c-secondary)", fontSize: 12 }}>
                <th style={{ padding: "12px 16px", fontWeight: 500 }}>Name</th>
                <th style={{ padding: "12px 16px", fontWeight: 500 }}>Size</th>
                <th style={{ padding: "12px 16px", fontWeight: 500 }}>Chunks</th>
                <th style={{ padding: "12px 16px", fontWeight: 500 }}>AI Index</th>
                <th style={{ padding: "12px 16px", fontWeight: 500, textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {files.map((f) => (
                <tr key={f._id} style={{ borderBottom: "1px solid var(--c-border)" }}>
                  <td style={{ padding: "12px 16px" }}>
                    <div style={{ fontWeight: 500 }}>{f.filename}</div>
                    <div style={{ fontSize: 12, color: "var(--c-secondary)" }}>{f.mime}</div>
                  </td>
                  <td style={{ padding: "12px 16px", fontFamily: "var(--f-mono)", fontSize: 13 }}>
                    {formatBytes(f.size)}
                  </td>
                  <td style={{ padding: "12px 16px", fontFamily: "var(--f-mono)", fontSize: 13 }}>
                    {f.chunks?.length ?? 0}
                  </td>
                  <td style={{ padding: "12px 16px" }}>
                    <span style={{
                      fontSize: 12,
                      padding: "2px 8px",
                      borderRadius: "var(--r-full)",
                      border: "1px solid var(--c-border)",
                      background: f.indexStatus === "indexed" ? "rgba(15,15,14,0.06)" : "var(--c-neutral)",
                    }}>
                      {f.indexStatus}
                    </span>
                  </td>
                  <td style={{ padding: "12px 16px", textAlign: "right" }}>
                    <div style={{ display: "inline-flex", gap: 8 }}>
                      <button onClick={() => void inspectStorage(f._id)} style={actionBtn}>
                        Where it&apos;s stored
                      </button>
                      <button onClick={() => void handleDownload(f)} style={actionBtn}>
                        Download
                      </button>
                      <button
                        onClick={() => void handleDelete(f._id)}
                        style={{ ...actionBtn, color: "var(--c-error)" }}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {loadingLoc && (
        <div style={{ fontSize: 13, color: "var(--c-secondary)" }}>Loading chunk locations...</div>
      )}

      {locations && (
        <div style={{
          background: "var(--c-surface)",
          border: "1px solid var(--c-border)",
          borderRadius: "var(--r-lg)",
          padding: 24,
        }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <h2 style={{ fontSize: 17, fontWeight: 600, marginBottom: 4, overflowWrap: "anywhere" }}>
                Storage Map — {locations.file.filename}
              </h2>
              <p style={{ fontSize: 12, color: "var(--c-secondary)", fontFamily: "var(--f-mono)", overflowWrap: "anywhere" }}>
                SHA-256: {locations.file.sha256.slice(0, 16)}... · Target replication: {locations.replicationFactor}x
              </p>
            </div>
            <button onClick={() => setLocations(null)} style={{ ...actionBtn, flexShrink: 0 }}>
              Close
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {locations.file.chunks.map((chunk) => {
              const healthyCount = chunk.nodeIds.filter(
                (id) => locations.nodes[id]?.status === "healthy",
              ).length;
              return (
                <div
                  key={chunk.index}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 12,
                    padding: "12px 14px",
                    borderRadius: "var(--r-md)",
                    background: "var(--c-neutral)",
                    border: "1px solid var(--c-border)",
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      Chunk #{chunk.index}{" "}
                      <span style={{ fontWeight: 400, color: "var(--c-secondary)" }}>
                        ({formatBytes(chunk.size)})
                      </span>
                    </div>
                    <div style={{ fontSize: 12, fontFamily: "var(--f-mono)", color: "var(--c-secondary)" }}>
                      {chunk.sha256.slice(0, 20)}... · {healthyCount}/{locations.replicationFactor} healthy
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {chunk.nodeIds.map((nodeId) => {
                      const status = locations.nodes[nodeId]?.status ?? "down";
                      const color =
                        status === "healthy"
                          ? "var(--c-primary)"
                          : status === "draining"
                            ? "var(--c-tertiary)"
                            : "var(--c-error)";
                      return (
                        <span
                          key={nodeId}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            padding: "4px 10px",
                            borderRadius: "var(--r-full)",
                            background: "var(--c-surface)",
                            border: "1px solid var(--c-border)",
                            fontSize: 12,
                            fontFamily: "var(--f-mono)",
                            color,
                          }}
                        >
                          <span style={{ width: 6, height: 6, borderRadius: "var(--r-full)", background: color }} />
                          {nodeId} ({status})
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

const actionBtn: React.CSSProperties = {
  padding: "5px 10px",
  borderRadius: "var(--r-full)",
  border: "1px solid var(--c-border)",
  background: "var(--c-surface)",
  color: "var(--c-primary)",
  fontSize: 12,
  fontWeight: 500,
  cursor: "pointer",
};
