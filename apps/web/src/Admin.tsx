import { useEffect, useState, type FormEvent } from "react";
import {
  api,
  getAdminBillingOverview,
  getAdminUsers,
  updateAdminUserSubscription,
  type AdminBillingOverview,
  type AdminUserRow,
} from "./api";

interface StorageNode {
  nodeId: string;
  advertiseUrl: string;
  status: "healthy" | "down" | "draining";
  chunkCount: number;
  usedBytes: number;
  freeBytes: number;
  lastHeartbeatAt: string;
}

interface Settings {
  replicationFactor: number;
  chunkSizeBytes: number;
  desiredNodeCount: number;
  updatedAt: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function StatusBadge({ status }: { status: StorageNode["status"] }) {
  const color =
    status === "healthy"
      ? "var(--c-primary)"
      : status === "draining"
        ? "var(--c-tertiary)"
        : "var(--c-error)";
  const bg =
    status === "healthy"
      ? "var(--c-neutral)"
      : status === "draining"
        ? "rgba(252,76,2,0.08)"
        : "rgba(192,57,43,0.08)";

  return (
    <span style={{
      display: "inline-flex",
      alignItems: "center",
      gap: 6,
      padding: "2px 10px",
      borderRadius: "var(--r-full)",
      fontSize: 12,
      fontWeight: 500,
      background: bg,
      color,
      border: "1px solid var(--c-border)",
      flexShrink: 0,
      whiteSpace: "nowrap",
    }}>
      <span style={{ width: 6, height: 6, borderRadius: "var(--r-full)", background: color }} />
      {status}
    </span>
  );
}

export default function Admin() {
  const [subTab, setSubTab] = useState<"nodes" | "billing">("nodes");
  const [nodes, setNodes] = useState<StorageNode[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [replicationFactor, setReplicationFactor] = useState("3");
  const [chunkSizeBytes, setChunkSizeBytes] = useState("4194304");
  const [desiredNodeCount, setDesiredNodeCount] = useState("3");
  const [billingOverview, setBillingOverview] = useState<AdminBillingOverview | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);

  async function loadNodes() {
    try {
      const data = await api<{ nodes: StorageNode[] }>("/nodes");
      setNodes(data.nodes);
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Failed to load nodes", isError: true });
    }
  }

  async function loadSettings() {
    try {
      const data = await api<{ settings: Settings }>("/admin/settings");
      setSettings(data.settings);
      setReplicationFactor(String(data.settings.replicationFactor));
      setChunkSizeBytes(String(data.settings.chunkSizeBytes));
      setDesiredNodeCount(String(data.settings.desiredNodeCount));
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Failed to load settings", isError: true });
    }
  }

  async function loadBilling() {
    try {
      const [ov, us] = await Promise.all([getAdminBillingOverview(), getAdminUsers()]);
      setBillingOverview(ov);
      setUsers(us.users);
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Failed to load billing overview", isError: true });
    }
  }

  useEffect(() => {
    void loadNodes();
    void loadSettings();
    void loadBilling();
    const timer = setInterval(() => void loadNodes(), 5000);
    return () => clearInterval(timer);
  }, []);

  async function changeUserPlan(
    userId: string,
    patch: { billingMode?: "plan" | "payg"; planId?: "free" | "pro" | "scale"; status?: "active" | "past_due" },
  ) {
    try {
      await updateAdminUserSubscription(userId, patch);
      setMessage({ text: "Updated user subscription", isError: false });
      await loadBilling();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Failed to update subscription", isError: true });
    }
  }

  async function setNodeStatus(nodeId: string, nextStatus: "healthy" | "draining") {
    try {
      await api(`/admin/nodes/${nodeId}`, "PATCH", { status: nextStatus });
      setMessage({ text: `Node ${nodeId} set to ${nextStatus}`, isError: false });
      await loadNodes();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Failed to update node", isError: true });
    }
  }

  async function saveSettings(e: FormEvent) {
    e.preventDefault();
    try {
      const updated = await api<{ settings: Settings }>("/admin/settings", "PUT", {
        replicationFactor: Number(replicationFactor),
        chunkSizeBytes: Number(chunkSizeBytes),
        desiredNodeCount: Number(desiredNodeCount),
      });
      setSettings(updated.settings);
      setMessage({ text: "Cluster settings updated", isError: false });
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Failed to save settings", isError: true });
    }
  }

  const healthyCount = nodes.filter((n) => n.status === "healthy").length;
  const totalChunks = nodes.reduce((s, n) => s + n.chunkCount, 0);
  const totalUsed = nodes.reduce((s, n) => s + n.usedBytes, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 style={{ fontFamily: "var(--f-serif)", fontSize: 28, fontWeight: 400, marginBottom: 4 }}>
            Infrastructure Console
          </h1>
          <p style={{ fontSize: 14, color: "var(--c-secondary)" }}>
            Monitor storage node heartbeats, drain or activate nodes, and configure cluster replication.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          {(["nodes", "billing"] as const).map((t) => (
            <button
              key={t}
              onClick={() => {
                setSubTab(t);
                if (t === "billing") void loadBilling();
              }}
              style={{
                height: 36,
                padding: "0 14px",
                borderRadius: "var(--r-md)",
                border: "1px solid var(--c-border)",
                background: subTab === t ? "var(--c-primary)" : "var(--c-surface)",
                color: subTab === t ? "var(--c-surface)" : "var(--c-primary)",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              {t === "nodes" ? "Nodes & Settings" : "Users & Billing"}
            </button>
          ))}
        </div>
      </div>

      {message && (
        <div style={{
          padding: "10px 14px",
          borderRadius: "var(--r-md)",
          background: message.isError ? "rgba(192,57,43,0.08)" : "var(--c-surface)",
          border: `1px solid ${message.isError ? "rgba(192,57,43,0.25)" : "var(--c-border)"}`,
          color: message.isError ? "var(--c-error)" : "var(--c-primary)",
          fontSize: 13,
        }}>
          {message.text}
        </div>
      )}

      {subTab === "billing" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          {billingOverview && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(160px, 100%), 1fr))", gap: 16 }}>
              <SummaryCard label="Monthly Recurring (MRR)" value={`$${billingOverview.mrrUsd.toFixed(2)}`} />
              <SummaryCard label="PAYG Accrued" value={`$${billingOverview.paygAccruedUsd.toFixed(2)}`} />
              <SummaryCard
                label="Paid / PAYG Users"
                value={`${billingOverview.planCounts.pro + billingOverview.planCounts.scale + billingOverview.planCounts.payg} / ${users.length}`}
              />
              <SummaryCard label="Replicated Storage" value={formatBytes(billingOverview.totalReplicatedBytes)} />
            </div>
          )}

          <div style={{
            background: "var(--c-surface)",
            border: "1px solid var(--c-border)",
            borderRadius: "var(--r-lg)",
            overflow: "hidden",
          }}>
            <div style={{ padding: "14px 18px", borderBottom: "1px solid var(--c-border)", fontWeight: 600, fontSize: 15 }}>
              Users &amp; Subscriptions
            </div>
            <div className="table-scroll">
            <table style={{ width: "100%", minWidth: 640, borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--c-border)", textAlign: "left", color: "var(--c-secondary)", fontSize: 12 }}>
                  <th style={{ padding: "10px 16px" }}>User</th>
                  <th style={{ padding: "10px 16px" }}>Plan / Mode</th>
                  <th style={{ padding: "10px 16px" }}>Replicated</th>
                  <th style={{ padding: "10px 16px" }}>AI Queries</th>
                  <th style={{ padding: "10px 16px" }}>Est. Bill</th>
                  <th style={{ padding: "10px 16px", textAlign: "right" }}>Controls</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} style={{ borderBottom: "1px solid var(--c-border)" }}>
                    <td style={{ padding: "10px 16px" }}>
                      <div style={{ fontWeight: 500 }}>{u.name}</div>
                      <div style={{ fontSize: 11, color: "var(--c-secondary)" }}>{u.email}</div>
                    </td>
                    <td style={{ padding: "10px 16px", fontFamily: "var(--f-mono)" }}>
                      {u.billingMode === "payg" ? "payg" : u.planId} ({u.status})
                    </td>
                    <td style={{ padding: "10px 16px", fontFamily: "var(--f-mono)" }}>
                      {formatBytes(u.replicatedBytes)}
                    </td>
                    <td style={{ padding: "10px 16px", fontFamily: "var(--f-mono)" }}>
                      {u.aiQueries}
                    </td>
                    <td style={{ padding: "10px 16px", fontFamily: "var(--f-mono)" }}>
                      ${u.estimatedBillUsd.toFixed(2)}
                    </td>
                    <td style={{ padding: "10px 16px", textAlign: "right" }}>
                      <div style={{ display: "inline-flex", gap: 6 }}>
                        <select
                          value={u.billingMode === "payg" ? "payg" : u.planId}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === "payg") {
                              void changeUserPlan(u.id, { billingMode: "payg" });
                            } else {
                              void changeUserPlan(u.id, { billingMode: "plan", planId: val as "free" | "pro" | "scale" });
                            }
                          }}
                          style={{
                            height: 28,
                            padding: "0 8px",
                            borderRadius: "var(--r-sm)",
                            border: "1px solid var(--c-border)",
                            fontSize: 12,
                          }}
                        >
                          <option value="free">Starter</option>
                          <option value="pro">Pro</option>
                          <option value="scale">Scale</option>
                          <option value="payg">PAYG</option>
                        </select>
                        <button
                          onClick={() =>
                            void changeUserPlan(u.id, { status: u.status === "active" ? "past_due" : "active" })
                          }
                          style={nodeBtn}
                        >
                          {u.status === "active" ? "Suspend" : "Activate"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>

          {billingOverview && billingOverview.recentEvents.length > 0 && (
            <div style={{
              background: "var(--c-surface)",
              border: "1px solid var(--c-border)",
              borderRadius: "var(--r-lg)",
              padding: 18,
            }}>
              <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 12 }}>Recent Billing Events</h3>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {billingOverview.recentEvents.map((ev) => (
                  <div
                    key={ev._id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 6,
                      fontSize: 13,
                      padding: "8px 10px",
                      borderRadius: "var(--r-sm)",
                      background: "var(--c-neutral)",
                      wordBreak: "break-word",
                    }}
                  >
                    <span>
                      <strong>{ev.email}</strong> → {ev.planId} ({ev.billingMode})
                    </span>
                    <span style={{ fontFamily: "var(--f-mono)" }}>
                      ${ev.amountUsd.toFixed(2)} · {new Date(ev.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
      <div style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(min(160px, 100%), 1fr))",
        gap: 16,
      }}>
        <SummaryCard label="Healthy Nodes" value={`${healthyCount} / ${nodes.length}`} />
        <SummaryCard label="Stored Chunk Replicas" value={String(totalChunks)} />
        <SummaryCard label="Cluster Disk Used" value={formatBytes(totalUsed)} />
        <SummaryCard label="Replication Target" value={`${settings?.replicationFactor ?? "-"}x`} />
      </div>

      <div>
        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 12 }}>Storage Nodes</h2>
        {nodes.length === 0 ? (
          <div style={{
            background: "var(--c-surface)",
            border: "1px solid var(--c-border)",
            borderRadius: "var(--r-lg)",
            padding: 36,
            textAlign: "center",
            color: "var(--c-secondary)",
            fontSize: 14,
          }}>
            No storage nodes registered yet.
          </div>
        ) : (
          <div style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(min(290px, 100%), 1fr))",
            gap: 16,
          }}>
            {nodes.map((node) => {
              const capacity = node.usedBytes + node.freeBytes;
              const pct = capacity > 0 ? Math.min(100, Math.round((node.usedBytes / capacity) * 100)) : 0;
              return (
                <div
                  key={node.nodeId}
                  style={{
                    background: "var(--c-surface)",
                    border: "1px solid var(--c-border)",
                    borderRadius: "var(--r-lg)",
                    padding: 20,
                    display: "flex",
                    flexDirection: "column",
                    gap: 14,
                    minWidth: 0,
                    overflow: "hidden",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontFamily: "var(--f-mono)", fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}>
                        {node.nodeId}
                      </div>
                      <div
                        title={node.advertiseUrl}
                        style={{
                          fontFamily: "var(--f-mono)",
                          fontSize: 11,
                          lineHeight: "16px",
                          color: "var(--c-secondary)",
                          overflowWrap: "anywhere",
                          wordBreak: "break-word",
                          marginTop: 2,
                        }}
                      >
                        {node.advertiseUrl}
                      </div>
                    </div>
                    <StatusBadge status={node.status} />
                  </div>

                  <div>
                    <div style={{
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 6,
                      fontSize: 12,
                      color: "var(--c-secondary)",
                      marginBottom: 6,
                    }}>
                      <span>Disk: {formatBytes(node.usedBytes)} used</span>
                      <span>{formatBytes(node.freeBytes)} free</span>
                    </div>
                    <div style={{
                      height: 6,
                      borderRadius: "var(--r-full)",
                      background: "var(--c-neutral)",
                      overflow: "hidden",
                      border: "1px solid var(--c-border)",
                    }}>
                      <div style={{
                        width: `${pct}%`,
                        height: "100%",
                        background: node.status === "down" ? "var(--c-error)" : "var(--c-primary)",
                      }} />
                    </div>
                  </div>

                  <div style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    fontSize: 12,
                    color: "var(--c-secondary)",
                    borderTop: "1px solid var(--c-border)",
                    paddingTop: 12,
                  }}>
                    <span style={{ fontFamily: "var(--f-mono)" }}>
                      {node.chunkCount} chunks · {new Date(node.lastHeartbeatAt).toLocaleTimeString()}
                    </span>

                    {node.status === "healthy" ? (
                      <button
                        onClick={() => void setNodeStatus(node.nodeId, "draining")}
                        style={nodeBtn}
                      >
                        Drain
                      </button>
                    ) : node.status === "draining" ? (
                      <button
                        onClick={() => void setNodeStatus(node.nodeId, "healthy")}
                        style={{ ...nodeBtn, background: "var(--c-primary)", color: "var(--c-neutral)" }}
                      >
                        Activate
                      </button>
                    ) : (
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ color: "var(--c-error)", fontFamily: "var(--f-mono)" }}>offline</span>
                        <button
                          onClick={() => void setNodeStatus(node.nodeId, "healthy")}
                          style={nodeBtn}
                        >
                          Activate
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div style={{
        background: "var(--c-surface)",
        border: "1px solid var(--c-border)",
        borderRadius: "var(--r-lg)",
        padding: 24,
        width: "100%",
        maxWidth: 520,
      }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Cluster Settings</h2>
        <form onSubmit={(e) => void saveSettings(e)} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Field
            label="Replication Factor"
            value={replicationFactor}
            onChange={setReplicationFactor}
            min={1}
          />
          <Field
            label={`Chunk Size in Bytes (${formatBytes(Number(chunkSizeBytes) || 0)})`}
            value={chunkSizeBytes}
            onChange={setChunkSizeBytes}
            min={1024}
            step={1024}
          />
          <Field
            label="Desired Nodes"
            value={desiredNodeCount}
            onChange={setDesiredNodeCount}
            min={1}
            max={20}
          />

          {settings && (
            <div style={{ fontSize: 12, color: "var(--c-secondary)", fontFamily: "var(--f-mono)" }}>
              Last updated: {new Date(settings.updatedAt).toLocaleString()}
            </div>
          )}

          <button
            type="submit"
            style={{
              height: 40,
              padding: "0 18px",
              borderRadius: "var(--r-full)",
              border: "none",
              background: "var(--c-primary)",
              color: "var(--c-neutral)",
              fontSize: 14,
              fontWeight: 500,
              cursor: "pointer",
              alignSelf: "flex-start",
              marginTop: 4,
            }}
          >
            Save Settings
          </button>
        </form>
      </div>
        </>
      )}
    </div>
  );
}

function SummaryCard({ label, value }: { label: string; value: string }) {
  return (
    <div style={{
      background: "var(--c-surface)",
      border: "1px solid var(--c-border)",
      borderRadius: "var(--r-lg)",
      padding: 18,
    }}>
      <div style={{ fontSize: 12, color: "var(--c-secondary)", marginBottom: 6 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, fontFamily: "var(--f-mono)" }}>{value}</div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  min,
  max,
  step,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <div>
      <label style={{ display: "block", fontSize: 13, color: "var(--c-secondary)", marginBottom: 6, fontWeight: 500 }}>
        {label}
      </label>
      <input
        type="number"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        min={min}
        max={max}
        step={step}
        style={{
          width: "100%",
          height: 40,
          padding: "0 14px",
          borderRadius: "var(--r-full)",
          border: "1px solid var(--c-border)",
          background: "var(--c-surface)",
          fontSize: 14,
          outline: "none",
        }}
      />
    </div>
  );
}

const nodeBtn: React.CSSProperties = {
  height: 28,
  padding: "0 12px",
  borderRadius: "var(--r-full)",
  border: "1px solid var(--c-border)",
  background: "var(--c-surface)",
  color: "var(--c-primary)",
  fontSize: 12,
  fontWeight: 500,
  cursor: "pointer",
};
