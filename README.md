# DBNodesFS

**An S3-like distributed replicated file store with an AI hybrid-search & streaming RAG chat layer — built to survive any node dying mid-upload and deployed end-to-end on AWS EC2 + Kubernetes (`kubeadm`) + Jenkins + ArgoCD + OpenTelemetry/Grafana.**

[![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Embedder-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-kubeadm%20v1.32-326CE5?logo=kubernetes&logoColor=white)](https://kubernetes.io/)
[![Terraform](https://img.shields.io/badge/Terraform-AWS%20IaC-7B42BC?logo=terraform&logoColor=white)](https://www.terraform.io/)
[![ArgoCD](https://img.shields.io/badge/GitOps-ArgoCD-EF7B4D?logo=argo&logoColor=white)](https://argo-cd.readthedocs.io/)
[![Grafana](https://img.shields.io/badge/Observability-OTel%20%2B%20Grafana%20LGTM-F46800?logo=grafana&logoColor=white)](https://grafana.com/)

**Live Production Deployment:** `https://dbnodefs.ssh.net.in` · **API Health:** `https://dbnodefs-api.ssh.net.in/health` · **[Full 9-Chapter Handbook -> `docs/`](docs/README.md)**

<p align="center">
  <img src="docs/images/system/Home.png" alt="DBNodesFS Landing Page" width="100%" />
</p>

> Educational distributed-systems and DevOps project — engineered end-to-end with real fault injection, deterministic chaos tests, multi-EC2 Kubernetes orchestration, GitOps delivery, Zero-Trust networking, and full MELT observability.

---

## Table of Contents

1. [Key Highlights](#-key-highlights)
2. [System Architecture](#-system-architecture)
3. [Application Showcase (User & Admin UI)](#-application-showcase-user--admin-ui)
4. [Distributed Storage Engine & Mid-Upload Fault Tolerance](#-distributed-storage-engine--mid-upload-fault-tolerance)
5. [Automated Chaos & Resilience Tests (9 Proofs)](#-automated-chaos--resilience-tests-9-proofs)
6. [AI Hybrid Retrieval & Streaming RAG Chat](#-ai-hybrid-retrieval--streaming-rag-chat)
7. [Production AWS + Kubernetes + GitOps Deployment](#-production-aws--kubernetes--gitops-deployment)
8. [CI/CD Pipeline, GitOps & Observability Showcase](#-cicd-pipeline-gitops--observability-showcase)
9. [Complete Technology & Tool Stack](#-complete-technology--tool-stack)
10. [Repository Structure](#-repository-structure)
11. [Run Locally](#-run-locally)
12. [Deploy to AWS From Scratch](#-deploy-to-aws-from-scratch)
13. [Full Documentation Index](#-full-documentation-index)

---

## Key Highlights

- **Content-Addressed Replicated Storage:** Splits files into configurable chunks (`CHUNK_SIZE_BYTES`), SHA-256 hashes every chunk, writes atomically (`.tmp` -> `rename`), and replicates full chunks across `REPLICATION_FACTOR` healthy storage nodes via deterministic round-robin placement. MongoDB Atlas stores **only manifests** (never file bytes).
- **Survives Any Node Dying Mid-Upload (Proven by 9 Automated Tests):**
  - Storage node `SIGKILL` with spare node -> instant failover, `201 Created`, full `RF` replicas.
  - Storage node `SIGKILL` with no spare -> degraded write quorum + automatic background repair back to full `RF` when a node returns or joins.
  - Storage node frozen (`SIGSTOP`) -> 5s `AbortSignal.timeout` triggers fast failover.
  - Coordinator `SIGKILL` mid-upload -> two-phase resumable upload (`POST /uploads/init` -> `PUT /chunks/:i` -> `POST /complete`) with `idempotencyKey` resumes seamlessly on another coordinator with **0 duplicates**.
  - Quorum broken -> clean `503 QUORUM_FAILED`, zero corrupt files, and background orphan sweeper + GC deletes every partial chunk.
- **Hybrid AI Search & Streaming RAG Chat:** Extracts text from PDF, DOCX, TXT, Markdown, and JSON -> computes **dense (`BAAI/bge-small-en-v1.5`, 384-dim) + sparse (`Qdrant/bm25`)** embeddings via Python FastAPI -> executes **Qdrant prefetch + RRF fusion** with strict `workspaceId` ACL pre-filtering -> streams grounded, cited answers over Server-Sent Events (SSE).
- **Multi-Tenant Auth & Billing:** Google OAuth sign-in, custom HS256 JWT (`node:crypto` + `timingSafeEqual`), workspace isolation, fixed subscription plans (**Starter / Pro / Cluster Scale**) + **Pay-As-You-Go** usage metering.
- **Live Admin UI -> Real Kubernetes & AWS EC2 Scaling:** Changing **Desired Nodes** in the web Admin dashboard calls the Kubernetes API via least-privilege RBAC to scale `StatefulSet/storage-node`, spreading pods evenly with `topologySpreadConstraints` (`maxSkew: 1`, `nodeTaintsPolicy: Honor`) while **Cluster Autoscaler** scales the AWS Auto Scaling Group (`1 <-> 2` EC2s).
- **Production DevOps Stack (Zero Static AWS Keys):** Terraform (S3 native state lock), Ansible (8 idempotent playbooks), `kubeadm` v1.32 + Calico Zero-Trust `NetworkPolicy`, AWS EBS CSI (`gp3`), NGINX Ingress + `cert-manager` Let's Encrypt HTTPS, AWS Secrets Manager + External Secrets Operator, Jenkins CI (Gitleaks + Trivy + AWS ECR), ArgoCD GitOps, Velero S3 + EBS snapshot backups, and OpenTelemetry + Prometheus + Alertmanager + Loki + Tempo + Grafana.

---

## System Architecture

```mermaid
flowchart TB
    User["User Browser"] -->|HTTPS 443| Ingress["NGINX Ingress + cert-manager TLS"]

    subgraph AWS_VPC["AWS VPC (10.0.0.0/16 · ap-southeast-2)"]
        subgraph OPS["EC2: ops-1 (c7i-flex.large · 4 GB)"]
            Jenkins["Jenkins CI + Gitleaks + Docker + Trivy"]
            LGTM["Grafana + Prometheus + Loki + Tempo + Alertmanager"]
        end

        subgraph MASTER["EC2: k8s-master-1 (m7i-flex.large · 8 GB · role=app)"]
            CP["kubeadm v1.32 + Calico + ArgoCD + ESO + KEDA + Cluster Autoscaler + Velero"]
            Ingress
            Web["web (2x Nginx + React)"]
            Coord["coordinator (2x Express API)"]
            Worker["worker (BullMQ + KEDA)"]
            Embed["embedder (FastAPI FastEmbed)"]
            OTelGW["otel-gateway + kube-state-metrics"]
        end

        subgraph ASG["AWS Storage ASG (role=storage · 1..2x t3.small)"]
            S1["Storage EC2 #1 -> storage-node pods + 20 Gi gp3 EBS"]
            S2["Storage EC2 #2 -> storage-node pods + 20 Gi gp3 EBS"]
        end
    end

    subgraph MANAGED["Managed Cloud Services"]
        Atlas[("MongoDB Atlas\n(Catalog & Manifests)")]
        Redis[("Managed Cloud Redis\n(BullMQ Queues)")]
        Qdrant[("Qdrant Cloud\n(Dense + Sparse Vectors)")]
        LLM["LLM API\n(gemini-2.5-flash)"]
    end

    subgraph AWS_PLAT["AWS Platform Services (IAM Role Auth)"]
        ECR["AWS ECR (5 Repos)"]
        SM["AWS Secrets Manager"]
        SSM["AWS SSM (/dbnodesfs/kubeadm-join)"]
        S3["AWS S3 (TF State + Velero Backups)"]
    end

    Ingress --> Web & Coord
    Web -->|/api/ proxy| Coord
    Coord --> Atlas & Redis & Qdrant & LLM & Embed
    Coord -->|PUT/GET chunks| S1 & S2
    Worker --> Atlas & Redis & Qdrant & Embed & S1 & S2
    Jenkins -->|Push sha-commit| ECR
    Jenkins -->|Bump newTag| GH["GitHub (main)"]
    GH -->|GitOps pull| CP
    SM -.->|ESO sync| CP
    SSM -.->|Auto-join| ASG
    CP -.->|Velero backups| S3
    OTelGW & S1 & S2 -.->|OTel Metrics/Logs/Traces| LGTM
```

### Services Overview (5 Independent Apps)

DBNodesFS uses a **polyglot microservices architecture** — five independently built, containerized, and scaled services communicating over HTTP and async Redis/BullMQ queues:

| Service | Stack | Role |
| :--- | :--- | :--- |
| **`web`** | React 18 + Vite + Nginx | User & Admin dashboard UI (Google Sign-In, chunked uploads, replica viewer, hybrid search & streaming RAG chat, billing, live cluster scaling). In production, Nginx also proxies `/api/*` to `coordinator:4000`. |
| **`coordinator`** | Node.js 22 + Express + TS | Control-plane API (`:4000`). Handles auth/ACLs, billing, chunk splitting & round-robin placement, replica orchestration, hash-verified downloads, heartbeat monitoring, hybrid search + streaming LLM chat, and live K8s StatefulSet scaling. |
| **`storage-node`** | Node.js 22 + Express + TS | Stateful data-plane chunk store (`:5001`). Stores raw file chunks on disk content-addressed by SHA-256 with atomic writes (`.tmp` -> `rename`), read/write hash verification, and 5s disk/health heartbeats to `coordinator`. |
| **`worker`** | Node.js 22 + BullMQ + TS | Async background processor consuming 3 Redis queues: **Index** (extracts text from PDF/DOCX/TXT/MD/JSON, embeds via `embedder`, upserts vectors to Qdrant), **GC** (cleans deleted vectors & unreferenced chunks), and **Repair** (re-replicates under-replicated chunks when a node drains or dies). |
| **`embedder`** | Python 3.12 + FastAPI | ML embedding sidecar (`:8000`) running `fastembed` to compute dense semantic (`BAAI/bge-small-en-v1.5`) and sparse keyword (`Qdrant/bm25`) vectors for both `worker` (indexing) and `coordinator` (search/chat queries). |

> **Pragmatic Microservices Tradeoff:** Unlike strict textbook microservices, `coordinator` intentionally keeps control-plane routes (auth, billing, metadata, search/chat, admin) in one coarse-grained service and shares MongoDB collections (`files`, `storagenodes`, `textchunks`) with `worker`. Meanwhile, the workloads with distinct scaling and failure profiles — stateful disk storage (`storage-node`), async batch processing (`worker`), Python ML inference (`embedder`), and the frontend (`web`) — are isolated into independent services.

---

## Application Showcase (User & Admin UI)

### 1. Workspace Overview & Uploaded Files
Each authenticated user gets an isolated workspace (`ws-<userId>`). Uploads use the resumable chunked protocol with automatic retry, and every file displays live AI indexing status plus a per-chunk replica placement viewer (`GET /files/:id/locations`).

<p align="center">
  <img src="docs/images/system/Dashboard.png" alt="DBNodesFS Workspace Overview Dashboard" width="100%" />
</p>

<p align="center">
  <img src="docs/images/system/Uploaded%20Files.png" alt="Uploaded Files and Chunk Placement" width="100%" />
</p>

### 2. Hybrid AI Search & Streaming RAG Chat with Citations
Query your documents using **dense semantic + sparse BM25 hybrid search** (Qdrant RRF fusion), or start persistent multi-turn **AI Chat sessions** scoped to specific files with live SSE token streaming and numbered `[1]`, `[2]` source citations.

<p align="center">
  <img src="docs/images/system/File%20Search.png" alt="Hybrid Dense and Sparse File Search" width="100%" />
</p>

<p align="center">
  <img src="docs/images/system/AI%20Chat.png" alt="Streaming RAG AI Chat with Citations" width="100%" />
</p>

### 3. Plans & Pay-As-You-Go Billing
Switch between fixed tiers (**Starter Free**, **Pro $12/mo**, **Cluster Scale $39/mo**) or **Pay-As-You-Go** metering tracked monthly in MongoDB's `UsageLedger` (`logicalBytes`, `replicatedBytes`, `downloadBytes`, `aiQueries`).

<p align="center">
  <img src="docs/images/system/Billing.png" alt="Subscription Plans and PAYG Usage Billing" width="100%" />
</p>

### 4. Admin Infrastructure Control, Dynamic Scaling & User Management
Users whose email matches `ADMIN_EMAIL` unlock the **Infrastructure** tab to inspect live storage node heartbeats, disk usage, and chunk counts, **Drain / Activate** nodes safely, change **Replication Factor / Chunk Size / Desired Nodes** (scaling real Kubernetes pods & AWS EC2s!), and manage user subscriptions.

<p align="center">
  <img src="docs/images/system/Infra%20-%20Admin%20only.png" alt="Admin Storage Nodes Dashboard" width="100%" />
</p>

<p align="center">
  <img src="docs/images/system/Cluster%20Settings%20-%20Admin%20only.png" alt="Admin Cluster Settings and Desired Nodes Control" width="100%" />
</p>

<p align="center">
  <img src="docs/images/system/User%20Subscriptions%20-%20Admin%20only.png" alt="Admin User Subscriptions Management" width="100%" />
</p>

---

## Distributed Storage Engine & Mid-Upload Fault Tolerance

### How Data Is Saved & Replicated
1. A file is split into chunks of `chunkSizeBytes` (default `4 MB`), and each chunk is hashed with **SHA-256**.
2. `chooseNodes(healthyNodes, replicationFactor, chunkIndex)` selects `RF` healthy nodes using deterministic round-robin.
3. Each chunk is copied **in full** to all `RF` target nodes at `/data/chunks/<sha256[0..2]>/<sha256>` using an atomic **write `.tmp` -> `rename()`** sequence after verifying the hash on the storage node (`422 BAD_HASH` on mismatch).
4. MongoDB Atlas stores **only** the manifest (`chunks[{ index, sha256, size, nodeIds }]`), never file bytes.

### How DBNodesFS Handles Failures

```mermaid
flowchart TD
    Upload["Chunk PUT (5s AbortSignal.timeout)"] --> Parallel["Parallel PUT to RF targets"]
    Parallel --> AllOK{"All targets\nsucceeded?"}
    AllOK -->|Yes| Full["Persist full RF nodeIds"]
    AllOK -->|No| Down["Track deadNodeIds + mark node down + enqueue repair"]
    Down --> Spare{"Spare healthy\nnode available?"}
    Spare -->|Yes| Failover["Retry PUT on spare node"]
    Failover --> Quorum
    Spare -->|No| Quorum{"succeeded >= ceil(RF/2)?"}
    Quorum -->|Yes| Degraded["Commit ONLY succeeded nodeIds\n+ auto-repair when a node recovers/joins"]
    Quorum -->|No| Abort["503 QUORUM_FAILED\nOrphan sweeper + GC deletes partial chunks"]
```

| Failure Event | Behavior |
| :--- | :--- |
| **Storage node `SIGKILL` / `SIGSTOP` mid-upload** | Fails over to spare node (or commits degraded write quorum `>= ceil(RF/2)` and auto-repairs to full `RF` when a node returns/joins). |
| **Coordinator `SIGKILL` mid-upload** | Client calls `POST /uploads/init` with same `idempotencyKey` on another coordinator -> skips already-saved chunks -> finishes with **0 duplicates**. |
| **Storage EC2 terminated in AWS** | Downloads keep working from surviving replicas; AWS ASG launches a replacement EC2 in the same AZ; **EBS CSI re-attaches the same 20 Gi disk** (or BullMQ `repair` backfills from clean SHA-256-verified replicas). |
| **Silent disk corruption (bit rot)** | `storage-node` re-hashes bytes on `GET` -> returns `500 CORRUPT_CHUNK` -> download & repair automatically skip the bad replica and read clean bytes elsewhere. |
| **Manual node `Drain` in Admin UI** | Excludes node from *new* writes, keeps it serving reads, and immediately queues BullMQ `repair-node` to evacuate redundancy before EC2 maintenance. |

---

## Automated Chaos & Resilience Tests (9 Proofs)

Every failure guarantee above is verified by **9 deterministic, zero-flake integration tests** that boot real processes (2 Coordinators + Worker + 4 Storage Nodes) and inject `SIGKILL`/`SIGSTOP` the exact moment chunks land on disk:

```bash
pnpm infra:up          # start local MongoDB & Redis
pnpm test              # builds workspace + runs all 9 tests (chaos + resilience)
pnpm test:chaos        # 5 mid-upload chaos tests (test/chaos.mjs)
pnpm test:resilience   # 4 edge-case resilience tests (test/resilience.mjs)
```

| Suite | # | Scenario Proven | Result Verified |
| :--- | :-: | :--- | :--- |
| `test/chaos.mjs` | 1 | Storage node `SIGKILL` mid-upload (4 nodes, `RF=3`, spare) | `201`, 64/64 chunks at 3 live replicas, SHA-256 download match |
| `test/chaos.mjs` | 2 | Storage node `SIGKILL` mid-upload (3 nodes, `RF=3`, no spare) | `201` degraded write -> restart dead node -> auto-heals 64/64 chunks to `RF=3` |
| `test/chaos.mjs` | 3 | Storage node `SIGSTOP` (frozen network) mid-upload | ~5s timeout failover -> `201`, `RF=3`, SHA-256 match |
| `test/chaos.mjs` | 4 | Coordinator A `SIGKILL` after chunk 20/64 -> resume on Coordinator B | `201`, **0 duplicate files**, SHA-256 match |
| `test/chaos.mjs` | 5 | Quorum broken (2 of 3 storage nodes killed) | `503 QUORUM_FAILED`, 0 committed files, sweeper + GC leaves **0 orphans on disk** |
| `test/resilience.mjs` | 6 | Download from `draining` node & frozen (`SIGSTOP`) replica fallback | `200`, SHA-256 verified fallback |
| `test/resilience.mjs` | 7 | Brand-new node join auto-heal & zero routine heartbeat repair spam | 12/12 chunks healed onto new `node-4`; 0 spurious repair jobs |
| `test/resilience.mjs` | 8 | Corrupt bytes injected on disk during repair | Repair detects bad hash, skips corrupt node, heals clean bytes |
| `test/resilience.mjs` | 9 | Legacy `POST /files` multi-upload in same workspace | Zero partial unique-index collisions |

---

## AI Hybrid Retrieval & Streaming RAG Chat

1. **Async Indexing (`QUEUE_INDEX`):** On file commit, `worker` extracts text (`pdf-parse`, `mammoth`, UTF-8 for `.txt`/`.md`/`.json`), slices into 512-char chunks (64-char overlap), saves `TextChunk` records in MongoDB Atlas, calls the Python FastAPI `embedder` for **dense (`BAAI/bge-small-en-v1.5`)** and **sparse (`Qdrant/bm25`)** vectors, and upserts them into **Qdrant Cloud** tagged with `workspaceId`.
2. **ACL-Safe Hybrid Search (`POST /search`):** Qdrant executes dense + sparse `prefetch` merged via **Reciprocal Rank Fusion (RRF)** with a mandatory `workspaceId` pre-filter (plus optional `fileIds` filter) so unauthorized data never reaches the LLM.
3. **Streaming Chat (`POST /chat/sessions/:id/messages?stream=1`):** Expands short follow-up questions using prior user context, streams citations and LLM tokens (`gemini-2.5-flash` via OpenAI-compatible API) over **Server-Sent Events (`x-accel-buffering: no`)**, and persists full conversation history in MongoDB.

---

## Production AWS + Kubernetes + GitOps Deployment

### 4-EC2 / 8-vCPU Architecture (AWS Free Plan Compatible)

| EC2 Server | Type | Specs | Role |
| :--- | :--- | :---: | :--- |
| **`ops-1`** | `c7i-flex.large` | 2 vCPU, 4 GB (+2 GB swap) | **Jenkins CI** (`:8080`) + **Grafana LGTM & Alertmanager** (`:3000`, `:9090`, `:3100`, `:3200`) — safely isolated outside K8s |
| **`k8s-master-1`** | `m7i-flex.large` | 2 vCPU, 8 GB | **`kubeadm` v1.32 Control Plane**, Calico, EBS CSI, NGINX Ingress (`:80/:443`), cert-manager, ESO, ArgoCD (`:30080`), KEDA, Cluster Autoscaler, Velero + stateless DBNodesFS apps (`role=app`) |
| **`k8s-storage-1..2`** | `t3.small` (AWS ASG `min=1..max=2`) | 2 vCPU, 2 GB each | Dedicated storage workers (`role=storage`), self-bootstrapping `user_data` via AWS SSM, each `storage-node` pod backed by its own **20 Gi encrypted `gp3` EBS volume** |

### AWS Compute, Auto Scaling, Persistent EBS, IAM & S3 Proof

<p align="center">
  <img src="docs/images/deployment/EC2%20Instances.png" alt="AWS EC2 Instances Running DBNodesFS Cluster" width="100%" />
</p>

<p align="center">
  <img src="docs/images/deployment/Auto%20Scaling%20Group.png" alt="AWS Auto Scaling Group for Storage EC2s" width="49%" />
  <img src="docs/images/deployment/Launch%20Template.png" alt="EC2 Launch Template with Self-Bootstrapping User Data" width="49%" />
</p>

<p align="center">
  <img src="docs/images/deployment/EBS%20Volumes.png" alt="Persistent AWS EBS gp3 Volumes for Storage Nodes" width="100%" />
</p>

<p align="center">
  <img src="docs/images/deployment/IAM%20Roles.png" alt="Least-Privilege AWS IAM Roles for Ops and K8s Nodes" width="49%" />
  <img src="docs/images/deployment/S3%20Buckets.png" alt="AWS S3 Buckets for Terraform State and Velero Backups" width="49%" />
</p>

---

## CI/CD Pipeline, GitOps & Observability Showcase

### How Every Code Change Ships to Production

```mermaid
flowchart LR
    Dev["git push main"] --> Jenkins["Jenkins CI (ops-1)\n1. Loop Guard\n2. Gitleaks\n3. pnpm build + typecheck\n4. 5x Docker Build\n5. Trivy CVE Scan"]
    Jenkins -->|IAM Role push| ECR["AWS ECR\n(sha-commit tags)"]
    Jenkins -->|Update newTag\nwith skip ci| Git["GitHub\n(deploy/k8s/overlays/prod)"]
    Git -->|Pull sync| Argo["ArgoCD (k8s-master-1)\nselfHeal + prune"]
    Argo -->|Rolling Update| K8s["Kubernetes\n(ECR Secret + ESO Secrets Manager\n+ Calico NetworkPolicies)"]
    K8s --> Users["https://dbnodefs.ssh.net.in\n(Let's Encrypt HTTPS)"]
```

### Jenkins DevSecOps CI Pipeline
Runs secret scanning (**Gitleaks**), TypeScript builds/typechecks, 5 multi-stage Docker builds (`deploy/docker/`), container CVE scanning (**Trivy**), IAM-authenticated **AWS ECR** pushes, and commits the new immutable `sha-<commit>` tag to `deploy/k8s/overlays/prod/kustomization.yaml`.

<p align="center">
  <img src="docs/images/deployment/Jenkins%20Jobs.png" alt="Jenkins Pipeline Jobs Dashboard" width="49%" />
  <img src="docs/images/deployment/Jenkins%20Console%20Output.png" alt="Jenkins Build and Trivy Scan Console Output" width="49%" />
</p>

### ArgoCD Pull-Based GitOps CD
Watches `deploy/k8s/overlays/prod` on `main` and continuously reconciles Deployments, StatefulSets, ExternalSecrets, Ingress, HPA, KEDA ScaledObject, and Zero-Trust Calico NetworkPolicies—while honoring `ignoreDifferences` on `storage-node` replicas so Admin UI live scaling is preserved.

<p align="center">
  <img src="docs/images/deployment/ArgoCD%20TreeMap.png" alt="ArgoCD Live Application Resource Tree" width="100%" />
</p>

### Full MELT Observability (OpenTelemetry + Grafana LGTM on `ops-1`)
- **Metrics:** `prometheus-node-exporter` (all EC2s) + `kube-state-metrics` -> shipped by OpenTelemetry Collector (`otel-agent` DaemonSet + `otel-gateway`) to **Prometheus** + **Alertmanager** (4 alert rules: `HighDiskUsage`, `PodCrashLooping`, `StorageNodeNotReady`, `K8sNodeNotReady`).
- **Logs:** Container stdout **Pino JSON** logs (`/var/log/pods/dbnodesfs_*`) -> shipped by `otel-agent` to **Grafana Loki** (`3.3` native `/otlp`).
- **Traces:** Node (`packages/shared/src/telemetry.ts`) + Python (`apps/embedder/app.py`) OTel SDKs -> shipped to **Grafana Tempo** for end-to-end upload, download, and AI chat trace waterfalls.

<p align="center">
  <img src="docs/images/deployment/Grafana%20Dashboard.png" alt="Grafana DBNodesFS Cluster and Storage Dashboard" width="100%" />
</p>

---

## Complete Technology & Tool Stack

| Layer | Technologies Used |
| :--- | :--- |
| **Backend & Storage** | Node.js 22, TypeScript 5.6, Express, Mongoose, BullMQ, ioredis, Zod, Pino, `pdf-parse`, `mammoth` |
| **Frontend** | React 18, Vite 5, Nginx (`apps/web/nginx.conf`), Google Identity Services |
| **AI & Retrieval** | Python 3.12, FastAPI, FastEmbed (`BAAI/bge-small-en-v1.5`, `Qdrant/bm25`), Qdrant Cloud (Hybrid RRF), OpenAI-compatible LLM (`gemini-2.5-flash`) |
| **Managed Data Tier** | MongoDB Atlas, Managed Cloud Redis, Qdrant Cloud |
| **Cloud & IaC** | AWS EC2, VPC, Security Groups, IAM Instance Profiles, ASG, EBS (`gp3`), ECR, Secrets Manager, SSM Parameter Store, S3, **Terraform** (S3 native locking) |
| **Config & Orchestration** | **Ansible** (8 playbooks), **Kubernetes (`kubeadm` v1.32)**, Calico CNI (`NetworkPolicy`), Helm 3, Kustomize, AWS EBS CSI, NGINX Ingress, `cert-manager` (Let's Encrypt), External Secrets Operator, KEDA, Cluster Autoscaler |
| **CI/CD, Security & DR** | **Jenkins**, Gitleaks, Trivy, Docker multi-stage builds, **ArgoCD** (GitOps), **Velero** (nightly S3 + EBS snapshot backups) |
| **Observability** | **OpenTelemetry** (Node + Python SDK, Collector Agent & Gateway), Prometheus, Alertmanager, Grafana Loki, Grafana Tempo, Grafana |

---

## Repository Structure

```text
DBNodesFS/
├── apps/
│   ├── coordinator/       # Express API: auth, resumable uploads, failover, search, RAG chat, billing, K8s scaler
│   ├── storage-node/      # Content-addressed SHA-256 atomic chunk store + 5s heartbeats + disk stats
│   ├── worker/            # BullMQ workers: AI indexing, under-replicated repair, reference-counted GC + orphan sweeper
│   ├── embedder/          # Python FastAPI + FastEmbed (dense bge-small + sparse BM25) + OTel tracing
│   └── web/               # React 18 + Vite User & Admin dashboard + Nginx /api/ proxy
├── packages/
│   └── shared/            # Shared TypeScript types, Zod schemas, plan definitions, Pino logger, OTel SDK hook
├── test/
│   ├── chaos.mjs          # 5 deterministic mid-upload chaos tests (storage & coordinator SIGKILL/SIGSTOP)
│   ├── resilience.mjs     # 4 edge-case resilience tests (draining reads, node join heal, bit-rot repair)
│   └── helpers.mjs        # Multi-process cluster test harness
├── deploy/
│   ├── docker/            # Dockerfile.node, Dockerfile.web, Dockerfile.embedder
│   ├── infra/terraform/   # VPC, SGs, IAM, ECR, Secrets Manager, EC2s, Storage ASG, Velero S3 bucket
│   ├── infra/ansible/     # site.yml + 8 playbooks (common, master, workers, addons, ops, monitoring, otel, velero)
│   ├── config/            # Prometheus, alerts, Alertmanager, Loki, Tempo, Grafana provisioning, k8s-otel.yml.j2
│   ├── k8s/               # Kustomize base/ + overlays/prod/ + argocd-app.yaml + Zero-Trust NetworkPolicies
│   └── docs/              # Original step-by-step DevOps study & phase planning notes
├── docs/                  # Complete 9-chapter System & DevOps Handbook + screenshots (docs/images/)
├── Jenkinsfile            # 7-stage DevSecOps CI + AWS ECR + GitOps tag-bump pipeline
└── docker-compose.yml     # Local full-stack Docker Compose setup
```

---

## Run Locally

### Option 1: Everything in One Command (Recommended for Development)
```bash
cp .env.example .env       # configure Mongo, Redis, Qdrant, AUTH_SECRET, optional LLM_API_KEY
pnpm install               # first time only
pnpm dev:all               # starts Mongo, Redis, Qdrant, Embedder (:8000), 3 Storage Nodes (:5001..5003), Coordinator (:4000), Worker & Web (:5173)
```

| Local Service | URL |
| :--- | :--- |
| Web Dashboard | `http://localhost:5173` |
| Coordinator API | `http://localhost:4000/health` |
| Storage Nodes 1–3 | `http://localhost:5001/health` .. `http://localhost:5003/health` |
| Python Embedder | `http://localhost:8000/health` |

### Option 2: Full Docker Compose
```bash
docker compose up -d --build
```

### Stop & Clean Local Data
```bash
pnpm infra:down
# Full wipe (containers, volumes, and local chunk folders):
docker compose down -v --remove-orphans && rm -rf data
```

---

## Deploy to AWS From Scratch

Rebuild the entire 4-EC2 AWS Kubernetes + Jenkins + ArgoCD + Grafana + Velero platform from zero in ~15 minutes:

```bash
# 1. Configure variables & provision AWS infrastructure (VPC, IAM, ECR, Secrets Manager, S3, 4 EC2s, ASG)
cp deploy/infra/terraform/terraform.tfvars.example deploy/infra/terraform/terraform.tfvars
# edit terraform.tfvars with your MongoDB Atlas, Cloud Redis, Qdrant Cloud, Google OAuth & LLM secrets
cd deploy/infra/terraform && terraform init && terraform apply

# 2. Bootstrap all 4 EC2s: kubeadm v1.32, Calico, 7 Helm add-ons, Jenkins, Grafana LGTM, OTel & Velero
cd ../ansible && ansible-playbook site.yml

# 3. Point DNS A records (dbnodefs & dbnodefs-api) to k8s-master-1 IP, then register ArgoCD & ECR pull secret
ssh -i ~/Desktop/keys/dbnodesfs-key.pem ubuntu@<k8s-master-1-ip> '
  kubectl apply -f https://raw.githubusercontent.com/Nithin0620/DBNodesFS/main/deploy/k8s/argocd-app.yaml &&
  kubectl create job --from=cronjob/ecr-token-refresh ecr-init -n dbnodesfs
'

# 4. In Jenkins (http://<ops-1-ip>:8080): add "github-token" credential, create Pipeline job, click "Build Now"
# -> Builds & scans all 5 images -> pushes to AWS ECR -> ArgoCD syncs -> Live over Let's Encrypt HTTPS!

# Tear down everything cleanly to $0/hr AWS compute when finished:
cd ~/Projects/DBNodesFS/deploy/infra/terraform && terraform destroy
```

---

## Full Documentation Index

Dive deep into every architectural decision, API route, failure mode, and DevOps runbook in **[`docs/`](docs/README.md)**:

- **[docs/README.md](docs/README.md)** — Master index & complete tool-by-tool role matrix
- **[docs/01-system-overview-and-decisions.md](docs/01-system-overview-and-decisions.md)** — High-level & low-level flow diagrams + all 14 architectural decisions
- **[docs/02-storage-engine-and-resilience.md](docs/02-storage-engine-and-resilience.md)** — Multi-node replication walkthrough, failure cases, draining & all 9 chaos/resilience tests
- **[docs/03-ai-retrieval-chat-and-auth.md](docs/03-ai-retrieval-chat-and-auth.md)** — AI indexing, Qdrant hybrid RRF, streaming RAG chat, Google OAuth & billing
- **[docs/04-api-and-data-models.md](docs/04-api-and-data-models.md)** — Every HTTP endpoint, all 9 MongoDB models, 3 BullMQ queues & config map
- **[docs/05-web-dashboard-guide.md](docs/05-web-dashboard-guide.md)** — Every UI tab, Nginx proxy, and live `Desired Nodes` K8s/ASG scaling
- **[docs/06-aws-infrastructure-and-k8s.md](docs/06-aws-infrastructure-and-k8s.md)** — AWS, Terraform, Ansible, `kubeadm`, ASG auto-join, TLS & Zero-Trust NetworkPolicies
- **[docs/07-cicd-gitops-and-backups.md](docs/07-cicd-gitops-and-backups.md)** — Jenkins CI, Dockerfiles, Trivy, ArgoCD GitOps & Velero S3 backups
- **[docs/08-monitoring-observability-and-runbook.md](docs/08-monitoring-observability-and-runbook.md)** — OpenTelemetry, Grafana LGTM, alerts, debugging & 15-minute rebuild runbook
