# DBNodesFS — Complete System & DevOps Handbook

Welcome to the complete, end-to-end documentation for **DBNodesFS** — an S3-like distributed replicated file store with an AI hybrid-search & streaming RAG chat layer, deployed on a multi-node **AWS EC2 + Kubernetes (`kubeadm`) + Jenkins CI + ArgoCD GitOps + OpenTelemetry/Grafana** platform.

Every chapter is written in **clear, plain English** so you can understand **what** each piece is, **why** we chose it, **how** it works internally, **how** to open/use it, and **how** to watch or debug it.

---

## Chapter Index

| # | Document | What You Will Learn |
| :-: | :--- | :--- |
| **1** | [01-system-overview-and-decisions.md](./01-system-overview-and-decisions.md) | Big-picture architecture, **high-level & low-level flow diagrams** (code-to-production + upload/download/search/chat), and **every key engineering decision & tradeoff** |
| **2** | [02-storage-engine-and-resilience.md](./02-storage-engine-and-resilience.md) | Chunking, round-robin placement, atomic disk writes, heartbeats, **mid-upload failover & resumable uploads**, download SHA-256 fallback, auto-repair, GC, orphan sweeping, and all **9 automated chaos & resilience tests** |
| **3** | [03-ai-retrieval-chat-and-auth.md](./03-ai-retrieval-chat-and-auth.md) | Text extraction (PDF/DOCX/JSON/MD/TXT), FastAPI dense+sparse embeddings, Qdrant hybrid RRF search, **streaming RAG chat sessions**, Google OAuth + HS256 JWT auth, workspace ACLs, and Plans/PAYG billing |
| **4** | [04-api-and-data-models.md](./04-api-and-data-models.md) | Complete reference of **every HTTP endpoint** (`coordinator`, `storage-node`, `embedder`), **all 9 MongoDB collections**, **all 3 BullMQ queues**, and every environment variable / Secret / ConfigMap |
| **5** | [05-web-dashboard-guide.md](./05-web-dashboard-guide.md) | Walkthrough of every React UI tab (`Landing`, `Overview`, `My Files`, `Search & Ask`, `Billing`, `Infrastructure`), Nginx `/api/` proxy, live **`Desired Nodes` K8s/ASG scaling**, and safe node draining |
| **6** | [06-aws-infrastructure-and-k8s.md](./06-aws-infrastructure-and-k8s.md) | AWS VPC, Security Groups, IAM Roles, ECR, Secrets Manager + ESO, **Terraform & Ansible breakdown**, `kubeadm` + Calico, AWS ASG + self-bootstrapping `user_data` + Cluster Autoscaler, EBS CSI, Ingress + `cert-manager` TLS, KEDA, and Zero-Trust NetworkPolicies |
| **7** | [07-cicd-gitops-and-backups.md](./07-cicd-gitops-and-backups.md) | **Jenkins CI** (all 7 stages + Gitleaks + Dockerfiles + Trivy + ECR), **ArgoCD GitOps** (`selfHeal`, `prune`, `ignoreDifferences`), how to open & use Jenkins/ArgoCD, rollbacks, and **Velero S3 + EBS snapshot backups** |
| **8** | [08-monitoring-observability-and-runbook.md](./08-monitoring-observability-and-runbook.md) | **OpenTelemetry + Prometheus + Alertmanager + Loki + Tempo + Grafana**, how to open Grafana and inspect metrics/logs/traces, alert rules, and the **Day-2 Operations & 15-Minute Rebuild Runbook** |

---

## Complete Tool-by-Tool Role Matrix (What Every Tool Does & Why It Exists)

### Application & Data Stack

| Tool / Tech | Category | Exact Role in DBNodesFS | Why We Chose It |
| :--- | :--- | :--- | :--- |
| **Node.js 22 + TypeScript + Express** | Backend runtime | Runs `coordinator` (control plane API), `storage-node` (chunk store), and `worker` (background jobs) | Fast async I/O, built-in `crypto`/`fetch`/`https`, shared types via pnpm workspace (`@dbnodesfs/shared`) |
| **React 18 + Vite + Nginx** | Frontend SPA | Serves the User & Admin dashboard (`apps/web`) and proxies `/api/` -> `coordinator:4000` | Lightweight static bundle served by `nginx:alpine`; same-origin `/api/` eliminates CORS issues |
| **MongoDB Atlas (Mongoose)** | Metadata database | Stores the **catalog**: file manifests, chunk-to-node maps, storage node heartbeats, cluster settings, users, billing, usage, and chat sessions | Document model fits file manifests (`chunks[]`) cleanly; deliberately **no file bytes in Mongo** (not GridFS); managed Atlas survives `terraform destroy` |
| **Managed Cloud Redis + BullMQ** | Async job queue | Runs 3 background queues between `coordinator` and `worker`: `index`, `repair`, and `gc` | Decouples slow AI indexing, chunk repair, and garbage collection from fast HTTP upload/delete requests |
| **Python FastAPI + FastEmbed** | AI embedding sidecar | Computes dense vectors (`BAAI/bge-small-en-v1.5`, 384-dim) and sparse BM25 vectors (`Qdrant/bm25`) on CPU | Lightweight ONNX CPU inference without needing a GPU or paid embedding API |
| **Qdrant Cloud** | Vector database | Stores dense + sparse chunk vectors with `workspaceId` payload and executes hybrid prefetch + RRF search | Native hybrid search (semantic + exact keyword) with strict ACL pre-filtering before the LLM ever sees snippets |
| **OpenAI-Compatible LLM (`gemini-2.5-flash`)** | RAG answer synthesis | Generates grounded, cited (`[1]`, `[2]`) answers and SSE streaming chat replies from retrieved snippets | Standard `/chat/completions` API works with Gemini, OpenAI, or local Ollama by changing `LLM_BASE_URL` |
| **Google OAuth + HS256 JWT** | Authentication | Verifies Google sign-in tokens and issues 7-day signed bearer tokens with `user`/`admin` roles and per-user `workspaceId` | Zero password storage; strict workspace isolation |
| **Pino (`pino`, `pino-http`)** | Structured logging | Emits structured JSON logs from every Node service | Machine-parseable by OpenTelemetry Collector & Grafana Loki out of the box |

### Infrastructure, Kubernetes, CI/CD & Observability Stack

| Tool / Tech | Category | Exact Role in DBNodesFS | Why We Chose It |
| :--- | :--- | :--- | :--- |
| **AWS EC2 (4 servers, 8 vCPU)** | Compute | Hosts `ops-1` (`c7i-flex.large`), `k8s-master-1` (`m7i-flex.large`), and `k8s-storage-1..2` (`t3.small` ASG) | Real multi-server distributed deployment that fits 100% inside AWS Free Plan's 8-vCPU cap |
| **AWS VPC & Security Groups** | Cloud networking | Private `10.0.0.0/16` network with server-level firewalls (`sg-ops`, `sg-k8s-master`, `sg-k8s-worker`) | Isolates internal K8s/storage/OTel traffic inside the VPC while exposing only required ports |
| **AWS IAM Roles (Instance Profiles)** | Identity | Grants `ops-1` and K8s EC2s temporary auto-rotating AWS permissions (ECR, Secrets Manager, SSM, EBS, ASG, S3) | **Zero static AWS access keys** stored in Jenkins, Git, or Kubernetes |
| **AWS Auto Scaling Group (ASG)** | Self-healing compute | Keeps `1..2` storage EC2s alive; auto-replaces any terminated storage EC2 and scales with Cluster Autoscaler | Enables true server-level auto-healing and dynamic EC2 scaling |
| **AWS EBS (`gp3`) + EBS CSI Driver** | Persistent block storage | Gives every `storage-node` pod its own encrypted 20 Gi disk mounted at `/data` | File chunks survive pod restarts and automatically re-attach when a pod moves to another EC2 |
| **AWS ECR** | Container registry | Private immutable registry for all 5 DBNodesFS Docker images (`coordinator`, `worker`, `storage-node`, `embedder`, `web`) | Native AWS IAM auth, scan-on-push, lifecycle policy keeping last 10 images |
| **AWS Secrets Manager + ESO** | Secrets management | Holds `dbnodesfs/prod` secrets; **External Secrets Operator** syncs them into K8s Secret `dbnodesfs-secrets` | Zero `.env` files on any server or in Git |
| **AWS SSM Parameter Store** | Cluster bootstrap store | Holds the rotating `kubeadm join` command (`/dbnodesfs/kubeadm-join`) refreshed every 12h by master cron | Lets newly launched ASG storage EC2s auto-join Kubernetes without manual Ansible |
| **Terraform (S3 native lock)** | Infrastructure as Code | Provisions and destroys all AWS resources declaratively; auto-generates Ansible `inventory.ini` | Reproducible cloud setup and clean `terraform destroy` to keep AWS cost near $0 |
| **Ansible** | Configuration management | Configures blank Ubuntu EC2s: `kubeadm`, Calico, Helm add-ons, Jenkins, Monitoring stack, OTel, Velero | Idempotent server automation—one command (`ansible-playbook site.yml`) configures all 4 servers |
| **Kubernetes (`kubeadm` v1.32)** | Container orchestrator | Schedules, heals, scales, and networks all app & platform pods across `k8s-master-1` and storage EC2s | Industry-standard orchestration with StatefulSets, `topologySpreadConstraints`, RBAC, and HPAs |
| **Calico CNI** | K8s networking & firewall | Provides cross-EC2 pod networking (`192.168.0.0/16`) and enforces **Zero-Trust `NetworkPolicy`** rules | Blocks unauthorized pod-to-pod access (e.g., `web` cannot touch `storage-node` or `embedder`) |
| **NGINX Ingress + `cert-manager`** | Edge routing & TLS | Routes `dbnodefs.ssh.net.in` -> `web` and `dbnodefs-api.ssh.net.in` -> `coordinator`, with automatic Let's Encrypt HTTPS | Free auto-renewing SSL certificates and zero AWS Load Balancer cost (`hostNetwork: true`) |
| **Cluster Autoscaler & KEDA** | Autoscaling | Cluster Autoscaler scales AWS storage ASG EC2s (`1 <-> 2`); KEDA scales `worker` pods (`1..3`) | Elastic compute driven directly by pod demand and Admin UI `Desired Nodes` |
| **Jenkins + Gitleaks + Trivy** | CI & DevSecOps | Runs secret scan, `pnpm build`/typecheck, Docker builds, CVE scan, ECR push, and GitOps tag bump | Automated quality and security gates before any image reaches Kubernetes |
| **ArgoCD + Kustomize** | GitOps CD | Watches `deploy/k8s/overlays/prod` on GitHub `main` and automatically reconciles Kubernetes (`selfHeal`, `prune`) | Pull-based delivery—Jenkins never needs K8s credentials, and Git is always the single source of truth |
| **OpenTelemetry (SDK + Collector)** | Telemetry pipeline | Collects Node/Python traces, EC2 `node_exporter` metrics, `kube-state-metrics`, and pod Pino logs | Vendor-neutral standard shipping all 3 observability signals (metrics, logs, traces) to `ops-1` |
| **Prometheus + Alertmanager** | Metrics & alerting | Stores metrics (3-day retention) on `ops-1` and fires alerts on disk > 80%, pod crash loops, or down nodes | Keeps monitoring alive even if the Kubernetes cluster fails |
| **Grafana Loki & Tempo & Grafana** | Logs, traces & UI | Loki stores searchable Pino logs; Tempo stores distributed upload/search traces; Grafana unifies all 3 in one UI | Single pane of glass at `http://<ops-1-ip>:3000` with trace-to-log correlation |
| **Velero + AWS S3** | Backup & DR | Nightly backups of namespace `dbnodesfs` manifests + incremental AWS EBS snapshots to S3 (7-day TTL) | Fast disaster recovery if the namespace or an EBS volume is corrupted |

---

## Quick Access Map (Live Services & Ports)

| Service | How to Open | Default Auth / Notes |
| :--- | :--- | :--- |
| **DBNodesFS Web UI** | `https://dbnodefs.ssh.net.in` | Google Sign-In (`ADMIN_EMAIL` gets Admin / Infrastructure tab) |
| **DBNodesFS API** | `https://dbnodefs-api.ssh.net.in/health` | Public `/health`; Bearer JWT required for app routes |
| **Jenkins CI** | `http://<ops-1-ip>:8080` | Your Jenkins admin login (builds via `ops-1` IAM Role) |
| **Grafana Observability** | `http://<ops-1-ip>:3000` | Pre-provisioned Prometheus, Loki, Tempo & DBNodesFS dashboard |
| **ArgoCD GitOps** | `http://<k8s-master-1-ip>:30080` | Username `admin` (initial password from `argocd-initial-admin-secret`) |

---

## Recommended Reading Paths

- **Want to understand the app & distributed systems design?** Read Chapters **1 -> 2 -> 3 -> 4**.
- **Want to use the web dashboard & Admin controls?** Read Chapter **5**.
- **Want to study the AWS, Terraform, Ansible, Kubernetes, CI/CD & Monitoring setup?** Read Chapters **1 -> 6 -> 7 -> 8**.
- **Want to test, debug, or rebuild from scratch after `terraform destroy`?** Jump to Chapter **2 (Chaos Tests)** and Chapter **8 (Operations Runbook)**.
