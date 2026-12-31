import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  createChatSession,
  deleteChatSession,
  getChatSession,
  listChatSessions,
  streamChatMessage,
  updateChatSession,
  type ChatMessage,
  type ChatSession,
  type ChatSessionSummary,
  type Citation,
  type FileRecord,
} from "./api";

const ACTIVE_SESSION_KEY = "dbnodesfs_active_chat";

const STARTER_PROMPTS = [
  "Summarize the main topics across my uploaded files",
  "What are the most important facts or takeaways?",
  "List any action items or key conclusions mentioned",
];

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  const diffDays = Math.floor((now.setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function renderInline(
  text: string,
  onCitationClick?: (index: number) => void,
  activeCitation?: number | null,
): ReactNode[] {
  const token = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[\d+(?:\s*,\s*\d+)*\])/g;
  return text.split(token).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={i} style={{ fontWeight: 600, color: "var(--c-primary)" }}>
          {part.slice(2, -2)}
        </strong>
      );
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
      const nums = part.slice(1, -1).split(",").map((n) => Number(n.trim()));
      const first = nums[0]!;
      const selected = activeCitation !== null && activeCitation !== undefined && nums.includes(activeCitation);
      return (
        <button
          key={i}
          type="button"
          onClick={() => onCitationClick?.(first)}
          title="View cited source"
          style={{
            fontFamily: "var(--f-mono)",
            fontSize: 11,
            fontWeight: 600,
            padding: "1px 6px",
            marginLeft: 2,
            borderRadius: "var(--r-full)",
            background: selected ? "var(--c-lime)" : "var(--c-mist)",
            border: `1px solid ${selected ? "var(--c-primary)" : "var(--c-border)"}`,
            color: "var(--c-primary)",
            verticalAlign: "middle",
            cursor: onCitationClick ? "pointer" : "default",
          }}
        >
          {part}
        </button>
      );
    }
    return part;
  });
}

function FormattedAnswer({
  text,
  onCitationClick,
  activeCitation,
  streaming,
}: {
  text: string;
  onCitationClick?: (index: number) => void;
  activeCitation?: number | null;
  streaming?: boolean;
}) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let listItems: { indent: number; content: string; ordered: boolean; isLast: boolean }[] = [];
  let codeLines: string[] | null = null;
  let lastNonEmptyIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.trim().length > 0 && !lines[i]!.trim().startsWith("```")) {
      lastNonEmptyIdx = i;
      break;
    }
  }
  const cursor = streaming ? <span className="chat-cursor" /> : null;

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
            {renderInline(item.content, onCitationClick, activeCitation)}
            {item.isLast && cursor}
          </li>
        ))}
      </Tag>,
    );
    listItems = [];
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx]!;
    if (raw.trim().startsWith("```")) {
      flushList(`list-${idx}`);
      if (codeLines === null) {
        codeLines = [];
      } else {
        blocks.push(
          <pre
            key={`code-${idx}`}
            style={{
              margin: 0,
              padding: "12px 14px",
              borderRadius: "var(--r-md)",
              background: "var(--c-neutral)",
              border: "1px solid var(--c-border)",
              fontFamily: "var(--f-mono)",
              fontSize: 12.5,
              lineHeight: "19px",
              overflowX: "auto",
            }}
          >
            <code>{codeLines.join("\n")}</code>
          </pre>,
        );
        codeLines = null;
      }
      continue;
    }
    if (codeLines !== null) {
      codeLines.push(raw);
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      flushList(`list-${idx}`);
      continue;
    }
    const isLast = idx === lastNonEmptyIdx;
    const bullet = raw.match(/^(\s*)[*-]\s+(.*)$/);
    if (bullet) {
      listItems.push({ indent: bullet[1]!.length, content: bullet[2]!, ordered: false, isLast });
      continue;
    }
    const numbered = raw.match(/^(\s*)\d+\.\s+(.*)$/);
    if (numbered) {
      listItems.push({ indent: numbered[1]!.length, content: numbered[2]!, ordered: true, isLast });
      continue;
    }
    flushList(`list-${idx}`);
    const heading = trimmed.match(/^#{1,3}\s+(.*)$/);
    if (heading) {
      blocks.push(
        <h3 key={`h-${idx}`} style={{ fontSize: 15, fontWeight: 600, color: "var(--c-primary)", marginTop: 4 }}>
          {renderInline(heading[1]!, onCitationClick, activeCitation)}
          {isLast && cursor}
        </h3>,
      );
      continue;
    }
    blocks.push(
      <p key={`p-${idx}`} style={{ margin: 0, lineHeight: "23px" }}>
        {renderInline(trimmed, onCitationClick, activeCitation)}
        {isLast && cursor}
      </p>,
    );
  }

  if (codeLines !== null) {
    blocks.push(
      <pre
        key="code-end"
        style={{
          margin: 0,
          padding: "12px 14px",
          borderRadius: "var(--r-md)",
          background: "var(--c-neutral)",
          border: "1px solid var(--c-border)",
          fontFamily: "var(--f-mono)",
          fontSize: 12.5,
          lineHeight: "19px",
          overflowX: "auto",
        }}
      >
        <code>
          {codeLines.join("\n")}
          {cursor}
        </code>
      </pre>,
    );
  }
  flushList("list-end");

  return (
    <div style={{ fontSize: 14, color: "var(--color-charcoal-copy)", display: "flex", flexDirection: "column", gap: 10 }}>
      {blocks}
    </div>
  );
}

function AssistantMessage({ message, streaming }: { message: ChatMessage; streaming?: boolean }) {
  const [openCitation, setOpenCitation] = useState<number | null>(null);

  function toggleCitation(index: number) {
    setOpenCitation((prev) => (prev === index ? null : index));
  }

  const activeSource: Citation | undefined =
    openCitation !== null ? message.citations.find((c) => c.index === openCitation) : undefined;

  return (
    <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
      <div
        className={streaming ? "anim-pulse-dot" : undefined}
        style={{
          width: 28,
          height: 28,
          borderRadius: "var(--r-full)",
          background: "var(--c-lime)",
          border: "1px solid var(--c-primary)",
          color: "var(--c-primary)",
          fontFamily: "var(--f-mono)",
          fontSize: 11,
          fontWeight: 600,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          marginTop: 2,
        }}
      >
        AI
      </div>

      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
        <FormattedAnswer
          text={message.content}
          {...(message.citations.length > 0 ? { onCitationClick: toggleCitation } : {})}
          activeCitation={openCitation}
          {...(streaming ? { streaming: true } : {})}
        />

        {message.citations.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 4 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ fontSize: 11, color: "var(--color-cool-grey)", fontWeight: 500 }}>Sources:</span>
              {message.citations.map((c) => {
                const selected = openCitation === c.index;
                return (
                  <button
                    key={c.index}
                    type="button"
                    onClick={() => toggleCitation(c.index)}
                    style={{
                      fontSize: 11.5,
                      padding: "3px 9px",
                      borderRadius: "var(--r-full)",
                      background: selected ? "var(--c-lime)" : "var(--c-neutral)",
                      border: `1px solid ${selected ? "var(--c-primary)" : "var(--c-border)"}`,
                      color: "var(--c-primary)",
                      cursor: "pointer",
                      fontFamily: "var(--f-sans)",
                    }}
                  >
                    <strong style={{ fontFamily: "var(--f-mono)", marginRight: 4 }}>[{c.index}]</strong>
                    {c.filename} · #{c.chunkIndex}
                  </button>
                );
              })}
            </div>

            {activeSource && (
              <div
                style={{
                  padding: "12px 14px",
                  borderRadius: "var(--r-md)",
                  background: "var(--c-mist)",
                  border: "1px solid var(--c-border)",
                  fontSize: 13,
                  lineHeight: "20px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 6,
                    fontSize: 12,
                    color: "var(--c-secondary)",
                  }}
                >
                  <span>
                    <strong style={{ color: "var(--c-primary)" }}>
                      [{activeSource.index}] {activeSource.filename}
                    </strong>{" "}
                    · chunk #{activeSource.chunkIndex}
                  </span>
                  <button
                    type="button"
                    onClick={() => setOpenCitation(null)}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "var(--c-secondary)",
                      cursor: "pointer",
                      fontSize: 12,
                    }}
                  >
                    Close
                  </button>
                </div>
                <p style={{ margin: 0, whiteSpace: "pre-wrap", color: "var(--color-charcoal-copy)" }}>
                  {activeSource.text || "Source excerpt unavailable for this citation."}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function Chat({ files }: { files: FileRecord[] }) {
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<ChatSession | null>(null);
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const [showFileScope, setShowFileScope] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [draft, setDraft] = useState("");
  const [pendingUserText, setPendingUserText] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [streamingCitations, setStreamingCitations] = useState<Citation[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingSession, setLoadingSession] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  async function refreshSessions(): Promise<ChatSessionSummary[]> {
    const { sessions: list } = await listChatSessions();
    setSessions(list);
    return list;
  }

  async function openSession(id: string) {
    setError("");
    setLoadingSession(true);
    try {
      const { session } = await getChatSession(id);
      setActiveSession(session);
      setSelectedFileIds(session.fileIds ?? []);
      sessionStorage.setItem(ACTIVE_SESSION_KEY, session._id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load conversation");
    } finally {
      setLoadingSession(false);
    }
  }

  useEffect(() => {
    refreshSessions()
      .then((list) => {
        const savedId = sessionStorage.getItem(ACTIVE_SESSION_KEY);
        if (savedId && list.some((s) => s._id === savedId)) {
          void openSession(savedId);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load sessions"))
      .finally(() => setLoadingSessions(false));
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: streamingText ? "auto" : "smooth" });
  }, [activeSession?.messages.length, pendingUserText, streamingText]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [draft]);

  function startNewChat() {
    setActiveSession(null);
    setSelectedFileIds([]);
    setError("");
    setRenamingId(null);
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
    textareaRef.current?.focus();
  }

  async function toggleFileScope(fileId: string) {
    const next = selectedFileIds.includes(fileId)
      ? selectedFileIds.filter((id) => id !== fileId)
      : [...selectedFileIds, fileId];
    setSelectedFileIds(next);
    if (!activeSession) return;
    try {
      const { session } = await updateChatSession(activeSession._id, { fileIds: next });
      setActiveSession(session);
      setSessions((prev) =>
        prev.map((s) => (s._id === session._id ? { ...s, fileIds: session.fileIds } : s)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update file scope");
    }
  }

  function startRename(s: ChatSessionSummary) {
    setRenamingId(s._id);
    setRenameValue(s.title);
  }

  async function commitRename(id: string) {
    const title = renameValue.trim();
    setRenamingId(null);
    if (!title) return;
    try {
      const { session } = await updateChatSession(id, { title });
      setSessions((prev) =>
        prev.map((s) => (s._id === id ? { ...s, title: session.title, updatedAt: session.updatedAt } : s)),
      );
      if (activeSession?._id === id) {
        setActiveSession(session);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rename session");
    }
  }

  async function handleDelete(id: string) {
    setError("");
    try {
      await deleteChatSession(id);
      setSessions((prev) => prev.filter((s) => s._id !== id));
      if (activeSession?._id === id) {
        startNewChat();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete session");
    }
  }

  async function handleSend(overrideText?: string) {
    const content = (overrideText ?? draft).trim();
    if (!content || sending) return;
    setError("");
    setSending(true);
    setPendingUserText(content);
    setStreamingText("");
    setStreamingCitations([]);
    if (!overrideText) setDraft("");

    try {
      let targetId = activeSession?._id;
      if (!targetId) {
        const created = await createChatSession(
          selectedFileIds.length > 0 ? { fileIds: selectedFileIds } : undefined,
        );
        targetId = created.session._id;
        setActiveSession(created.session);
        sessionStorage.setItem(ACTIVE_SESSION_KEY, targetId);
      }
      const res = await streamChatMessage(
        targetId,
        {
          content,
          fileIds: selectedFileIds,
        },
        {
          onCitations: (citations) => setStreamingCitations(citations),
          onDelta: (delta) => setStreamingText((prev) => prev + delta),
        },
      );
      setActiveSession(res.session);
      await refreshSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message");
      if (!overrideText) setDraft(content);
    } finally {
      setPendingUserText("");
      setStreamingText("");
      setStreamingCitations([]);
      setSending(false);
    }
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  }

  const messages = activeSession?.messages ?? [];
  const validSelectedCount = selectedFileIds.filter((id) => files.some((f) => f._id === id)).length;

  return (
    <div
      style={{
        display: "flex",
        height: "calc(100vh - 255px)",
        minHeight: 540,
        background: "var(--c-surface)",
        border: "1px solid var(--c-border)",
        borderRadius: "var(--r-xl)",
        overflow: "hidden",
      }}
    >
      {sidebarOpen && (
        <aside
          style={{
            width: 260,
            flexShrink: 0,
            background: "var(--c-neutral)",
            borderRight: "1px solid var(--c-border)",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div style={{ padding: 12, borderBottom: "1px solid var(--color-drafting-line)" }}>
            <button
              type="button"
              onClick={startNewChat}
              className="ux-btn-primary"
              style={{
                width: "100%",
                height: 36,
                fontSize: 13,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
              }}
            >
              <span>+</span>
              <span>New chat</span>
            </button>
          </div>

          <div style={{ flex: 1, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 4 }}>
            {loadingSessions ? (
              <div style={{ padding: 12, fontSize: 12, color: "var(--color-cool-grey)" }}>Loading history...</div>
            ) : sessions.length === 0 ? (
              <div style={{ padding: 12, fontSize: 12, color: "var(--color-cool-grey)", lineHeight: "18px" }}>
                No saved conversations yet. Start asking a question to create your first session.
              </div>
            ) : (
              sessions.map((s) => {
                const isActive = activeSession?._id === s._id;
                const isRenaming = renamingId === s._id;
                return (
                  <div
                    key={s._id}
                    onClick={() => {
                      if (!isRenaming) void openSession(s._id);
                    }}
                    style={{
                      padding: "9px 10px",
                      borderRadius: "var(--r-md)",
                      border: `1px solid ${isActive ? "var(--c-primary)" : "transparent"}`,
                      background: isActive ? "var(--c-surface)" : "transparent",
                      cursor: isRenaming ? "default" : "pointer",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    {isRenaming ? (
                      <input
                        autoFocus
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onBlur={() => void commitRename(s._id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void commitRename(s._id);
                          if (e.key === "Escape") setRenamingId(null);
                        }}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          width: "100%",
                          fontSize: 13,
                          padding: "2px 6px",
                          borderRadius: "var(--r-sm)",
                          border: "1px solid var(--c-primary)",
                          outline: "none",
                          fontFamily: "var(--f-sans)",
                        }}
                      />
                    ) : (
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: isActive ? 600 : 500,
                            color: "var(--c-primary)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            flex: 1,
                          }}
                          title={s.title}
                        >
                          {s.title}
                        </span>
                        <div
                          style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => startRename(s)}
                            title="Rename chat"
                            style={{
                              background: "transparent",
                              border: "none",
                              color: "var(--color-cool-grey)",
                              cursor: "pointer",
                              fontSize: 11,
                              padding: "2px 4px",
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(s._id)}
                            title="Delete chat"
                            style={{
                              background: "transparent",
                              border: "none",
                              color: "var(--color-cool-grey)",
                              cursor: "pointer",
                              fontSize: 13,
                              padding: "0 4px",
                              lineHeight: 1,
                            }}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    )}
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: 11,
                        color: "var(--color-cool-grey)",
                        fontFamily: "var(--f-mono)",
                      }}
                    >
                      <span>{Math.ceil(s.messageCount / 2)} turns</span>
                      <span>{formatShortDate(s.updatedAt)}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <div
          style={{
            padding: "10px 16px",
            borderBottom: "1px solid var(--color-drafting-line)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            background: "var(--c-surface)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="ux-btn-secondary"
              style={{ height: 30, padding: "0 10px", fontSize: 12, flexShrink: 0 }}
            >
              {sidebarOpen ? "Hide history" : "History"}
            </button>
            <span
              style={{
                fontSize: 14,
                fontWeight: 600,
                color: "var(--c-primary)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {activeSession?.title ?? "New chat"}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setShowFileScope((v) => !v)}
            className="ux-btn-secondary"
            style={{
              height: 30,
              padding: "0 10px",
              fontSize: 12,
              flexShrink: 0,
              background: validSelectedCount > 0 ? "var(--c-mist)" : "var(--c-surface)",
              borderColor: validSelectedCount > 0 ? "var(--c-primary)" : "var(--c-border)",
            }}
          >
            {validSelectedCount > 0
              ? `Scope: ${validSelectedCount} of ${files.length} files`
              : `Scope: All indexed (${files.length})`}
          </button>
        </div>

        {showFileScope && (
          <div
            style={{
              padding: "10px 16px",
              borderBottom: "1px solid var(--color-drafting-line)",
              background: "var(--c-neutral)",
              display: "flex",
              alignItems: "center",
              gap: 6,
              flexWrap: "wrap",
            }}
          >
            <span style={{ fontSize: 12, color: "var(--c-secondary)", marginRight: 4 }}>
              Ground answers in:
            </span>
            {files.length === 0 ? (
              <span style={{ fontSize: 12, color: "var(--color-cool-grey)" }}>
                No indexed files yet. Upload a text, markdown, JSON, PDF, or DOCX file first.
              </span>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFileIds([]);
                    if (activeSession) {
                      void updateChatSession(activeSession._id, { fileIds: [] }).then(({ session }) =>
                        setActiveSession(session),
                      );
                    }
                  }}
                  style={{
                    padding: "3px 10px",
                    borderRadius: "var(--r-full)",
                    border: "1px solid var(--c-border)",
                    background: validSelectedCount === 0 ? "var(--c-primary)" : "var(--c-surface)",
                    color: validSelectedCount === 0 ? "var(--c-surface)" : "var(--c-primary)",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  All files
                </button>
                {files.map((f) => {
                  const active = selectedFileIds.includes(f._id);
                  return (
                    <button
                      key={f._id}
                      type="button"
                      onClick={() => void toggleFileScope(f._id)}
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
              </>
            )}
          </div>
        )}

        <div style={{ flex: 1, overflowY: "auto", padding: "24px 20px 16px" }}>
          <div
            style={{
              maxWidth: 740,
              margin: "0 auto",
              width: "100%",
              display: "flex",
              flexDirection: "column",
              gap: 22,
            }}
          >
            {loadingSession ? (
              <div style={{ textAlign: "center", padding: "48px 0", fontSize: 13, color: "var(--color-cool-grey)" }}>
                Loading conversation...
              </div>
            ) : messages.length === 0 && !pendingUserText ? (
              <div
                style={{
                  padding: "44px 12px 24px",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  textAlign: "center",
                  gap: 14,
                }}
              >
                <div
                  style={{
                    width: 42,
                    height: 42,
                    borderRadius: "var(--r-full)",
                    background: "var(--c-lime)",
                    border: "1px solid var(--c-primary)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontFamily: "var(--f-mono)",
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  AI
                </div>
                <div>
                  <h2 style={{ fontFamily: "var(--f-display)", fontSize: 22, fontWeight: 500, marginBottom: 4 }}>
                    Ask your workspace
                  </h2>
                  <p style={{ fontSize: 13.5, color: "var(--c-secondary)" }}>
                    {files.length > 0
                      ? `${files.length} indexed ${files.length === 1 ? "file" : "files"} ready for cited multi-turn answers.`
                      : "Upload and index documents in My Files to ground AI answers in your content."}
                  </p>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 6 }}>
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending}
                      onClick={() => void handleSend(prompt)}
                      className="ux-btn-secondary"
                      style={{
                        padding: "8px 14px",
                        borderRadius: "var(--r-full)",
                        fontSize: 12.5,
                        color: "var(--c-primary)",
                      }}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {messages.map((msg) =>
                  msg.role === "user" ? (
                    <div key={msg._id} style={{ display: "flex", justifyContent: "flex-end" }}>
                      <div
                        style={{
                          maxWidth: "80%",
                          padding: "10px 15px",
                          borderRadius: "16px 16px 4px 16px",
                          background: "var(--c-primary)",
                          color: "var(--c-surface)",
                          fontSize: 14,
                          lineHeight: "21px",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                        }}
                      >
                        {msg.content}
                      </div>
                    </div>
                  ) : (
                    <AssistantMessage key={msg._id} message={msg} />
                  ),
                )}

                {pendingUserText && (
                  <>
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                      <div
                        style={{
                          maxWidth: "80%",
                          padding: "10px 15px",
                          borderRadius: "16px 16px 4px 16px",
                          background: "var(--c-primary)",
                          color: "var(--c-surface)",
                          fontSize: 14,
                          lineHeight: "21px",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                        }}
                      >
                        {pendingUserText}
                      </div>
                    </div>
                    {streamingText ? (
                      <AssistantMessage
                        message={{
                          _id: "streaming",
                          role: "assistant",
                          content: streamingText,
                          citations: streamingCitations,
                          createdAt: new Date().toISOString(),
                        }}
                        streaming
                      />
                    ) : (
                      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                        <div
                          className="anim-pulse-dot"
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: "var(--r-full)",
                            background: "var(--c-lime)",
                            border: "1px solid var(--c-primary)",
                            fontFamily: "var(--f-mono)",
                            fontSize: 11,
                            fontWeight: 600,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          AI
                        </div>
                        <span style={{ fontSize: 13.5, color: "var(--c-secondary)" }}>
                          Searching indexed chunks &amp; writing answer...
                        </span>
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {error && (
              <div
                style={{
                  padding: "10px 14px",
                  borderRadius: "var(--r-md)",
                  background: "rgba(227,5,81,0.08)",
                  color: "var(--c-error)",
                  fontSize: 13,
                }}
              >
                {error}
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        </div>

        <div
          style={{
            padding: "12px 20px 14px",
            borderTop: "1px solid var(--color-drafting-line)",
            background: "var(--c-surface)",
          }}
        >
          <div style={{ maxWidth: 740, margin: "0 auto", width: "100%" }}>
            <div
              style={{
                display: "flex",
                alignItems: "flex-end",
                gap: 10,
                padding: "8px 10px 8px 14px",
                borderRadius: "var(--r-xl)",
                border: "1px solid var(--c-border)",
                background: "var(--c-neutral)",
              }}
            >
              <textarea
                ref={textareaRef}
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onComposerKeyDown}
                placeholder="Ask a question or follow up about your documents..."
                disabled={sending}
                style={{
                  flex: 1,
                  resize: "none",
                  border: "none",
                  background: "transparent",
                  fontFamily: "var(--f-sans)",
                  fontSize: 14,
                  lineHeight: "21px",
                  color: "var(--c-primary)",
                  outline: "none",
                  padding: "4px 0",
                  maxHeight: 140,
                }}
              />
              <button
                type="button"
                disabled={sending || !draft.trim()}
                onClick={() => void handleSend()}
                className="ux-btn-primary"
                style={{
                  height: 34,
                  padding: "0 16px",
                  borderRadius: "var(--r-full)",
                  fontSize: 13,
                  opacity: sending || !draft.trim() ? 0.5 : 1,
                  cursor: sending || !draft.trim() ? "not-allowed" : "pointer",
                  flexShrink: 0,
                }}
              >
                {sending ? "Sending..." : "Send"}
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: "var(--color-cool-grey)", marginTop: 6, textAlign: "center" }}>
              Grounded in your workspace chunks · Enter to send, Shift+Enter for new line
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
