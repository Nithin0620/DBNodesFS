# CI/CD & Monitoring Deep Dive (Easy Guide)

This guide explains two critical day-to-day workflows in plain English:
1. **How code goes from your laptop to Kubernetes safely (CI/CD + GitOps)**
2. **How you see everything happening inside the cluster (Monitoring, Logs, Traces & Alerts)**

---

## Part 1: CI/CD + GitOps Pipeline (Jenkins + AWS ECR + ArgoCD)

We split automation into two clear jobs:
- **CI (Continuous Integration) = Jenkins on `ops-1`:** Tests your code, scans for security bugs, builds Docker images, and saves them to AWS ECR.
- **CD (Continuous Delivery) = ArgoCD inside Kubernetes:** Watches Git and updates running pods automatically.

> **Why not let Jenkins run `kubectl apply` directly?**
> With **GitOps (ArgoCD)**, Jenkins never needs admin keys to your Kubernetes cluster! Git is always the single source of truth—if someone manually messes up a K8s setting, ArgoCD automatically fixes it back to match Git (`selfHeal`).

### Step-by-Step Flow of a Single `git push`

```mermaid
flowchart LR
    Dev["1. You run git push"] --> Webhook["2. GitHub triggers Jenkins"]
    Webhook --> Scan1["3. Gitleaks scans for leaked secrets"]
    Scan1 --> Build["4. pnpm build + typecheck"]
    Build --> Docker["5. Build 5 Docker images tagged sha-abc123"]
    Docker --> Scan2["6. Trivy scans images for CVEs"]
    Scan2 --> ECR["7. Push images to AWS ECR"]
    ECR --> GitOps["8. Jenkins updates image tag in kustomization.yaml"]
    GitOps --> Argo["9. ArgoCD detects Git change & syncs K8s"]
    Argo --> Rollout["10. Zero-downtime rolling update of pods"]
```

### What Images Jenkins Builds (All 5 DBNodesFS Services)
Using your existing Dockerfiles:
1. `Dockerfile.node` (`--build-arg APP=coordinator`) -> `dbnodesfs/coordinator:sha-<commit>`
2. `Dockerfile.node` (`--build-arg APP=worker`) -> `dbnodesfs/worker:sha-<commit>`
3. `Dockerfile.node` (`--build-arg APP=storage-node`) -> `dbnodesfs/storage-node:sha-<commit>`
4. `apps/embedder/Dockerfile` -> `dbnodesfs/embedder:sha-<commit>`
5. `Dockerfile.web` -> `dbnodesfs/web:sha-<commit>`

### Zero-Downtime Releases & Rollbacks
- **Rolling Update (Default for `coordinator`, `worker`, `web`):** Kubernetes starts a new pod, waits until `GET /health` returns `200 OK` (readiness probe), routes traffic to it, and *then* stops the old pod. Users never see an error.
- **Rolling Update for `storage-node` (StatefulSet):** Kubernetes updates **one storage pod at a time** (`storage-node-2` -> wait until healthy -> `storage-node-1` -> wait -> `storage-node-0`), so at least 2 of 3 replicas are *always* online during an upgrade!
- **Instant Rollback:** If a release breaks something, just run `git revert` on the tag commit (or click **Rollback** in ArgoCD) and Kubernetes switches back to the previous ECR image in seconds.

---

## Part 2: Complete Monitoring & Observability (MELT Stack)

Good monitoring answers **three different questions** using three different tools—all displayed inside **one Grafana UI** on `ops-1`:

| Pillar | Question It Answers | Tool We Use | Example in DBNodesFS |
| :--- | :--- | :--- | :--- |
| **Metrics** (Numbers over time) | *"Is something slow, full, or down right now?"* | **Prometheus** | Storage EC2 disk is 84% full; BullMQ queue has 250 waiting jobs |
| **Logs** (Text lines) | *"What exact error message happened?"* | **Grafana Loki** | Coordinator logged `502 Bad Gateway PUT /internal/chunks/9a3f...` |
| **Traces** (Request timeline) | *"Which exact service made this upload slow?"* | **Grafana Tempo** | Upload took 1.8s total: 0.2s chunking, 0.3s storage-node-1, 1.3s storage-node-2 |

### How OpenTelemetry Connects Everything

```mermaid
flowchart LR
    subgraph K8S["Kubernetes Cluster"]
        Apps["coordinator / worker / embedder\n(OTel SDK + Pino Logs + /metrics)"]
        Exporters["node_exporter + kube-state-metrics\n(plus Atlas / Cloud Redis / Qdrant Cloud dashboards)"]
        OTel["OpenTelemetry Collector\n(DaemonSet / Deployment)"]
        Apps --> OTel
        Exporters --> OTel
    end

    subgraph OPS["EC2: ops-1 (Monitoring Stack)"]
        Prom["Prometheus (Metrics)"]
        Loki["Grafana Loki (Logs)"]
        Tempo["Grafana Tempo (Traces)"]
        Grafana["Grafana UI (:3000)"]
        Alert["Alertmanager"]
        Prom & Loki & Tempo --> Grafana
        Prom --> Alert
    end

    OTel -->|OTLP Metrics| Prom
    OTel -->|OTLP Logs| Loki
    OTel -->|OTLP Traces| Tempo
    Alert --> Notify["Slack / Discord / Email"]
```

### Tracing One DBNodesFS File Upload End-to-End
Because DBNodesFS splits work across many services, **Distributed Tracing (OpenTelemetry + Tempo)** is a superpower here. A single `trace_id` follows one upload through every hop:

1. `web` sends `POST /files?filename=notes.pdf` -> `coordinator`
2. `coordinator` splits file into SHA-256 chunks and sends parallel `PUT /internal/chunks/:sha256` to `storage-node-0`, `storage-node-1`, `storage-node-2`
3. `coordinator` saves manifest in **MongoDB Atlas** and pushes an index job to **Managed Cloud Redis** (BullMQ)
4. `worker` picks up the job, extracts text, and calls `embedder` (`POST /embed`)
5. `worker` upserts dense + sparse vectors into **Qdrant Cloud**

In **Grafana Tempo**, you click one upload and see a waterfall chart showing the exact milliseconds spent in every single step above—and click one button to jump straight to the matching **Loki** logs for that exact `trace_id`!

---

## Part 3: Must-Have Grafana Dashboards & Alerts for DBNodesFS

### 4 Dashboards to Build in Grafana
1. **Cluster & EC2 Health:** CPU, RAM, Network, and **Disk Space per EC2** (especially `/data` on `k8s-storage-1..3`).
2. **DBNodesFS Storage Health:** Count of `healthy` / `draining` / `down` nodes, chunk PUT/GET latency, failed chunk writes, repair job count.
3. **AI Indexing Pipeline:** BullMQ waiting/active/failed jobs (exposed from `worker`), `embedder` inference latency, and outbound Atlas / Cloud Redis / Qdrant Cloud latency from OTel traces.
4. **API & Errors (RED Metrics):** Requests per second, Error rate (4xx/5xx), and p95 Duration on `coordinator`.

### 6 Essential Alertmanager Rules (Send to Discord / Slack)

| Alert Name | Trigger Condition | Why It Matters |
| :--- | :--- | :--- |
| `StorageNodeDown` | Any `storage-node` pod NotReady or heartbeat missing > 30s | Redundancy dropped (e.g., 3 -> 2 replicas); verify ASG replaces EC2 |
| `StorageDiskAlmostFull` | `/data` EBS volume usage > 80% on any storage EC2 | Uploads will start failing soon; scale EBS or add a 4th storage node |
| `BullMQJobsFailing` | `failed` job count increases in Redis | Text extraction, embedder, or Qdrant upsert is broken |
| `EmbedderHighMemory` | `embedder` container RAM > 85% of limit | Python ML model is close to OOM-kill |
| `CoordinatorHighErrorRate` | HTTP 5xx > 1% for 2 minutes | Users are hitting failed uploads/downloads/searches |
| `K8sNodeNotReady` | Any EC2 node `NotReady` for > 1 minute | Possible EC2 crash, Spot interruption, or network issue |
