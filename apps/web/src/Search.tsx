import { useEffect, useState, type FormEvent } from "react";
import Chat from "./Chat";
import { api, listFiles, type AuthUser, type FileRecord, type SearchHit } from "./api";

export default function Search({ user }: { user: AuthUser }) {
  const [mode, setMode] = useState<"chat" | "search">("chat");
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    listFiles()
      .then(({ files: list }) => setFiles(list.filter((f) => f.indexStatus === "indexed")))
      .catch(() => {});
  }, []);

  function toggleFile(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setError("");
    setLoading(true);
    try {
      const body = {
        workspaceId: user.workspaceId,
        query,
        ...(selectedIds.length > 0 ? { fileIds: selectedIds } : {}),
      };
      const res = await api<{ hits: SearchHit[] }>("/search", "POST", body);
      setHits(res.hits);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontFamily: "var(--f-serif)", fontSize: 28, fontWeight: 400, marginBottom: 4 }}>
            Search &amp; Ask AI
          </h1>
          <p style={{ color: "var(--c-secondary)", fontSize: 14 }}>
            {mode === "chat"
              ? "Multi-turn RAG chat grounded in your indexed workspace files."
              : "Hybrid dense + sparse vector search across your indexed workspace files."}
          </p>
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          {(["chat", "search"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              style={{
                padding: "7px 14px",
                borderRadius: "var(--r-full)",
                border: "1px solid var(--c-border)",
                background: mode === m ? "var(--c-primary)" : "var(--c-surface)",
                color: mode === m ? "var(--c-surface)" : "var(--c-primary)",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              {m === "chat" ? "AI Chat" : "Hybrid Search"}
            </button>
          ))}
        </div>
      </div>

      {mode === "chat" ? (
        <Chat files={files} />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <form onSubmit={submit} style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search your documents..."
              style={{
                flex: "1 1 200px",
                minWidth: 0,
                height: 42,
                padding: "0 16px",
                borderRadius: "var(--r-full)",
                border: "1px solid var(--c-border)",
                background: "var(--c-surface)",
                fontSize: 14,
                outline: "none",
              }}
            />
            <button
              type="submit"
              disabled={loading}
              style={{
                height: 42,
                padding: "0 20px",
                borderRadius: "var(--r-full)",
                border: "none",
                background: "var(--c-primary)",
                color: "var(--c-surface)",
                fontSize: 14,
                fontWeight: 500,
                cursor: loading ? "not-allowed" : "pointer",
              }}
            >
              {loading ? "Running..." : "Search"}
            </button>
          </form>

          {files.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 12, color: "var(--c-secondary)" }}>Filter files:</span>
              {files.map((f) => {
                const active = selectedIds.includes(f._id);
                return (
                  <button
                    key={f._id}
                    type="button"
                    onClick={() => toggleFile(f._id)}
                    style={{
                      padding: "3px 10px",
                      borderRadius: "var(--r-full)",
                      border: "1px solid var(--c-border)",
                      background: active ? "var(--c-primary)" : "var(--c-surface)",
                      color: active ? "var(--c-surface)" : "var(--c-primary)",
                      fontSize: 12,
                      cursor: "pointer",
                    }}
                  >
                    {f.filename}
                  </button>
                );
              })}
            </div>
          )}

          {error && (
            <div style={{
              padding: "10px 14px",
              borderRadius: "var(--r-md)",
              background: "rgba(227,5,81,0.08)",
              color: "var(--c-error)",
              fontSize: 13,
            }}>
              {error}
            </div>
          )}

          {hits.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {hits.map((h, i) => (
                <div
                  key={`${h.fileId}-${h.chunkIndex}-${i}`}
                  style={{
                    background: "var(--c-surface)",
                    border: "1px solid var(--c-border)",
                    borderRadius: "var(--r-lg)",
                    padding: 18,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6, fontSize: 12, color: "var(--c-secondary)", marginBottom: 8 }}>
                    <span style={{ overflowWrap: "anywhere" }}>
                      <strong>{h.filename}</strong> · chunk #{h.chunkIndex}
                    </span>
                    <span style={{ fontFamily: "var(--f-mono)", flexShrink: 0 }}>score {h.score.toFixed(4)}</span>
                  </div>
                  <p style={{ fontSize: 14, lineHeight: "21px", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{h.text}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
