# DBNodesFS — Phase-by-Phase Build Plan (Easy Guide)

This is your **8-phase step-by-step checklist** to build the entire DevOps architecture from scratch. Do **one phase at a time**, verify it works, and then move to the next.

---

## Overview Table

| Phase | Name | Main Tools | Estimated Time |
| :---: | :--- | :--- | :--- |
| **0** | AWS Account, IAM & Repo Prep | AWS Console, GitHub, Route53/Cloudflare | 30 min |
| **1** | Infrastructure as Code (Create Servers) | Terraform, AWS VPC/EC2/ASG/ECR/Secrets Manager | 2–3 hrs |
| **2** | Server Setup & K8s Install | Ansible, `k3s` or `kubeadm`, Docker | 2–3 hrs |
| **3** | Kubernetes Platform Add-ons | Helm, EBS CSI, Ingress, cert-manager, ESO, ArgoCD, KEDA | 2 hrs |
| **4** | Deploy DBNodesFS via GitOps | Kustomize/Helm, StatefulSets, NetworkPolicies, ArgoCD | 2–3 hrs |
| **5** | CI Pipeline & Security Scanning | Jenkins, Gitleaks, Docker Buildx, Trivy, AWS ECR | 2–3 hrs |
| **6** | Secrets & Security Hardening | AWS Secrets Manager, ESO, IAM, NetworkPolicies | 1–2 hrs |
| **7** | Monitoring, Logging & Tracing | OpenTelemetry, Prometheus, Loki, Tempo, Grafana, Alertmanager | 2–3 hrs |
| **8** | Backups, Autoscaling & Chaos Test | Velero (S3), Cluster Autoscaler, live EC2 kill test | 1–2 hrs |

---

## Phase 0 — Preparation (Before Writing Any Infra Code)

### Goal
Set up your AWS account safely and prepare the Git structure.

### Steps
1. **Create an AWS IAM user** (never use the AWS root account) with AdministratorAccess for your lab, and configure `aws configure` locally.
2. **Create an S3 bucket** (e.g., `dbnodesfs-terraform-state`) to store Terraform's state file safely.
3. **Create an SSH Key Pair** in AWS EC2 (e.g., `dbnodesfs-key`) so Ansible can connect to your servers.
4. **Decide your GitOps repo layout:**
   - Either add a `deploy/k8s/` folder in this repo, **or** create a separate `DBNodesFS-gitops` repo (cleaner because Jenkins commits image tag bumps there without re-triggering CI loops).
5. **Domain name:** Point DNS (Cloudflare or Route53) to be ready for `app.yourdomain.com`, `api.yourdomain.com`, `jenkins.yourdomain.com`, and `grafana.yourdomain.com`.

### Done When
- `aws sts get-caller-identity` returns your IAM user.
- Your S3 state bucket exists.

---

## Phase 1 — Infrastructure as Code (Terraform)

### Goal
Create all AWS resources automatically with code—no clicking around in the AWS Console!

### What You Build (`deploy/infra/terraform/`)
- **Networking:** 1 VPC (`10.0.0.0/16`), subnets, Internet Gateway, route tables.
- **Firewalls (Security Groups):**
  - `sg-ops` (SSH/Jenkins/Grafana from your IP; OTel/Prometheus scrape ports from VPC)
  - `sg-k8s-master` (80/443 public; K8s API + internal ports from VPC)
  - `sg-k8s-worker` (internal VPC traffic only)
- **IAM Roles (Instance Profiles):**
  - `ops-role`: push to ECR, read Secrets Manager/SSM.
  - `k8s-node-role`: pull from ECR, manage EBS volumes (EBS CSI), read Secrets Manager (ESO), scale ASG (Cluster Autoscaler).
- **AWS ECR Repositories (5 repos):** `dbnodesfs/coordinator`, `dbnodesfs/worker`, `dbnodesfs/storage-node`, `dbnodesfs/embedder`, `dbnodesfs/web`.
- **AWS Secrets Manager:** Create secret `dbnodesfs/prod` with `AUTH_SECRET`, `API_TOKEN`, `MONGO_URI` (Atlas), `REDIS_URL` (Managed Redis), `QDRANT_URL` & `QDRANT_API_KEY` (Qdrant Cloud), `GOOGLE_CLIENT_ID`, `ADMIN_EMAIL`.
- **EC2 Compute:**
  - `ops-1` (`t3.medium`)
  - `k8s-master-1` (`t3.medium` for `kubeadm`)
  - `k8s-app-1` (`t3.medium` Spot)
  - **Launch Template + Auto Scaling Group** (`min=3, desired=3, max=6`) for `k8s-storage-1..3` (`t3.small` Spot) with `user_data` ready to auto-join the cluster.
- **Output:** Terraform automatically generates an `inventory.ini` file with all EC2 IP addresses for Ansible.

### Done When
- `terraform apply` finishes cleanly and shows all 6 EC2 IPs and 5 ECR URLs.
- You can SSH into `ops-1` and `k8s-master-1`.

---

## Phase 2 — Server Configuration & Kubernetes Install (Ansible)

### Goal
Turn blank Ubuntu EC2 servers into a working multi-node Kubernetes cluster + an Ops server with one Ansible command.

### What You Build (`deploy/infra/ansible/`)
1. **`common.yml` (all EC2s):** Update OS, set timezone, enable UFW firewall, install `node_exporter` (for Prometheus hardware monitoring), disable swap (if using `kubeadm`).
2. **`k8s-master.yml` (`k8s-master-1`):**
   - Install `k3s` server (or `kubeadm init` + Calico CNI).
   - Save the cluster join token/command into **AWS SSM Parameter Store** so new storage EC2s can auto-join later.
3. **`k8s-workers.yml` (`k8s-app-1` & `k8s-storage-1..3`):**
   - Join each EC2 to `k8s-master-1`.
   - Label `k8s-app-1` as `role=app`.
   - Label `k8s-storage-1..3` as `role=storage`.
4. **`ops.yml` (`ops-1`):**
   - Install Docker & Docker Compose.
   - Start **Jenkins** container (with Docker CLI, Trivy, Gitleaks, AWS CLI, pnpm/Node 22).
   - Prepare folder `/opt/monitoring` for Grafana/Prometheus/Loki/Tempo (started in Phase 7).

### Done When
- Running `kubectl get nodes --show-labels` on `k8s-master-1` shows **5 Ready nodes**:
  - `k8s-master-1` (`control-plane`)
  - `k8s-app-1` (`role=app`)
  - `k8s-storage-1`, `k8s-storage-2`, `k8s-storage-3` (`role=storage`)
- Jenkins UI opens in your browser at `http://<ops-1-ip>:8080`.

---

## Phase 3 — Kubernetes Platform Add-ons (Helm)

### Goal
Install the "helper operators" that give your raw Kubernetes cluster cloud superpowers (hard drives, HTTPS, secrets, GitOps, autoscaling).

### What You Install (via `helm install`)
1. **AWS EBS CSI Driver:** Lets pods automatically create and attach AWS EBS hard drives.
2. **NGINX Ingress Controller:** Handles incoming web traffic (`80`/`443`) and routes it to `web` and `coordinator`.
3. **cert-manager:** Talks to Let's Encrypt to give you free automatic HTTPS certificates.
4. **External Secrets Operator (ESO):** Syncs secrets from AWS Secrets Manager (`dbnodesfs/prod`) into K8s.
5. **ArgoCD:** Watches your Git repo and keeps your cluster synced automatically.
6. **KEDA:** Watches Redis queues to autoscale `worker` pods.
7. **Cluster Autoscaler:** Watches for `Pending` pods and tells your AWS ASG to launch more storage EC2s.

### Done When
- `kubectl get pods -A` shows all platform pods `Running`.
- ArgoCD UI is reachable and shows a healthy empty dashboard.

---

## Phase 4 — Kubernetes Manifests & GitOps (ArgoCD)

### Goal
Write the Kubernetes YAML files for all DBNodesFS services and let **ArgoCD** deploy them.

### What You Build (`deploy/k8s/`)
Using **Kustomize** (`base/` + `overlays/prod/`):
- **Namespace:** `dbnodesfs`
- **`ConfigMap`:** Non-secret env vars (`CHUNK_SIZE_BYTES`, `REPLICATION_FACTOR`, `EMBEDDING_MODEL`, etc.).
- **`ExternalSecret`:** Pulls `dbnodesfs/prod` from AWS Secrets Manager -> creates K8s `Secret` `dbnodesfs-secrets`.
- **Managed Databases (External — no K8s StatefulSets needed!):**
  - `coordinator` and `worker` connect to **MongoDB Atlas**, **Managed Cloud Redis**, and **Qdrant Cloud** via `dbnodesfs-secrets` (remember to allow `k8s-app-1`'s IP in MongoDB Atlas Network Access).
- **Storage Nodes (`StatefulSet`, `replicas: 3`, Headless Service `storage-node`):**
  - `nodeSelector: role=storage`
  - `podAntiAffinity` by hostname (guarantees **1 pod per storage EC2**)
  - `volumeClaimTemplates`: 20 GB EBS `gp3` mounted at `/data`
  - Env: `STORAGE_NODE_ID=$(POD_NAME)`, `STORAGE_NODE_ADVERTISE_URL=http://$(POD_NAME).storage-node.dbnodesfs.svc.cluster.local:5001`
- **App Services (`Deployments` pinned to `role=app`):**
  - `coordinator` (`replicas: 2`, readiness/liveness on `/health`, HPA 2–5)
  - `worker` (`replicas: 1`, KEDA ScaledObject 1–5 on Redis BullMQ queue)
  - `embedder` (`replicas: 1`, `memory: 2Gi–3Gi`, startupProbe for ML model download)
  - `web` (`replicas: 2`, Nginx serving React bundle)
- **Ingress:** Routes `app.yourdomain.com` -> `web` and `api.yourdomain.com` -> `coordinator` (with `proxy-body-size: 60m` for 50 MB file uploads).
- **ArgoCD Application:** Points to `deploy/k8s/overlays/prod` with `selfHeal: true` and `prune: true`.

### Done When
- ArgoCD shows status **Synced & Healthy** (all green!).
- `kubectl get pods -n dbnodesfs -o wide` proves `storage-node-0`, `1`, `2` are running on **3 different EC2 servers**.
- `curl https://api.yourdomain.com/nodes` lists all 3 healthy storage nodes!

---

## Phase 5 — Automated CI Pipeline (Jenkins + ECR + GitOps)

### Goal
Every time you `git push`, Jenkins tests, scans, builds, pushes Docker images, and triggers ArgoCD—zero manual SSH deploys!

### What You Build (Upgraded `Jenkinsfile`)
1. **Stage 1 — Secret Scan:** Run `gitleaks detect` (stops the build if anyone accidentally committed a password or AWS key).
2. **Stage 2 — Build & Typecheck:** Run `pnpm install --frozen-lockfile && pnpm build` and web typecheck.
3. **Stage 3 — Parallel Docker Builds:** Build all 5 images (`coordinator`, `worker`, `storage-node`, `embedder`, `web`) tagged with the short git commit SHA (e.g., `sha-a1b2c3d`).
4. **Stage 4 — Vulnerability Scan:** Run `trivy image --severity HIGH,CRITICAL` on every image.
5. **Stage 5 — Push to AWS ECR:** Login via `ops-1`'s IAM Role and push all 5 tagged images.
6. **Stage 6 — GitOps Tag Update:** Update image tags in `deploy/k8s/overlays/prod/kustomization.yaml` and push to Git.
7. **Stage 7 — Smoke Test & Notify:** Wait for ArgoCD rollout, check `https://api.yourdomain.com/health`, and send a Slack/Discord message.

### Done When
- Making a tiny UI text change and pushing to `main` automatically triggers Jenkins -> updates ECR -> ArgoCD rolls out new pods with zero downtime!

---

## Phase 6 — Security Hardening (Zero-Trust Check)

### Goal
Make sure attackers cannot reach your databases or storage nodes even if one web container is compromised.

### Steps
1. Apply Kubernetes **NetworkPolicies** (Calico/Cilium):
   - Default deny all ingress traffic in namespace `dbnodesfs`.
   - Explicitly allow only the exact paths needed (`Ingress` -> `web`/`coordinator`; `coordinator` & `worker` -> `storage-node:5001`; `worker` -> `embedder:8000`).
2. Run containers as **non-root users** where possible and drop unused Linux capabilities.
3. Verify zero `.env` files exist on any EC2 server and no static AWS access keys exist in Jenkins or K8s.

### Done When
- Running a temporary test pod inside K8s and trying `curl http://storage-node-0.storage-node:5001/health` or `http://embedder:8000/health` gets **blocked** by NetworkPolicy, while `coordinator` and `worker` still work normally.

---

## Phase 7 — Monitoring, Logging & Tracing (OTel + Grafana on `ops-1`)

### Goal
See the health of every EC2 server, container, database, and file upload in one dashboard—and get instant alerts when something breaks.

### What You Build
1. **On `ops-1` (`/opt/monitoring/docker-compose.yml`):**
   - **Prometheus** (stores metrics)
   - **Grafana Loki** (stores logs)
   - **Grafana Tempo** (stores distributed traces)
   - **Alertmanager** (sends alerts to Slack/Discord/Email)
   - **Grafana** (beautiful UI combining all three!)
2. **Inside Kubernetes (`monitoring` namespace):**
   - **OpenTelemetry Collector** (ships K8s metrics, container Pino JSON logs, and app OTLP traces to `ops-1`).
   - **Exporters:** `kube-state-metrics` + `node_exporter` on all EC2s (Atlas, Managed Redis, and Qdrant Cloud provide their own built-in dashboards, while `coordinator`/`worker` expose BullMQ queue & DB latency metrics via OTel/Prometheus).
3. **App Instrumentation (small code additions):**
   - Node (`coordinator`, `worker`): `@opentelemetry/sdk-node` + `prom-client` (`/metrics`).
   - Python (`embedder`): `opentelemetry-instrumentation-fastapi` + `prometheus-fastapi-instrumentator`.
4. **Alerts to Configure:**
   - Storage node `down` for > 30s
   - Any storage EC2 disk > 80% full
   - BullMQ failed jobs > 0
   - Coordinator HTTP 5xx rate > 1%

### Done When
- You upload a file in DBNodesFS and can see:
  1. Its **trace** across `coordinator -> storage-node -> worker -> embedder -> qdrant` in Grafana Tempo.
  2. Its **Pino JSON logs** in Grafana Loki.
  3. Disk/CPU/queue graphs in Grafana Prometheus dashboards.

---

## Phase 8 — Backups, Scaling & Chaos Testing

### Goal
Prove your DevOps system actually survives real disasters!

### Steps
1. **Automated Backups (Velero):** Install Velero pointing to an S3 bucket (`dbnodesfs-backups`) with a nightly schedule backing up namespace `dbnodesfs` + EBS snapshots.
2. **Scale-Up Test:** Change `storage-node` replicas from `3` -> `4` in Git -> watch ArgoCD create `storage-node-3` -> Cluster Autoscaler triggers AWS ASG -> a 4th EC2 boots, joins K8s, and appears as `healthy` in DBNodesFS Admin UI! (Then scale back to `3`.)
3. **Chaos Test (Kill a Storage Server!):**
   - Upload a test file.
   - Go to AWS Console and **Terminate `k8s-storage-3`**!
   - Watch what happens:
     1. Alertmanager sends you a *"Storage node down"* alert.
     2. Download the file -> **still works** (served from `storage-node-0` and `1` with SHA-256 verification!).
     3. Within ~2–3 minutes, AWS ASG launches a brand-new EC2 -> auto-joins K8s -> `storage-node-2` starts up with its EBS volume -> turns `healthy` again!

### Done When
- Your cluster survives a live EC2 termination with **zero data loss and zero manual intervention**.
