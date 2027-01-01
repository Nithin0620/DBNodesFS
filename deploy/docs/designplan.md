# DBNodesFS — Deployment Design Plan (Easy Guide)

This document explains **how the whole system is designed**, **why every server exists**, and **how Kubernetes + AWS work together** to keep DBNodesFS running even when a server dies.

---

<!-- agy --conversation=91457a2c-7d86-476f-af25-af7bdea6055d -->

## 1. The Big Picture

DBNodesFS has **3 tiers**:
- **Stateless apps (in Kubernetes on `k8s-master-1`, 8 GB RAM):** `web` (React UI), `coordinator` (Node API), `worker` (BullMQ background jobs), `embedder` (Python FastAPI AI model)
- **Managed Cloud Databases (outside AWS EC2):** **MongoDB Atlas** (metadata), **Managed Cloud Redis** (BullMQ job queue), **Qdrant Cloud** (AI vectors)
- **Distributed storage (in Kubernetes on 2 separate EC2s):** `storage-node-0`, `storage-node-1` (stores replicated file chunks on dedicated EBS disks, `REPLICATION_FACTOR=2`)

When you run everything on **one** computer, a single crash destroys all copies of your files.
In this design, we spread DBNodesFS across **4 AWS EC2 servers (8 vCPUs total, fitting cleanly inside the AWS Free Plan cap)**, putting **each storage node on its own EC2 server** so it behaves like a real distributed file system.

```mermaid
flowchart TB
    User["End User Browser"] -->|HTTPS| Ingress["NGINX Ingress + TLS"]

    subgraph AWS_VPC["AWS VPC (10.0.0.0/16)"]
        subgraph OPS["EC2: ops-1 (c7i-flex.large, 4 GB)"]
            Jenkins["Jenkins CI + Docker + Trivy"]
            Grafana["Grafana + Prometheus + Loki + Tempo"]
        end

        subgraph MASTER["EC2: k8s-master-1 (m7i-flex.large, 8 GB, role=app)"]
            CP["K8s Control Plane (kubeadm + etcd)"]
            Argo["ArgoCD + ESO + cert-manager"]
            Ingress
            Web["web"]
            Coord["coordinator (2 replicas)"]
            Worker["worker (KEDA autoscaled)"]
            Embed["embedder (FastAPI)"]
        end

        subgraph ASG["AWS Auto Scaling Group (role=storage, min=2, desired=2)"]
            S1["EC2: k8s-storage-1 (t3.small) -> storage-node-0 + EBS"]
            S2["EC2: k8s-storage-2 (t3.small) -> storage-node-1 + EBS"]
        end
    end

    subgraph CLOUD_DB["Managed Cloud Services"]
        Atlas[("MongoDB Atlas")]
        Redis[("Managed Cloud Redis")]
        Qdrant[("Qdrant Cloud")]
    end

    Ingress --> Web
    Ingress --> Coord
    Coord --> Atlas & Redis & Qdrant
    Coord --> S1 & S2
    Worker --> Atlas & Redis & Qdrant & Embed & S1 & S2
    Jenkins -->|Push images| ECR["AWS ECR"]
    Argo -->|Pull YAML| Git["GitHub GitOps Repo"]
    CP -.->|Manages| ASG
    MASTER & ASG -.->|OTel Metrics/Logs/Traces| Grafana
    AWS_SM["AWS Secrets Manager"] -.->|Synced by ESO| MASTER
```

---

## 2. Server-by-Server Breakdown (4 EC2 Servers = 8 vCPUs)

AWS Free Plan caps accounts at **8 vCPUs** and allows Free-Tier-eligible On-Demand instances (`c7i-flex.large`, `m7i-flex.large`, `t3.small`). Here is how our 4 EC2s maximize that budget:

| Server Name | EC2 Type | Specs | What Runs Inside | Why It Is Sized This Way |
| :--- | :--- | :---: | :--- | :--- |
| **`ops-1`** | `c7i-flex.large` | 2 vCPU, **4 GB RAM**, 40 GB disk | Jenkins, Docker Buildx, Trivy, Grafana, Prometheus, Loki, Tempo, Alertmanager | **Rule #1 of DevOps:** Keeps heavy CI builds and monitoring completely off Kubernetes. If K8s crashes, `ops-1` is still alive to send alerts! |
| **`k8s-master-1`** | `m7i-flex.large` | 2 vCPU, **8 GB RAM**, 40 GB disk | `kubeadm` Control Plane (`etcd`, `apiserver`), ArgoCD, ESO, Ingress, cert-manager, **and** `coordinator`, `worker`, `embedder`, `web` | Untainted & labeled `role=app` so its huge 8 GB RAM comfortably runs both the control plane (~1.5 GB) and stateless DBNodesFS apps (~2.5 GB) inside the 8 vCPU cap. |
| **`k8s-storage-1`** | `t3.small` (ASG) | 2 vCPU, **2 GB RAM**, 20 GB disk | `storage-node-0` + EBS `/data` | Dedicated server #1 for chunk replicas. |
| **`k8s-storage-2`** | `t3.small` (ASG) | 2 vCPU, **2 GB RAM**, 20 GB disk | `storage-node-1` + EBS `/data` | Dedicated server #2 for chunk replicas. |

> **We use `kubeadm` (raw Kubernetes):** Great for learning real Kubernetes internals (`etcd`, `kubelet`, Calico CNI) and interviews. Because `kubeadm` join tokens expire after 24h, Phase 2 adds a small CronJob on `k8s-master-1` to refresh `/dbnodesfs/kubeadm-join` in AWS SSM Parameter Store so ASG auto-replacements always succeed.

---

## 3. How Kubernetes Keeps 1 Storage Node per EC2 Server

In Kubernetes, **each EC2 server registers itself as a Node** by running a small agent (`kubelet` / `k3s-agent`).
To make sure Kubernetes **never** puts two storage nodes on the same EC2, we use three Kubernetes features together:

### Step A: Node Labels
When each EC2 joins the cluster, we give it a label:
- `k8s-master-1` is untainted and gets label: `role=app`
- `k8s-storage-1`, `k8s-storage-2` get label: `role=storage`

### Step B: StatefulSet + `nodeSelector` + `topologySpreadConstraints` (`maxSkew: 1`)
We deploy `storage-node` as a **StatefulSet** (not a normal Deployment):
1. **`nodeSelector: role=storage`** -> Tells K8s: *"Only put `storage-node` pods on EC2s labeled `role=storage`."*
2. **`topologySpreadConstraints` (`maxSkew: 1`, `topologyKey: kubernetes.io/hostname`)** -> Spreads storage pods evenly across your storage EC2s:
   - `Desired Nodes = 1` -> **1 pod** (`storage-node-0`); Cluster Autoscaler scales AWS ASG down `2 -> 1` EC2 after 3 min idle!
   - `Desired Nodes = 2` -> **2 pods** (1 on `k8s-storage-1`, 1 on `k8s-storage-2`; Cluster Autoscaler scales AWS ASG `1 -> 2` EC2s!)
   - `Desired Nodes = 3` -> **3 pods** (2 on one storage EC2 + 1 on the other)
   - `Desired Nodes = 4` -> **4 pods** (**2 pods on `k8s-storage-1` + 2 pods on `k8s-storage-2`**, each with its own 20 Gi AWS EBS disk!)
3. **Admin UI Live Scaling (`Desired Nodes`):** `coordinator` has a least-privilege Kubernetes `Role` (`statefulsets/scale` on `storage-node`) so changing **Desired Nodes** in the web Admin dashboard drains excess pods (on scale-down) and directly patches `storage-node` replicas, while ArgoCD's `ignoreDifferences` preserves your live replica count.
4. **Stable Pod Names & DNS (Headless Service)** -> A StatefulSet names pods `storage-node-0`, `storage-node-1`, `storage-node-2`... and gives each a permanent internal address:
   - `STORAGE_NODE_ID` = `storage-node-0` (matches the pod name)
   - `STORAGE_NODE_ADVERTISE_URL` = `http://storage-node-0.storage-node.dbnodesfs.svc.cluster.local:5001`

This works directly with DBNodesFS's existing heartbeat code—no code rewrite needed!

### Step C: Persistent Disks (AWS EBS CSI Driver)
Each `storage-node` pod asks for a 20 GB **AWS EBS `gp3` volume** mounted at `/data` (`STORAGE_NODE_DATA_DIR=/data`).
Because EBS is a network-attached AWS hard drive, it lives independently of the EC2 server's CPU/RAM.

---

## 4. What Happens When a Storage EC2 Crashes? (Auto-Healing)

Remember this key rule: **Kubernetes manages pods; AWS manages EC2 servers.**
To make a dead EC2 replace itself automatically, we connect them using **AWS Auto Scaling Group (ASG) + Launch Template + Cluster Autoscaler**:

```mermaid
flowchart LR
    Crash["1. k8s-storage-2 dies"] --> K8s["2. K8s marks node NotReady & DBNodesFS marks storage-node-1 down"]
    Crash --> ASG["3. AWS ASG sees dead EC2 & launches a brand-new EC2"]
    ASG --> Boot["4. New EC2 runs user_data script -> joins K8s with role=storage"]
    Boot --> Sched["5. K8s puts Pending storage-node-1 onto new EC2"]
    Sched --> Disk["6. AWS EBS CSI re-attaches the old /data disk (or DBNodesFS repairs chunks)"]
    Disk --> Back["7. storage-node-1 sends heartbeat -> Coordinator marks it healthy!"]
```

### How Dynamic Scaling Works Inside the 8-vCPU Limit
1. **Scale Down (`Desired Nodes = 1`):** In the Admin UI, set `Desired Nodes = 1`. `coordinator` drains `storage-node-1`, queues a repair job, waits 15s, then patches `storage-node` StatefulSet `replicas: 1`. After `k8s-storage-2` sits empty for 3 minutes, **Cluster Autoscaler** scales the AWS ASG from `2 -> 1` EC2!
2. **Scale Back to 2 (`Desired Nodes = 2`):** `coordinator` patches `replicas: 2` -> `storage-node-1` starts -> **Cluster Autoscaler** scales AWS ASG `1 -> 2` -> `topologySpreadConstraints` places 1 pod per EC2!
3. **Scale Beyond 2 (`Desired Nodes = 3 or 4`):** AWS ASG stays at `max_size = 2` EC2s (inside AWS Free Plan's 8 vCPUs), while **`topologySpreadConstraints (maxSkew: 1)`** evenly places multiple `storage-node` pods across both storage EC2s (e.g., `4` = 2 pods on `k8s-storage-1` + 2 pods on `k8s-storage-2`, each with its own dedicated 20 Gi EBS volume!).

### What about Safe Maintenance (Draining a Storage Node)?
Before intentionally shutting down a storage EC2 for upgrades:
1. Call DBNodesFS admin API: `PATCH /admin/nodes/storage-node-1` with `{ "status": "draining" }` so no new chunks are placed on it.
2. Run `kubectl drain <ec2-node-name> --ignore-daemonsets`.
3. Perform maintenance, uncordon, and set status back to `healthy`.

---

## 5. Secrets & Configuration Design (No `.env` Files!)

Instead of copying `.env` files onto servers, we split configuration into two buckets:

### Non-Sensitive Config -> Kubernetes `ConfigMap` (safe in Git)
From `.env.example`:
- `NODE_ENV=production`, `LOG_LEVEL=info`
- `COORDINATOR_PORT=4000`, `COORDINATOR_URL=http://coordinator:4000`
- `EMBEDDER_URL=http://embedder:8000`, `EMBEDDING_MODEL=BAAI/bge-small-en-v1.5`, `SPARSE_MODEL=Qdrant/bm25`
- `QDRANT_COLLECTION=chunks_current`
- `LLM_BASE_URL` & `LLM_MODEL`
- `CHUNK_SIZE_BYTES=4194304`, `REPLICATION_FACTOR=2`
- `NODE_HEARTBEAT_INTERVAL_MS=5000`, `NODE_HEARTBEAT_TIMEOUT_MS=15000`

### Sensitive Secrets -> **AWS Secrets Manager** (`dbnodesfs/prod`)
Never committed to Git:
- `AUTH_SECRET`
- `API_TOKEN`
- `GOOGLE_CLIENT_ID` & `ADMIN_EMAIL`
- `MONGO_URI` (MongoDB Atlas `mongodb+srv://...`)
- `REDIS_URL` (Managed Cloud Redis `rediss://...`)
- `QDRANT_URL` & `QDRANT_API_KEY` (Qdrant Cloud)
- `LLM_API_KEY`

**How pods read them:**
We install **External Secrets Operator (ESO)** inside Kubernetes. ESO uses the EC2's **IAM Role** (no hardcoded AWS keys!) to read `dbnodesfs/prod` from AWS Secrets Manager and automatically create a Kubernetes `Secret` called `dbnodesfs-secrets`. Pods load it via `envFrom`.

---

## 6. Networking & Security (Defense in Depth)

We lock down the system at **3 layers**:

1. **Layer 1 — AWS Security Groups (Server Firewall):**
   - **Public Internet (`0.0.0.0/0`)** can ONLY reach ports `80` and `443` (HTTPS Ingress).
   - **Your Home IP ONLY** can reach SSH (`22`), Jenkins UI (`8080`), Grafana UI (`3000`), and K8s API (`6443`) — or even better, access them over a VPN/SSH tunnel so zero admin ports are public!
   - **Internal VPC (`10.0.0.0/16`) ONLY** for K8s inter-node ports (`6443`, `10250`, Calico/Flannel ports), databases, and OTel collector traffic.

2. **Layer 2 — HTTPS Everywhere (`NGINX Ingress` + `cert-manager`):**
   - `app.yourdomain.com` -> `web` service (`:80`)
   - `api.yourdomain.com` -> `coordinator` service (`:4000`) with `proxy-body-size: 60m` (since DBNodesFS allows 50 MB raw uploads!)
   - `cert-manager` gets free Let's Encrypt SSL certificates and auto-renews them.

3. **Layer 3 — Kubernetes NetworkPolicies (`Calico` or `Cilium`):**
   Even inside the cluster, pods cannot talk freely:
   - Default rule: **Deny all ingress traffic** inside namespace `dbnodesfs`.
   - Allow `Ingress` -> `web` and `coordinator`.
   - Allow `coordinator` and `worker` -> `storage-node:5001` (and `worker` -> `embedder:8000`).
   - Outbound HTTPS/TLS egress allows `coordinator` and `worker` to connect to **MongoDB Atlas**, **Managed Redis**, and **Qdrant Cloud**.
   - Nobody outside `coordinator` and `worker` can ever reach `storage-node` or `embedder`!

---

## 7. Scaling & Backup Summary

| Need | How We Handle It |
| :--- | :--- |
| **More API traffic** | `coordinator` Deployment has an **HPA** (Horizontal Pod Autoscaler: 2 to 5 pods based on CPU). |
| **Heavy file indexing / embedding** | `worker` Deployment uses **KEDA** to watch Redis/BullMQ queue length and automatically spin up extra worker pods. |
| **More file storage capacity** | Increase `storage-node` StatefulSet replicas -> **Cluster Autoscaler** tells AWS ASG to launch a new storage EC2. |
| **Disaster Recovery / Backups** | **Velero** runs every night to back up all K8s manifests + `storage-node` EBS snapshots into an **AWS S3 bucket** (while Atlas, Redis, and Qdrant Cloud manage their own backups). |
