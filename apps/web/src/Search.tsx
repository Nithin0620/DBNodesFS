import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, listFiles, type AuthUser, type Citation, type FileRecord, type SearchHit } from "./api";

function renderInline(text: string): ReactNode[] {
  const token = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[\d+(?:\s*,\s*\d+)*\])/g;
  return text.split(token).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={i} style={{ fontWeight: 600, color: "var(--c-primary)" }}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code
          key={i}
          style={{
            fontFamily: "var(--f-mono)",
            fontSize: 12.5,
            padding: "1px 5px",
            borderRadius: "var(--r-sm)",
            background: "var(--c-neutral)",
            border: "1px solid var(--c-border)",
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    if (/^\[\d+(?:\s*,\s*\d+)*\]$/.test(part)) {
      return (
        <span
          key={i}
          style={{
            fontFamily: "var(--f-mono)",
            fontSize: 11,
            fontWeight: 600,
            padding: "1px 6px",
            marginLeft: 2,
            borderRadius: "var(--r-full)",
            background: "var(--c-mist)",
            border: "1px solid var(--c-border)",
            color: "var(--c-primary)",
            verticalAlign: "middle",
          }}
        >
          {part}
        </span>
      );
    }
    return part;
  });
}

function FormattedAnswer({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let listItems: { indent: number; content: string; ordered: boolean }[] = [];

  function flushList(key: string) {
    if (listItems.length === 0) return;
    const ordered = listItems[0]!.ordered;
    const Tag = ordered ? "ol" : "ul";
    blocks.push(
      <Tag
        key={key}
        style={{
          margin: 0,
          paddingLeft: 20,
          display: "flex",
          flexDirection: "column",
          gap: 6,
          listStylePosition: "outside",
        }}
      >
        {listItems.map((item, idx) => (
          <li
            key={idx}
            style={{
              marginLeft: item.indent >= 2 ? 18 : 0,
              listStyleType: ordered ? "decimal" : item.indent >= 2 ? "circle" : "disc",
              lineHeight: "23px",
            }}
          >
            {renderInline(item.content)}
          </li>
        ))}
      </Tag>,
    );
    listItems = [];
  }

  lines.forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      flushList(`list-${idx}`);
      return;
    }
    const bullet = raw.match(/^(\s*)[*-]\s+(.*)$/);
    if (bullet) {
      listItems.push({ indent: bullet[1]!.length, content: bullet[2]!, ordered: false });
      return;
    }
    const numbered = raw.match(/^(\s*)\d+\.\s+(.*)$/);
    if (numbered) {
      listItems.push({ indent: numbered[1]!.length, content: numbered[2]!, ordered: true });
      return;
    }
    flushList(`list-${idx}`);
    const heading = trimmed.match(/^#{1,3}\s+(.*)$/);
    if (heading) {
      blocks.push(
        <h3 key={`h-${idx}`} style={{ fontSize: 15, fontWeight: 600, color: "var(--c-primary)", marginTop: 4 }}>
          {renderInline(heading[1]!)}
        </h3>,
      );
      return;
    }
    blocks.push(
      <p key={`p-${idx}`} style={{ margin: 0, lineHeight: "23px" }}>
        {renderInline(trimmed)}
      </p>,
    );
  });
  flushList("list-end");

  return (
    <div style={{ fontSize: 14, color: "var(--color-charcoal-copy)", display: "flex", flexDirection: "column", gap: 10 }}>
      {blocks}
    </div>
  );
}

export default function Search({ user }: { user: AuthUser }) {
  const [mode, setMode] = useState<"search" | "ask">("search");
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [answer, setAnswer] = useState("");
  const [citations, setCitations] = useState<Citation[]>([]);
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
        ...(selectedIds.length > 0 ? { fileIds: selectedIds } : {}),
      };
      if (mode === "search") {
        const res = await api<{ hits: SearchHit[] }>("/search", "POST", { ...body, query });
        setHits(res.hits);
        setAnswer("");
        setCitations([]);
      } else {
        const res = await api<{ answer: string; citations: Citation[] }>("/ask", "POST", {
          ...body,
          query,
          question: query,
        });
        setAnswer(res.answer);
        setCitations(res.citations);
        setHits([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <h1 style={{ fontFamily: "var(--f-serif)", fontSize: 28, fontWeight: 400, marginBottom: 4 }}>
          Search &amp; Ask AI
        </h1>
        <p style={{ color: "var(--c-secondary)", fontSize: 14 }}>
          Hybrid dense + sparse vector search across your indexed workspace files.
        </p>
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        {(["search", "ask"] as const).map((m) => (
          <button
            key={m}
            onClick={() => setMode(m)}
            style={{
              padding: "6px 14px",
              borderRadius: "var(--r-full)",
              border: "1px solid var(--c-border)",
              background: mode === m ? "var(--c-primary)" : "var(--c-surface)",
              color: mode === m ? "var(--c-neutral)" : "var(--c-primary)",
              fontSize: 13,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            {m === "search" ? "Hybrid Search" : "Ask with Citations"}
          </button>
        ))}
      </div>

      <form onSubmit={submit} style={{ display: "flex", gap: 10 }}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={mode === "search" ? "Search your documents..." : "Ask a question about your documents..."}
          style={{
            flex: 1,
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
            color: "var(--c-neutral)",
            fontSize: 14,
            fontWeight: 500,
            cursor: loading ? "not-allowed" : "pointer",
          }}
        >
          {loading ? "Running..." : mode === "search" ? "Search" : "Ask"}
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
                  color: active ? "var(--c-neutral)" : "var(--c-primary)",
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
          background: "rgba(192,57,43,0.08)",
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
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--c-secondary)", marginBottom: 8 }}>
                <span>
                  <strong>{h.filename}</strong> · chunk #{h.chunkIndex}
                </span>
                <span style={{ fontFamily: "var(--f-mono)" }}>score {h.score.toFixed(4)}</span>
              </div>
              <p style={{ fontSize: 14, lineHeight: "21px", whiteSpace: "pre-wrap" }}>{h.text}</p>
            </div>
          ))}
        </div>
      )}

      {answer && (
        <div style={{
          background: "var(--c-surface)",
          border: "1px solid var(--c-border)",
          borderRadius: "var(--r-lg)",
          padding: 20,
        }}>
          <div style={{ marginBottom: 16 }}>
            <FormattedAnswer text={answer} />
          </div>
          {citations.length > 0 && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--c-border)", paddingTop: 12 }}>
              {citations.map((c) => (
                <span
                  key={c.index}
                  style={{
                    fontSize: 12,
                    padding: "3px 10px",
                    borderRadius: "var(--r-full)",
                    background: "var(--c-neutral)",
                    border: "1px solid var(--c-border)",
                  }}
                >
                  [{c.index}] {c.filename} (chunk #{c.chunkIndex})
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
