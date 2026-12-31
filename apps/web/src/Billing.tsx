import { useEffect, useState } from "react";
import { checkoutBilling, getBillingSummary, type BillingSummary } from "./api";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function Billing() {
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; isError: boolean } | null>(null);

  async function load() {
    try {
      setSummary(await getBillingSummary());
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Failed to load billing", isError: true });
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function choose(billingMode: "plan" | "payg", planId?: "free" | "pro" | "scale") {
    setBusy(true);
    setMsg(null);
    try {
      await checkoutBilling(billingMode, planId);
      setMsg({
        text: billingMode === "payg" ? "Switched to Pay-As-You-Go dynamic billing." : `Activated ${planId} plan.`,
        isError: false,
      });
      await load();
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Checkout failed", isError: true });
    } finally {
      setBusy(false);
    }
  }

  if (!summary) {
    return <p style={{ color: "var(--c-secondary)", fontSize: 14 }}>Loading billing...</p>;
  }

  const { subscription, plan, usage, estimatedBillUsd, plans, paygRates } = summary;
  const isPayg = subscription.billingMode === "payg";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <h1 style={{ fontFamily: "var(--f-display)", fontSize: 28, fontWeight: 600, marginBottom: 4 }}>
          Plans &amp; Usage Billing
        </h1>
        <p style={{ color: "var(--c-secondary)", fontSize: 14 }}>
          Choose a fixed cluster tier or switch to dynamic Pay-As-You-Go metered by replicated GB and AI queries.
        </p>
      </div>

      {msg && (
        <div style={{
          padding: "10px 14px",
          borderRadius: "var(--r-md)",
          background: msg.isError ? "rgba(227,5,81,0.08)" : "var(--color-hiring-lime)",
          border: "1px solid var(--c-border)",
          color: msg.isError ? "var(--c-error)" : "var(--c-primary)",
          fontSize: 13,
          fontWeight: 500,
        }}>
          {msg.text}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(160px, 100%), 1fr))", gap: 16 }}>
        <Metric
          label="Active Billing"
          value={isPayg ? "Pay-As-You-Go" : plan.name}
          sub={subscription.status}
        />
        <Metric
          label={`Estimated Bill (${usage.month})`}
          value={`$${estimatedBillUsd.toFixed(2)}`}
          sub={isPayg ? "metered live" : "fixed monthly"}
        />
        <Metric
          label="Replicated Storage"
          value={formatBytes(usage.replicatedBytes)}
          sub={`Logical: ${formatBytes(usage.logicalBytes)}`}
        />
        <Metric
          label="AI Queries"
          value={String(usage.aiQueries)}
          sub={isPayg ? `$${paygRates.perAiQueryUsd}/query` : `Limit: ${plan.aiQueriesLimit}`}
        />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))", gap: 16 }}>
        {(["free", "pro", "scale"] as const).map((pid) => {
          const p = plans[pid];
          const active = !isPayg && subscription.planId === pid;
          return (
            <div
              key={pid}
              style={{
                background: "var(--c-surface)",
                border: active ? "2px solid var(--c-primary)" : "1px solid var(--c-border)",
                borderRadius: "var(--r-lg)",
                padding: 20,
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: 16,
              }}
            >
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <span style={{ fontFamily: "var(--f-display)", fontSize: 18, fontWeight: 600 }}>{p.name}</span>
                  {active && (
                    <span style={{
                      fontSize: 11,
                      padding: "2px 8px",
                      borderRadius: "var(--r-full)",
                      background: "var(--color-hiring-lime)",
                      fontWeight: 600,
                    }}>
                      Active
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 28, fontWeight: 700, fontFamily: "var(--f-mono)", marginBottom: 10 }}>
                  ${p.priceMonthlyUsd}<span style={{ fontSize: 13, fontWeight: 400, color: "var(--c-secondary)" }}>/mo</span>
                </div>
                <ul style={{ listStyle: "none", fontSize: 13, color: "var(--c-secondary)", display: "flex", flexDirection: "column", gap: 6 }}>
                  <li>Up to {p.maxReplicationFactor}x replication</li>
                  <li>{formatBytes(p.storageQuotaBytes)} logical storage</li>
                  <li>{p.aiQueriesLimit.toLocaleString()} AI queries/mo</li>
                </ul>
              </div>

              <button
                disabled={busy || active}
                onClick={() => void choose("plan", pid)}
                className={active ? "ux-btn-secondary" : "ux-btn-primary"}
                style={{ height: 38, fontSize: 13, opacity: busy || active ? 0.65 : 1 }}
              >
                {active ? "Current Plan" : `Select ${p.name}`}
              </button>
            </div>
          );
        })}

        <div
          style={{
            background: isPayg ? "var(--color-mist-blue)" : "var(--c-surface)",
            border: isPayg ? "2px solid var(--c-primary)" : "1px solid var(--c-border)",
            borderRadius: "var(--r-lg)",
            padding: 20,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <span style={{ fontFamily: "var(--f-display)", fontSize: 18, fontWeight: 600 }}>Pay-As-You-Go</span>
              {isPayg && (
                <span style={{
                  fontSize: 11,
                  padding: "2px 8px",
                  borderRadius: "var(--r-full)",
                  background: "var(--color-hiring-lime)",
                  fontWeight: 600,
                }}>
                  Active
                </span>
              )}
            </div>
            <div style={{ fontSize: 22, fontWeight: 700, fontFamily: "var(--f-mono)", marginBottom: 10 }}>
              Dynamic
            </div>
            <ul style={{ listStyle: "none", fontSize: 13, color: "var(--c-secondary)", display: "flex", flexDirection: "column", gap: 6 }}>
              <li>Any replication up to cluster nodes</li>
              <li>${paygRates.perReplicatedGbUsd} / replicated GB</li>
              <li>${paygRates.perDownloadGbUsd} / egress GB · ${paygRates.perAiQueryUsd} / AI query</li>
            </ul>
          </div>

          <button
            disabled={busy || isPayg}
            onClick={() => void choose("payg")}
            className={isPayg ? "ux-btn-secondary" : "ux-btn-primary"}
            style={{ height: 38, fontSize: 13, opacity: busy || isPayg ? 0.65 : 1 }}
          >
            {isPayg ? "Current Mode" : "Enable Dynamic Billing"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Metric({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div style={{
      background: "var(--c-surface)",
      border: "1px solid var(--c-border)",
      borderRadius: "var(--r-lg)",
      padding: 18,
    }}>
      <div style={{ fontSize: 12, color: "var(--c-secondary)", marginBottom: 6 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, fontFamily: "var(--f-mono)" }}>{value}</div>
      <div style={{ fontSize: 12, color: "var(--c-secondary)", marginTop: 4 }}>{sub}</div>
    </div>
  );
}
