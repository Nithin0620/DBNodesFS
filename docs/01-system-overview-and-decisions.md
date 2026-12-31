# 01 — System Overview, End-to-End Flows & Design Decisions

This chapter explains **how DBNodesFS works as a complete system**, shows **both high-level and low-level diagrams** for every major flow (code-to-production, file upload, file download, AI search & chat), and documents **every major engineering decision and why we made it**.

---

## 1. High-Level System Architecture

DBNodesFS separates **metadata** (catalog), **raw file bytes** (replicated storage servers), **AI vectors** (semantic/keyword index), and **background compute** (async workers):

```mermaid
flowchart TB
    Browser["User Browser"] -->|HTTPS 443| Ingress["NGINX Ingress + cert-manager TLS"]

    subgraph AWS_VPC["AWS VPC (10.0.0.0/16 - ap-southeast-2)"]
        subgraph OPS["EC2: ops-1 (c7i-flex.large, 4 GB)"]
            Jenkins["Jenkins CI + Gitleaks + Docker + Trivy"]
            LGTM["Grafana + Prometheus + Loki + Tempo + Alertmanager"]
        end

        subgraph MASTER["EC2: k8s-master-1 (m7i-flex.large, 8 GB, role=app)"]
            CP["kubeadm Control Plane + Calico + ArgoCD + ESO + KEDA + Cluster Autoscaler + Velero"]
            Ingress
            Web["web (2x Nginx + React)"]
            Coord["coordinator (2x Express API)"]
            Worker["worker (BullMQ + KEDA)"]
            Embed["embedder (FastAPI FastEmbed)"]
            OTelGW["otel-gateway + kube-state-metrics"]
        end

        subgraph ASG["AWS Storage ASG (role=storage, 1..2x t3.small)"]
            S1["Storage EC2 #1 -> storage-node pods + 20 Gi gp3 EBS"]
            S2["Storage EC2 #2 -> storage-node pods + 20 Gi gp3 EBS"]
        end
    end

    subgraph MANAGED["Managed External Cloud Services"]
        Atlas[("MongoDB Atlas\n(Catalog & Manifests)")]
        Redis[("Managed Cloud Redis\n(BullMQ Queues)")]
        Qdrant[("Qdrant Cloud\n(Dense + Sparse Vectors)")]
        LLM["LLM API\n(gemini-2.5-flash)"]
        Google["Google OAuth\n(Sign-In Verification)"]
    end

    subgraph AWS_SERVICES["AWS Platform Services"]
        ECR["AWS ECR (5 Repos)"]
        SM["AWS Secrets Manager (dbnodesfs/prod)"]
        SSM["AWS SSM (/dbnodesfs/kubeadm-join)"]
        S3["AWS S3 (TF State + Velero Backups)"]
    end

    Ingress --> Web
    Ingress --> Coord
    Web -->|/api/ proxy| Coord
    Coord --> Atlas & Redis & Qdrant & LLM & Google & Embed
    Coord -->|PUT/GET chunks| S1 & S2
    Worker --> Atlas & Redis & Qdrant & Embed
    Worker -->|GET/PUT/DELETE repair & GC| S1 & S2
    Jenkins -->|Push images| ECR
    Jenkins -->|Bump newTag| GitHub["GitHub (main)"]
    GitHub -->|Pull sync| CP
    SM -.->|ESO sync| CP
    SSM -.->|Auto-join| ASG
    CP -.->|Velero backups| S3
    OTelGW -->|Metrics/Traces| LGTM
    S1 & S2 -.->|OTel Agent Logs/Metrics| LGTM
```

---

## 2. How a Code Change Goes Into Production

### 2A. High-Level Deployment Flow

```mermaid
flowchart LR
    Dev["Developer\ngit push main"] --> GH["GitHub Repo"]
    GH --> Jenkins["Jenkins CI (ops-1)\nScan -> Build -> Docker -> Trivy"]
    Jenkins -->|Push sha-commit| ECR["AWS ECR\n(5 Private Repos)"]
    Jenkins -->|Commit newTag\nwith skip ci| GH
    GH -->|Poll every 3m| Argo["ArgoCD (k8s-master-1)\nCompares Git vs Cluster"]
    Argo -->|Rolling Update| K8s["Kubernetes Cluster\nPulls ECR + Secrets Manager"]
    K8s --> Live["Live HTTPS Users\ndbnodefs.ssh.net.in"]
```

### 2B. Low-Level Code-to-Production Sequence Diagram

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant GH as GitHub (main)
    participant J as Jenkins (ops-1)
    participant SM as AWS Secrets Manager
    participant ECR as AWS ECR
    participant Argo as ArgoCD (k8s-master-1)
    participant K8s as Kubernetes (dbnodesfs)
    participant Ing as NGINX Ingress

    Dev->>GH: git push origin main
    J->>GH: Checkout main (manual Build Now or Poll SCM)
    J->>J: Stage 1: Check commit msg for "[skip ci]"
    J->>J: Stage 2: gitleaks detect (block leaked secrets)
    J->>J: Stage 3: pnpm install --frozen-lockfile && pnpm build && web typecheck
    J->>SM: aws secretsmanager get-secret-value (via ops-1 IAM Role) for GOOGLE_CLIENT_ID
    J->>J: Stage 4: Build 5 Docker images tagged sha-<short> (deploy/docker/Dockerfile.*)
    J->>J: Stage 5: trivy image --severity CRITICAL on all 5 images
    J->>ECR: aws ecr get-login-password (IAM Role) + docker push 5 images
    J->>GH: Update newTag in deploy/k8s/overlays/prod/kustomization.yaml + push "[skip ci]"
    Note over J,GH: Jenkins stops here — it NEVER touches Kubernetes directly!
    Argo->>GH: Polls deploy/k8s/overlays/prod (every ~3 min)
    Argo->>Argo: Renders Kustomize YAML & detects tag diff (OutOfSync)
    Argo->>K8s: Applies updated Deployments & StatefulSet (preserves storage-node replicas)
    K8s->>ECR: Pulls sha-<short> images using ecr-registry secret (refreshed every 6h)
    K8s->>K8s: Mounts ConfigMap + dbnodesfs-secrets (synced by ESO from Secrets Manager)
    K8s->>K8s: RollingUpdate: starts new pod -> waits for GET /health 200 -> swaps traffic -> stops old pod
    Ing->>K8s: Serves live traffic over Let's Encrypt HTTPS
```

---

## 3. How Live User Requests Travel End-to-End

### 3A. File Upload Flow (High-Level + Low-Level Resumable & Failover Sequence)

**High-Level:**
`Browser -> NGINX Ingress -> web (/api/) -> coordinator -> splits chunks -> SHA-256 -> writes replicated chunks to storage-nodes (with failover!) -> saves manifest in MongoDB Atlas -> queues index job in Redis -> worker extracts text -> embedder computes vectors -> Qdrant Cloud stores vectors.`

```mermaid
sequenceDiagram
    actor User as Browser (React UI)
    participant Ing as NGINX Ingress (TLS)
    participant Web as web (Nginx)
    participant C as coordinator (Express)
    participant Mongo as MongoDB Atlas
    participant S0 as storage-node-0 (EC2 #1)
    participant S1 as storage-node-1 (EC2 #2)
    participant Redis as Managed Redis (BullMQ)
    participant W as worker
    participant Emb as embedder (FastAPI)
    participant Q as Qdrant Cloud

    User->>Ing: POST /api/uploads/init (filename, size, idempotencyKey)
    Ing->>Web: HTTP /api/uploads/init
    Web->>C: Proxy /uploads/init (Bearer JWT)
    C->>C: Verify JWT + check Plan/PAYG quota
    C->>Mongo: Create or resume File (status="uploading")
    C-->>User: 201 { uploadId, chunkSizeBytes, uploadedChunks }

    loop For each chunk index 0..N-1 (skipped if already uploaded)
        User->>C: PUT /api/uploads/:id/chunks/:i (raw bytes)
        C->>C: Compute SHA-256 + chooseNodes(healthy, RF, i)
        par Parallel PUT with 5s timeout
            C->>S0: PUT /internal/chunks/:sha256 (verify hash -> .tmp -> atomic rename)
            C->>S1: PUT /internal/chunks/:sha256 (verify hash -> .tmp -> atomic rename)
        end
        Note over C,S1: If a node dies/hangs -> mark down, fail over to spare node or commit on write quorum
        C->>Mongo: Persist chunk { index, sha256, size, nodeIds }
        C-->>User: 200 { index, sha256, nodeIds }
    end

    User->>C: POST /api/uploads/:id/complete ({ sha256 })
    C->>Mongo: Verify all chunks present -> flip status="committed" + update UsageLedger
    C->>Redis: Enqueue index-file job (QUEUE_INDEX)
    C-->>User: 201 { file }

    Note over Redis,Q: Asynchronous AI Indexing Pipeline (never blocks upload!)
    Redis->>W: Deliver index-file job
    W->>S0: GET /internal/chunks/:sha256 (reassemble file bytes)
    W->>W: Extract text (PDF/DOCX/TXT/MD/JSON) + slice 512-char chunks (64 overlap)
    W->>Mongo: Save TextChunk documents
    W->>Emb: POST /embed/dense (384-d) & POST /embed/sparse (BM25)
    W->>Q: Upsert points { dense, sparse, payload: { fileId, workspaceId, chunkIndex, text } }
    W->>Mongo: Update File indexStatus="indexed"
```

---

### 3B. File Download Flow (SHA-256 Verified Fallback)

```mermaid
sequenceDiagram
    actor User as Browser
    participant C as coordinator
    participant Mongo as MongoDB Atlas
    participant S0 as storage-node-0
    participant S1 as storage-node-1

    User->>C: GET /api/files/:id/download (Bearer JWT)
    C->>Mongo: Fetch File manifest + check workspaceId ownership
    C->>Mongo: Fetch healthy & draining StorageNodes
    loop For each chunk in file.chunks
        C->>S0: GET /internal/chunks/:sha256 (5s timeout)
        alt S0 succeeds AND sha256(bytes) === chunk.sha256
            S0-->>C: Verified chunk bytes
        else S0 dead, hung, or corrupt hash
            C->>S1: Fallback GET /internal/chunks/:sha256 (5s timeout)
            S1-->>C: Verified chunk bytes
        end
    end
    C->>Mongo: Increment UsageLedger downloadBytes
    C-->>User: 200 Attachment (reassembled byte-exact file)
```

---

### 3C. AI Hybrid Search & Streaming Chat Flow (RAG + Citations)

```mermaid
sequenceDiagram
    actor User as Browser (Search & Chat UI)
    participant C as coordinator
    participant Mongo as MongoDB Atlas
    participant Emb as embedder (FastAPI)
    participant Q as Qdrant Cloud
    participant LLM as LLM API (gemini-2.5-flash)

    User->>C: POST /api/chat/sessions/:id/messages?stream=1 ({ content, fileIds })
    C->>Mongo: Verify ChatSession ownership + check/increment AI query quota
    Note over C: If message < 80 chars, combines previous user turn for better retrieval
    par Compute query embeddings
        C->>Emb: POST /embed/dense
        C->>Emb: POST /embed/sparse
    end
    C->>Q: Query API: prefetch(dense) + prefetch(sparse) -> RRF fusion\nwith strict pre-filter { workspaceId, optional fileIds }
    Q-->>C: Top-K ranked chunks + scores + payloads
    C->>Mongo: Resolve filenames for citations
    C-->>User: SSE event: "citations" ([1] filename chunk #...)
    C->>LLM: POST /chat/completions (stream=true, history + context snippets)
    loop Token stream
        LLM-->>C: Token delta
        C-->>User: SSE event: "delta" ({ text })
    end
    C->>Mongo: Append user & assistant messages + citations to ChatSession
    C-->>User: SSE event: "done"
```

---

## 4. Every Major Engineering Decision & Why We Made It

| # | Decision | What We Chose | Why (Tradeoffs & Reasoning) |
| :-: | :--- | :--- | :--- |
| **1** | **Metadata vs File Bytes** | MongoDB stores manifests only; raw bytes live on `storage-node` EBS disks | MongoDB GridFS mixes catalog and bulk storage and can't demonstrate real distributed chunk placement, replication, or node failure. Keeping Mongo as the catalog mirrors real S3 / HDFS / GFS designs. |
| **2** | **Content-Addressed Chunks** | Chunk file paths are `chunks/<sha256[0..2]>/<sha256>` | Built-in integrity verification (corrupt bytes fail SHA-256 immediately), idempotent `PUT` retries, and automatic chunk deduplication. Two-hex-char directory sharding prevents millions of files in one folder. |
| **3** | **Atomic Chunk Writes** | Write to `<dest>.<pid>.tmp`, then `rename()` | A crash or `SIGKILL` mid-write can never leave a half-written corrupt chunk at the final SHA-256 path. |
| **4** | **Deterministic Round-Robin Placement** | `chooseNodes(nodes, factor, chunkIndex)` | Pure, zero-state, easy-to-test function that distributes chunks evenly across healthy nodes without needing a complex consistent-hashing ring. |
| **5** | **Mid-Upload Failover + Resumable Sessions** | 5s timeouts, spare failover, quorum writes, two-phase `uploading -> committed`, `idempotencyKey`, orphan sweeper | Lets uploads survive **any** storage node (`SIGKILL`/`SIGSTOP`) or **coordinator** (`SIGKILL`) dying mid-upload without returning `502` or leaking orphan chunks. |
| **6** | **Managed Atlas + Redis + Qdrant, Self-Hosted Storage EC2s** | Cloud-managed databases + dedicated AWS EC2s for `storage-node` | Saves EC2 RAM, preserves catalog/vectors across `terraform destroy`, while still running real multi-EC2 replicated disk storage on AWS EBS. |
| **7** | **4 EC2s = 8 vCPUs (`ops-1`, `k8s-master-1`, 2× `storage`)** | `c7i-flex.large` + `m7i-flex.large` (8 GB) + 2× `t3.small` | Fits 100% inside AWS Free Plan's 8-vCPU cap while keeping **all** DevOps tools (Jenkins, Grafana stack, `kubeadm`, ArgoCD, ASG, EBS CSI, Velero). Apps run on the untainted 8 GB master with strict CPU/RAM limits. |
| **8** | **Monitoring + Jenkins on `ops-1` (Outside K8s)** | Dedicated `ops-1` EC2 running Docker Compose | Monitoring stays alive to capture logs and fire alerts even if the entire K8s cluster crashes; Jenkins Docker builds cannot OOM-kill `etcd`. |
| **9** | **`topologySpreadConstraints` + `nodeTaintsPolicy: Honor`** | Replaced hard `podAntiAffinity` on `storage-node` | Lets `Desired Nodes = 1` shrink to 1 EC2, `2` spread 1+1 across 2 EC2s, and `3..5` spread evenly across 2 EC2s (inside 8 vCPUs) without getting blocked by terminating Cluster Autoscaler ghost nodes. |
| **10** | **Admin UI `Desired Nodes` -> K8s Scale API** | `coordinator` patches `statefulsets/storage-node/scale` via least-privilege RBAC + ArgoCD `ignoreDifferences` | Gives true live scaling from the browser while Cluster Autoscaler handles AWS EC2 scaling (`1 <-> 2`) cleanly with zero AWS SDK code inside `coordinator`. |
| **11** | **GitOps Pull CD (Jenkins -> ECR -> Git -> ArgoCD)** | Jenkins never holds `kubeconfig`; ArgoCD pulls from GitHub | Smaller security blast radius, full Git audit trail, automatic drift healing (`selfHeal`), and 1-command `git revert` rollbacks. |
| **12** | **IAM Instance Profiles Everywhere** | Zero static AWS Access Keys in Jenkins, ESO, EBS CSI, Cluster Autoscaler, or Velero | Eliminates leaked long-lived AWS keys; AWS rotates temporary IMDSv2 credentials automatically. |
| **13** | **Hybrid Dense + Sparse Search + ACL Pre-Filter** | `bge-small-en-v1.5` + `Qdrant/bm25` + RRF + `workspaceId` filter | Dense vectors catch meaning (*"how do nodes heal?"*), sparse BM25 catches exact terms (*"`QUORUM_FAILED`"*), and pre-filtering guarantees unauthorized chunks never reach the LLM. |
| **14** | **ESM `--import` Telemetry Hook** | `node --import ./packages/shared/dist/telemetry.js` in `Dockerfile.node` | Ensures OpenTelemetry monkey-patches `express`, `http`, `mongoose`, and `ioredis` *before* ESM imports run, with zero boilerplate in app source files and zero overhead in local dev. |
