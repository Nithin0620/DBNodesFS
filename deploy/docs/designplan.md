# DBNodesFS — Deployment Design Plan (Easy Guide)

This document explains **how the whole system is designed**, **why every server exists**, and **how Kubernetes + AWS work together** to keep DBNodesFS running even when a server dies.

---

## 1. The Big Picture

DBNodesFS has **3 tiers**:
- **Stateless apps (in Kubernetes on `k8s-app-1`):** `web` (React UI), `coordinator` (Node API), `worker` (BullMQ background jobs), `embedder` (Python FastAPI AI model)
- **Managed Cloud Databases (outside AWS EC2):** **MongoDB Atlas** (metadata), **Managed Cloud Redis** (BullMQ job queue), **Qdrant Cloud** (AI vectors)
- **Distributed storage (in Kubernetes on 3 separate EC2s):** `storage-node-0`, `storage-node-1`, `storage-node-2` (stores actual file chunks on dedicated EBS disks)

When you run everything on **one** computer, a single crash destroys all 3 copies of your files.
In this design, we spread DBNodesFS across **multiple AWS EC2 servers**, putting **each storage node on its own EC2 server** so it behaves like a real distributed file system.

```mermaid
flowchart TB
    User["End User Browser"] -->|HTTPS| Ingress["NGINX Ingress + TLS"]

    subgraph AWS_VPC["AWS VPC (10.0.0.0/16)"]
        subgraph OPS["EC2: ops-1 (t3.medium)"]
            Jenkins["Jenkins CI + Docker + Trivy"]
            Grafana["Grafana + Prometheus + Loki + Tempo"]
        end

        subgraph MASTER["EC2: k8s-master-1 (t3.small/medium)"]
            CP["K8s Control Plane (etcd + apiserver)"]
            Argo["ArgoCD + ESO + cert-manager"]
            Ingress
        end

        subgraph APP["EC2: k8s-app-1 (t3.medium Spot)"]
            Web["web"]
            Coord["coordinator (2 replicas)"]
            Worker["worker (KEDA autoscaled)"]
            Embed["embedder (FastAPI)"]
        end

        subgraph ASG["AWS Auto Scaling Group (role=storage)"]
            S1["EC2: k8s-storage-1 -> storage-node-0 + EBS"]
            S2["EC2: k8s-storage-2 -> storage-node-1 + EBS"]
            S3["EC2: k8s-storage-3 -> storage-node-2 + EBS"]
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
    Coord --> S1 & S2 & S3
    Worker --> Atlas & Redis & Qdrant & Embed & S1 & S2 & S3
    Jenkins -->|Push images| ECR["AWS ECR"]
    Argo -->|Pull YAML| Git["GitHub GitOps Repo"]
    CP -.->|Manages| APP & ASG
    APP & ASG -.->|OTel Metrics/Logs/Traces| Grafana
    AWS_SM["AWS Secrets Manager"] -.->|Synced by ESO| MASTER
```

---

## 2. Server-by-Server Breakdown (6 EC2 Servers)

Why did we choose **6 EC2s** instead of cramming everything on 1 server?

| Server Name | EC2 Type | Pricing | What Runs Inside | Why It Is Separate |
| :--- | :--- | :--- | :--- | :--- |
| **`ops-1`** | `t3.medium` (2 vCPU, 4 GB RAM, 40 GB disk) | On-Demand | Jenkins, Docker Buildx, Trivy, Grafana, Prometheus, Loki, Tempo, Alertmanager | **Rule #1 of DevOps:** Never run heavy CI builds or monitoring on the K8s Master. If K8s crashes, `ops-1` is still alive to send you an alert! |
| **`k8s-master-1`** | `t3.small` (`k3s`) or `t3.medium` (`kubeadm`) | On-Demand | K8s Control Plane (`etcd`, `apiserver`, scheduler), ArgoCD, External Secrets Operator, NGINX Ingress, cert-manager | The "brain" of Kubernetes needs calm CPU and fast disk (`etcd`). Keeping it clean prevents random cluster crashes. |
| **`k8s-app-1`** | `t3.medium` (2 vCPU, 4 GB RAM, 40 GB disk) | Spot (~65% cheaper) | `coordinator`, `worker`, `embedder`, `web` | Because Mongo, Redis, and Qdrant are managed cloud services, a lighter `t3.medium` comfortably fits our app pods + Python `embedder` (`BAAI/bge-small-en-v1.5`). |
| **`k8s-storage-1`** | `t3.small` (2 vCPU, 2 GB RAM) + 20 GB EBS | Spot (inside ASG) | `storage-node-0` | Dedicated server #1 for chunk replicas. |
| **`k8s-storage-2`** | `t3.small` (2 vCPU, 2 GB RAM) + 20 GB EBS | Spot (inside ASG) | `storage-node-1` | Dedicated server #2 for chunk replicas. |
| **`k8s-storage-3`** | `t3.small` (2 vCPU, 2 GB RAM) + 20 GB EBS | Spot (inside ASG) | `storage-node-2` | Dedicated server #3 for chunk replicas. |

> **Should I use `k3s` or `kubeadm`?**
> - Pick **`k3s`** if you want faster setup, lower RAM usage, and effortless auto-joining when new EC2s boot (its join token never expires).
> - Pick **`kubeadm`** if you want to practice raw Kubernetes bootstrapping for DevOps interviews (just note its join token expires every 24h, so you add a tiny CronJob to refresh it in AWS SSM).

---

## 3. How Kubernetes Keeps 1 Storage Node per EC2 Server

In Kubernetes, **each EC2 server registers itself as a Node** by running a small agent (`kubelet` / `k3s-agent`).
To make sure Kubernetes **never** puts two storage nodes on the same EC2, we use three Kubernetes features together:

### Step A: Node Labels
When each EC2 joins the cluster, we give it a label:
- `k8s-app-1` gets label: `role=app`
- `k8s-storage-1`, `2`, `3` get label: `role=storage`

### Step B: StatefulSet + `nodeSelector` + `podAntiAffinity`
We deploy `storage-node` as a **StatefulSet** (not a normal Deployment) with 3 replicas:
1. **`nodeSelector: role=storage`** -> Tells K8s: *"Only put `storage-node` pods on EC2s labeled `role=storage`."*
2. **`podAntiAffinity` (by hostname)** -> Tells K8s: *"Never put two `storage-node` pods on the same EC2 server."*
3. **Stable Pod Names & DNS (Headless Service)** -> A StatefulSet names pods `storage-node-0`, `storage-node-1`, `storage-node-2` and gives each a permanent internal address:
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
    Crash["1. k8s-storage-3 dies"] --> K8s["2. K8s marks node NotReady & DBNodesFS marks storage-node-2 down"]
    Crash --> ASG["3. AWS ASG sees dead EC2 & launches a brand-new EC2"]
    ASG --> Boot["4. New EC2 runs user_data script -> joins K8s with role=storage"]
    Boot --> Sched["5. K8s puts Pending storage-node-2 onto new EC2"]
    Sched --> Disk["6. AWS EBS CSI re-attaches the old /data disk (or DBNodesFS repairs chunks)"]
    Disk --> Back["7. storage-node-2 sends heartbeat -> Coordinator marks it healthy!"]
```

### What happens when we want to Scale Up (3 -> 4 Storage Nodes)?
1. You change `replicas: 3` -> `replicas: 4` in Git.
2. **ArgoCD** applies the change -> Kubernetes creates `storage-node-3`.
3. Because of `podAntiAffinity`, all 3 existing storage EC2s are full -> `storage-node-3` waits in **`Pending`**.
4. **Kubernetes Cluster Autoscaler** sees the `Pending` pod -> tells the AWS ASG to increase `desired` from `3` to `4`.
5. AWS launches `k8s-storage-4` -> `user_data` joins it to K8s -> `storage-node-3` starts and begins heartbeating!

### What about Safe Maintenance (Draining a Storage Node)?
Before intentionally shutting down a storage EC2 for upgrades:
1. Call DBNodesFS admin API: `PATCH /admin/nodes/storage-node-2` with `{ "status": "draining" }` so no new chunks are placed on it.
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
- `CHUNK_SIZE_BYTES=4194304`, `REPLICATION_FACTOR=3`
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
