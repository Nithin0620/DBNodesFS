import { useEffect, useRef, useState } from "react";
import BrandLogo from "./BrandLogo";
import Footer from "./Footer";
import { loginWithGoogle, setStoredAuth, type AuthUser } from "./api";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (opts: {
            client_id: string;
            callback: (res: { credential: string }) => void;
          }) => void;
          renderButton: (el: HTMLElement, opts: Record<string, unknown>) => void;
        };
      };
    };
  }
}

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? "";

const SAMPLE_QUERIES = [
  {
    q: "How are chunks placed across nodes?",
    file: "architecture.md",
    chunk: 0,
    score: 0.9412,
    snippet: "Placement uses deterministic round-robin chooseNodes(nodes, factor, chunkIndex) across healthy storage nodes.",
  },
  {
    q: "What happens when a node goes down?",
    file: "repair-runbook.txt",
    chunk: 2,
    score: 0.9184,
    snippet: "After heartbeat timeout, coordinator marks the node down and enqueues a BullMQ repair job to re-replicate chunks.",
  },
  {
    q: "How is search scoped per user?",
    file: "security-notes.json",
    chunk: 1,
    score: 0.8975,
    snippet: "Every Qdrant hybrid prefetch query applies a strict workspaceId filter derived from the verified user token.",
  },
];

const ALL_NODES = ["node-1", "node-2", "node-3", "node-4"];

export default function Landing({
  user,
  serverDown = false,
  onLogin,
  onOpenDashboard,
  onSignOut,
}: {
  user: AuthUser | null;
  serverDown?: boolean;
  onLogin: (user: AuthUser) => void;
  onOpenDashboard: () => void;
  onSignOut: () => void;
}) {
  const btnRef = useRef<HTMLDivElement>(null);
  const navBtnRef = useRef<HTMLDivElement>(null);
  const serverDownRef = useRef(serverDown);
  serverDownRef.current = serverDown;
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // Interactive simulator state
  const [chunkCount, setChunkCount] = useState(3);
  const [factor, setFactor] = useState(3);
  const [downNodes, setDownNodes] = useState<string[]>([]);
  const [activeQueryIdx, setActiveQueryIdx] = useState(0);
  const [calcGb, setCalcGb] = useState(10);
  const [calcRf, setCalcRf] = useState(3);
  const [calcQueries, setCalcQueries] = useState(500);

  useEffect(() => {
    if (user || !CLIENT_ID) return;

    let cancelled = false;
    let timer: number | undefined;

    const init = () => {
      if (cancelled || !btnRef.current) return;
      const gsi = window.google?.accounts?.id;
      if (!gsi) {
        timer = window.setTimeout(init, 100);
        return;
      }
      gsi.initialize({
        client_id: CLIENT_ID,
        callback: async ({ credential }) => {
          setError("");
          setLoading(true);
          try {
            const { token, user: loggedIn } = await loginWithGoogle(credential);
            setStoredAuth(token, loggedIn);
            onLogin(loggedIn);
          } catch (err) {
            setError(
              serverDownRef.current || err instanceof TypeError
                ? "Servers are currently down — sign-in is unavailable."
                : err instanceof Error
                  ? err.message
                  : "Sign in failed",
            );
          } finally {
            setLoading(false);
          }
        },
      });
      btnRef.current.innerHTML = "";
      gsi.renderButton(btnRef.current, {
        theme: "filled_black",
        size: "large",
        shape: "rectangular",
        width: 250,
      });
      if (navBtnRef.current) {
        navBtnRef.current.innerHTML = "";
        gsi.renderButton(navBtnRef.current, {
          theme: "filled_black",
          size: "medium",
          shape: "rectangular",
          text: "signin_with",
        });
      }
    };

    init();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [user, onLogin]);

  function toggleNode(nodeId: string) {
    setDownNodes((prev) =>
      prev.includes(nodeId) ? prev.filter((n) => n !== nodeId) : [...prev, nodeId],
    );
  }

  const healthyNodes = ALL_NODES.filter((n) => !downNodes.includes(n));
  const effectiveFactor = Math.min(factor, healthyNodes.length);
  const activeQuery = SAMPLE_QUERIES[activeQueryIdx]!;

  return (
    <div id="top" style={{ minHeight: "100vh", display: "flex", flexDirection: "column", background: "var(--color-paper-white)" }}>
      {/* Acid-lime promotional top strip */}
      <div style={{
        background: "var(--color-hiring-lime)",
        color: "var(--color-ux-black)",
        padding: "8px 16px",
        fontSize: 13,
        fontWeight: 500,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        gap: 8,
        borderBottom: "1px solid rgba(15,15,15,0.12)",
      }}>
        <span
          className="anim-pulse-dot"
          style={{ width: 7, height: 7, borderRadius: "999px", background: "var(--color-ux-black)", flexShrink: 0 }}
        />
        <span>Content-addressed chunk replication · Hybrid Qdrant AI retrieval · Live node visibility</span>
      </div>

      {/* Sticky navigation bar */}
      <header style={{
        position: "sticky",
        top: 0,
        zIndex: 40,
        background: "rgba(255,255,255,0.92)",
        backdropFilter: "blur(8px)",
        borderBottom: "1px solid var(--color-drafting-line)",
      }}>
        <div className="landing-header-inner">
          <a href="/" style={{ textDecoration: "none", flexShrink: 0 }}>
            <BrandLogo />
          </a>

          <nav className="landing-nav">
            <a href="#simulator" style={{ color: "inherit", textDecoration: "none", whiteSpace: "nowrap" }}>Live Simulator</a>
            <a href="#how-it-works" style={{ color: "inherit", textDecoration: "none", whiteSpace: "nowrap" }}>How it works</a>
            <a href="#pricing" style={{ color: "inherit", textDecoration: "none", whiteSpace: "nowrap" }}>Pricing</a>
          </nav>

          <div className="landing-actions">
            {user ? (
              <>
                <span className="landing-user-name" style={{ fontSize: 13, color: "var(--color-slate-muted)" }}>{user.name}</span>
                <button
                  onClick={onOpenDashboard}
                  className="ux-btn-primary"
                  style={{ height: 36, padding: "0 14px", fontSize: 13, whiteSpace: "nowrap" }}
                >
                  Dashboard →
                </button>
                <button
                  onClick={onSignOut}
                  className="ux-btn-secondary"
                  style={{ height: 36, padding: "0 12px", fontSize: 13, whiteSpace: "nowrap" }}
                >
                  Sign out
                </button>
              </>
            ) : CLIENT_ID ? (
              <div ref={navBtnRef} style={{ minHeight: 32, display: "flex", alignItems: "center" }} />
            ) : (
              <a
                href="#auth-box"
                className="ux-btn-primary"
                style={{
                  height: 36,
                  padding: "0 16px",
                  fontSize: 13,
                  display: "inline-flex",
                  alignItems: "center",
                  textDecoration: "none",
                  whiteSpace: "nowrap",
                }}
              >
                Sign in with Google
              </a>
            )}
          </div>
        </div>
      </header>

      {/* Hero + Overlapping Product Previews over faint drafting grid */}
      <section className="bg-drafting-grid landing-hero" style={{ borderBottom: "1px solid var(--color-drafting-line)" }}>
        <div style={{ maxWidth: 1024, margin: "0 auto" }}>
          <div className="anim-fade-up" style={{ textAlign: "center", maxWidth: 740, margin: "0 auto 48px" }}>
            <div style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "4px 12px",
              borderRadius: "var(--r-full)",
              border: "1px solid var(--color-steel-border)",
              background: "var(--color-paper-white)",
              fontSize: 12,
              fontWeight: 500,
              color: "var(--color-charcoal-copy)",
              marginBottom: 20,
            }}>
              <span style={{ width: 6, height: 6, borderRadius: "999px", background: "var(--color-hiring-lime)", border: "1px solid var(--color-ux-black)" }} />
              Distributed S3-like Store + AI Workspace
            </div>

            <h1 style={{
              fontFamily: "var(--f-display)",
              fontSize: "clamp(38px, 6vw, 60px)",
              lineHeight: 1.06,
              fontWeight: 600,
              letterSpacing: "-0.035em",
              color: "var(--color-ux-black)",
              marginBottom: 20,
            }}>
              Store files across nodes. Know where every chunk is{" "}
              <span style={{ position: "relative", display: "inline-block" }}>
                verified.
                <svg
                  viewBox="0 0 260 18"
                  fill="none"
                  style={{
                    position: "absolute",
                    left: -4,
                    right: -4,
                    bottom: -6,
                    width: "calc(100% + 8px)",
                    height: 14,
                    pointerEvents: "none",
                  }}
                >
                  <path
                    className="lime-underline-path"
                    d="M3 12C58 4 178 3 257 11"
                    stroke="#dcfa37"
                    strokeWidth="7"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
            </h1>

            <p style={{
              fontSize: 17,
              lineHeight: "26px",
              color: "var(--color-slate-muted)",
              maxWidth: 580,
              margin: "0 auto 28px",
            }}>
              Upload files once. DBNodesFS splits them into SHA-256 verified chunks, replicates
              them across healthy storage nodes, and indexes text for cited hybrid search.
            </p>

            {/* Primary Auth / Dashboard CTA */}
            <div
              id="auth-box"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 12,
                scrollMarginTop: 96,
              }}
            >
              {user ? (
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "center" }}>
                  <button
                    onClick={onOpenDashboard}
                    className="ux-btn-primary"
                    style={{ height: 44, padding: "0 24px", fontSize: 15 }}
                  >
                    Go to Dashboard →
                  </button>
                  <a
                    href="#simulator"
                    className="ux-btn-secondary"
                    style={{
                      height: 44,
                      padding: "0 20px",
                      fontSize: 15,
                      display: "inline-flex",
                      alignItems: "center",
                      textDecoration: "none",
                    }}
                  >
                    Explore Live Simulator
                  </a>
                </div>
              ) : (
                <>
                  <div style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexWrap: "wrap",
                    maxWidth: "100%",
                    gap: 12,
                    padding: 8,
                    borderRadius: "var(--r-lg)",
                    background: "var(--color-paper-white)",
                    border: "1px solid var(--color-steel-border)",
                    boxShadow: "0 6px 20px rgba(15,15,15,0.06)",
                  }}>
                    {!CLIENT_ID ? (
                      <span style={{ fontSize: 13, color: "var(--color-signal-magenta)", padding: "6px 12px" }}>
                        Set <code>VITE_GOOGLE_CLIENT_ID</code> in <code>apps/web/.env</code>
                      </span>
                    ) : (
                      <div ref={btnRef} style={{ minHeight: 40 }} />
                    )}
                    <a
                      href="#simulator"
                      className="ux-btn-secondary"
                      style={{
                        height: 40,
                        padding: "0 16px",
                        fontSize: 14,
                        display: "inline-flex",
                        alignItems: "center",
                        textDecoration: "none",
                      }}
                    >
                      Try Simulator ↓
                    </a>
                  </div>
                  {loading && <span style={{ fontSize: 13, color: "var(--color-slate-muted)" }}>Signing in with Google...</span>}
                  {error && <span style={{ fontSize: 13, color: "var(--color-signal-magenta)" }}>{error}</span>}
                </>
              )}
            </div>
          </div>

          {/* Overlapping Interactive Product Previews */}
          <div id="simulator" style={{ position: "relative", paddingTop: 8 }}>
            <div style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))",
              gap: 20,
              alignItems: "start",
            }}>
              {/* Frame 1: Interactive Chunk Placement Simulator */}
              <div style={{
                background: "var(--color-paper-white)",
                border: "1px solid var(--color-ux-black)",
                borderRadius: "var(--r-lg)",
                boxShadow: "0 14px 36px rgba(15,15,15,0.08)",
                overflow: "hidden",
                minWidth: 0,
              }}>
                <div style={{
                  padding: "12px 16px",
                  background: "var(--color-soft-canvas)",
                  borderBottom: "1px solid var(--color-drafting-line)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>Interactive Cluster Simulator</span>
                  <span style={{
                    fontSize: 11,
                    fontFamily: "var(--f-mono)",
                    padding: "2px 8px",
                    borderRadius: "var(--r-full)",
                    background: "var(--color-hiring-lime)",
                    color: "var(--color-ux-black)",
                    fontWeight: 500,
                  }}>
                    {healthyNodes.length}/{ALL_NODES.length} nodes healthy
                  </span>
                </div>

                <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 12, justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontSize: 11, color: "var(--color-cool-grey)", marginBottom: 4 }}>FILE CHUNKS</div>
                      <div style={{ display: "flex", gap: 4 }}>
                        {[2, 3, 4].map((c) => (
                          <button
                            key={c}
                            onClick={() => setChunkCount(c)}
                            style={{
                              padding: "4px 10px",
                              borderRadius: "var(--r-sm)",
                              border: "1px solid var(--color-steel-border)",
                              background: chunkCount === c ? "var(--color-ux-black)" : "var(--color-paper-white)",
                              color: chunkCount === c ? "var(--color-paper-white)" : "var(--color-ux-black)",
                              fontSize: 12,
                              fontFamily: "var(--f-mono)",
                              cursor: "pointer",
                            }}
                          >
                            {c} chunks
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <div style={{ fontSize: 11, color: "var(--color-cool-grey)", marginBottom: 4 }}>REPLICATION</div>
                      <div style={{ display: "flex", gap: 4 }}>
                        {[2, 3].map((r) => (
                          <button
                            key={r}
                            onClick={() => setFactor(r)}
                            style={{
                              padding: "4px 10px",
                              borderRadius: "var(--r-sm)",
                              border: "1px solid var(--color-steel-border)",
                              background: factor === r ? "var(--color-ux-black)" : "var(--color-paper-white)",
                              color: factor === r ? "var(--color-paper-white)" : "var(--color-ux-black)",
                              fontSize: 12,
                              fontFamily: "var(--f-mono)",
                              cursor: "pointer",
                            }}
                          >
                            {r}x
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 11, color: "var(--color-cool-grey)", marginBottom: 6 }}>
                      CLICK A NODE TO SIMULATE FAILURE
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {ALL_NODES.map((n) => {
                        const isDown = downNodes.includes(n);
                        return (
                          <button
                            key={n}
                            onClick={() => toggleNode(n)}
                            style={{
                              padding: "5px 10px",
                              borderRadius: "var(--r-full)",
                              border: `1px solid ${isDown ? "var(--color-signal-magenta)" : "var(--color-steel-border)"}`,
                              background: isDown ? "rgba(227,5,81,0.08)" : "var(--color-mist-blue)",
                              color: isDown ? "var(--color-signal-magenta)" : "var(--color-ux-black)",
                              fontSize: 12,
                              fontFamily: "var(--f-mono)",
                              cursor: "pointer",
                            }}
                          >
                            ● {n} {isDown ? "(down)" : ""}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {Array.from({ length: chunkCount }, (_, idx) => {
                      const placed = Array.from(
                        { length: effectiveFactor },
                        (__, r) => healthyNodes[(idx + r) % healthyNodes.length]!,
                      );
                      const underReplicated = placed.length < factor;
                      return (
                        <div
                          key={idx}
                          style={{
                            padding: "10px 12px",
                            borderRadius: "var(--r-md)",
                            background: "var(--color-soft-canvas)",
                            border: "1px solid var(--color-drafting-line)",
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 8,
                            flexWrap: "wrap",
                          }}
                        >
                          <span style={{ fontSize: 12, fontFamily: "var(--f-mono)", fontWeight: 500 }}>
                            chunk_{idx} · sha256:9f{idx}a…
                          </span>
                          <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                            {placed.map((nodeId) => (
                              <span
                                key={nodeId}
                                style={{
                                  fontSize: 11,
                                  fontFamily: "var(--f-mono)",
                                  padding: "2px 7px",
                                  borderRadius: "var(--r-sm)",
                                  background: "var(--color-paper-white)",
                                  border: "1px solid var(--color-steel-border)",
                                }}
                              >
                                {nodeId}
                              </span>
                            ))}
                            {underReplicated && (
                              <span style={{ fontSize: 11, color: "var(--color-signal-magenta)", fontWeight: 600 }}>
                                ! degraded
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Frame 2: Interactive Hybrid AI Search Preview */}
              <div
                className="anim-float"
                style={{
                  background: "var(--color-paper-white)",
                  border: "1px solid var(--color-steel-border)",
                  borderRadius: "var(--r-lg)",
                  boxShadow: "0 14px 36px rgba(15,15,15,0.06)",
                  overflow: "hidden",
                  minWidth: 0,
                }}
              >
                <div style={{
                  padding: "12px 16px",
                  background: "var(--color-mist-blue)",
                  borderBottom: "1px solid var(--color-drafting-line)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>Hybrid AI Search &amp; Citations</span>
                  <span style={{ fontSize: 11, fontFamily: "var(--f-mono)", color: "var(--color-slate-muted)" }}>
                    Dense + BM25 RRF
                  </span>
                </div>

                <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
                  <div style={{ fontSize: 11, color: "var(--color-cool-grey)" }}>TRY A SAMPLE QUERY</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {SAMPLE_QUERIES.map((item, i) => (
                      <button
                        key={item.q}
                        onClick={() => setActiveQueryIdx(i)}
                        style={{
                          textAlign: "left",
                          padding: "8px 12px",
                          borderRadius: "var(--r-md)",
                          border: `1px solid ${activeQueryIdx === i ? "var(--color-ux-black)" : "var(--color-drafting-line)"}`,
                          background: activeQueryIdx === i ? "var(--color-hiring-lime)" : "var(--color-soft-canvas)",
                          color: "var(--color-ux-black)",
                          fontSize: 13,
                          fontWeight: activeQueryIdx === i ? 600 : 400,
                          cursor: "pointer",
                        }}
                      >
                        {item.q}
                      </button>
                    ))}
                  </div>

                  <div style={{
                    padding: 14,
                    borderRadius: "var(--r-md)",
                    background: "var(--color-soft-canvas)",
                    border: "1px solid var(--color-steel-border)",
                  }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--color-slate-muted)", marginBottom: 6 }}>
                      <span>
                        <strong>[1] {activeQuery.file}</strong> · chunk #{activeQuery.chunk}
                      </span>
                      <span style={{ fontFamily: "var(--f-mono)" }}>score {activeQuery.score}</span>
                    </div>
                    <p style={{ fontSize: 13, lineHeight: "19px", color: "var(--color-charcoal-copy)" }}>
                      {activeQuery.snippet}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Quiet stack band */}
      <section id="architecture" style={{
        background: "var(--color-paper-white)",
        borderBottom: "1px solid var(--color-drafting-line)",
        padding: "24px",
      }}>
        <div style={{
          maxWidth: 1024,
          margin: "0 auto",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          color: "var(--color-cool-grey)",
          fontSize: 13,
          fontWeight: 500,
        }}>
          <span>BUILT ON</span>
          {["MongoDB Metadata", "Redis + BullMQ", "Qdrant Vectors", "FastAPI Embedder", "Node Storage", "Google Identity"].map((tech) => (
            <span key={tech} style={{ color: "var(--color-slate-muted)", fontFamily: "var(--f-mono)", fontSize: 12 }}>
              {tech}
            </span>
          ))}
        </div>
      </section>

      {/* 3-step How It Works */}
      <section id="how-it-works" className="landing-section" style={{ background: "var(--color-soft-canvas)" }}>
        <div style={{ maxWidth: 1024, margin: "0 auto" }}>
          <h2 style={{
            fontFamily: "var(--f-display)",
            fontSize: "clamp(24px, 4vw, 32px)",
            fontWeight: 600,
            letterSpacing: "-0.02em",
            marginBottom: 8,
          }}>
            Methodical from upload to retrieval.
          </h2>
          <p style={{ color: "var(--color-slate-muted)", marginBottom: 32, fontSize: 15 }}>
            Every byte is hashed, replicated, and isolated to your workspace.
          </p>

          <div style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(min(260px, 100%), 1fr))",
            gap: 20,
          }}>
            {[
              {
                step: "01",
                title: "Split & Verify",
                body: "Uploads are sliced into configurable chunks, hashed with SHA-256, and written atomically to storage nodes.",
              },
              {
                step: "02",
                title: "Inspect Placement",
                body: "Open any file's Storage Map to see the exact nodes holding each chunk and monitor live replica health.",
              },
              {
                step: "03",
                title: "Search & Ask",
                body: "Background workers extract text and index dense + sparse embeddings into Qdrant for cited answers.",
              },
            ].map((item) => (
              <div
                key={item.step}
                className="ux-card-hover"
                style={{
                  background: "var(--color-paper-white)",
                  border: "1px solid var(--color-steel-border)",
                  borderRadius: "var(--r-lg)",
                  padding: 24,
                }}
              >
                <span style={{
                  display: "inline-block",
                  fontFamily: "var(--f-mono)",
                  fontSize: 12,
                  fontWeight: 600,
                  padding: "2px 8px",
                  borderRadius: "var(--r-sm)",
                  background: "var(--color-hiring-lime)",
                  marginBottom: 14,
                }}>
                  {item.step}
                </span>
                <h3 style={{ fontFamily: "var(--f-display)", fontSize: 20, fontWeight: 600, marginBottom: 8 }}>
                  {item.title}
                </h3>
                <p style={{ fontSize: 14, lineHeight: "21px", color: "var(--color-slate-muted)" }}>
                  {item.body}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Pricing & Dynamic PAYG Calculator */}
      <section id="pricing" className="landing-section" style={{ background: "var(--color-paper-white)", borderTop: "1px solid var(--color-drafting-line)" }}>
        <div style={{ maxWidth: 1024, margin: "0 auto" }}>
          <h2 style={{
            fontFamily: "var(--f-display)",
            fontSize: "clamp(24px, 4vw, 32px)",
            fontWeight: 600,
            letterSpacing: "-0.02em",
            marginBottom: 8,
          }}>
            Cluster plans or dynamic Pay-As-You-Go.
          </h2>
          <p style={{ color: "var(--color-slate-muted)", marginBottom: 32, fontSize: 15 }}>
            Pick a fixed replication tier or pay only for replicated GB and AI queries used.
          </p>

          <div style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))",
            gap: 16,
            marginBottom: 24,
          }}>
            {[
              { name: "Starter", price: "$0", specs: ["Up to 1x replication", "100 MB storage", "50 AI queries/mo"] },
              { name: "Pro", price: "$12", specs: ["Up to 3x replication", "5 GB storage", "1,000 AI queries/mo"], highlight: true },
              { name: "Cluster Scale", price: "$39", specs: ["Up to 5x replication", "50 GB storage", "100k AI queries/mo"] },
            ].map((tier) => (
              <div
                key={tier.name}
                className="ux-card-hover"
                style={{
                  background: tier.highlight ? "var(--color-mist-blue)" : "var(--color-soft-canvas)",
                  border: tier.highlight ? "2px solid var(--color-ux-black)" : "1px solid var(--color-steel-border)",
                  borderRadius: "var(--r-lg)",
                  padding: 22,
                }}
              >
                <div style={{ fontFamily: "var(--f-display)", fontSize: 18, fontWeight: 600, marginBottom: 6 }}>
                  {tier.name}
                </div>
                <div style={{ fontSize: 30, fontWeight: 700, fontFamily: "var(--f-mono)", marginBottom: 12 }}>
                  {tier.price}<span style={{ fontSize: 13, fontWeight: 400, color: "var(--color-slate-muted)" }}>/mo</span>
                </div>
                <ul style={{ listStyle: "none", fontSize: 13, color: "var(--color-slate-muted)", display: "flex", flexDirection: "column", gap: 6 }}>
                  {tier.specs.map((s) => <li key={s}>• {s}</li>)}
                </ul>
              </div>
            ))}
          </div>

          <div style={{
            background: "var(--color-soft-canvas)",
            border: "1px solid var(--color-steel-border)",
            borderRadius: "var(--r-lg)",
            padding: 24,
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))",
            gap: 24,
            alignItems: "center",
          }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ fontFamily: "var(--f-display)", fontSize: 18, fontWeight: 600 }}>
                Dynamic Pay-As-You-Go Estimator
              </div>
              <label style={{ fontSize: 13, color: "var(--color-slate-muted)" }}>
                Logical Storage: <strong>{calcGb} GB</strong>
                <input
                  type="range"
                  min={1}
                  max={100}
                  value={calcGb}
                  onChange={(e) => setCalcGb(Number(e.target.value))}
                  style={{ width: "100%", marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, color: "var(--color-slate-muted)" }}>
                Replication Factor: <strong>{calcRf}x</strong> ({calcGb * calcRf} GB physical)
                <input
                  type="range"
                  min={1}
                  max={5}
                  value={calcRf}
                  onChange={(e) => setCalcRf(Number(e.target.value))}
                  style={{ width: "100%", marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, color: "var(--color-slate-muted)" }}>
                AI Queries / month: <strong>{calcQueries}</strong>
                <input
                  type="range"
                  min={0}
                  max={5000}
                  step={100}
                  value={calcQueries}
                  onChange={(e) => setCalcQueries(Number(e.target.value))}
                  style={{ width: "100%", marginTop: 4 }}
                />
              </label>
            </div>

            <div style={{
              background: "var(--color-paper-white)",
              border: "1px solid var(--color-ux-black)",
              borderRadius: "var(--r-lg)",
              padding: 22,
              textAlign: "center",
            }}>
              <div style={{ fontSize: 12, color: "var(--color-slate-muted)", marginBottom: 6 }}>
                ESTIMATED DYNAMIC MONTHLY BILL
              </div>
              <div style={{ fontSize: 38, fontWeight: 700, fontFamily: "var(--f-mono)", marginBottom: 8 }}>
                ${(calcGb * calcRf * 0.05 + calcQueries * 0.002).toFixed(2)}
              </div>
              <div style={{ fontSize: 12, color: "var(--color-slate-muted)" }}>
                $0.05 / replicated GB · $0.002 / AI query
              </div>
            </div>
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
