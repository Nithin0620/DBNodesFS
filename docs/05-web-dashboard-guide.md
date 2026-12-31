# 05 — Web Dashboard Guide (User & Admin UI)

The DBNodesFS web frontend (`apps/web`) is a React 18 + Vite single-page application served by `nginx:alpine` at **`https://dbnodefs.ssh.net.in`**.

---

## 1. How the Web Container Works (`apps/web/nginx.conf`)

When you visit `https://dbnodefs.ssh.net.in`:
1. **NGINX Ingress** (on `k8s-master-1` port `443`) terminates HTTPS using the Let's Encrypt certificate (`dbnodesfs-tls`) and forwards traffic to the `web` Service (`:80`).
2. Inside the `web` pod, [apps/web/nginx.conf](https://github.com/Nithin0620/DBNodesFS/blob/main/apps/web/nginx.conf) handles two routes:
   - **`/api/`** -> proxied directly to **`http://coordinator:4000/`** over private Kubernetes networking (`client_max_body_size 60m;` supports up to 50 MB uploads, same-origin so zero CORS issues!).
   - **`/`** -> serves `/usr/share/nginx/html` (`try_files $uri /index.html;` so React client-side routes like `/dashboard` work on refresh).

---

## 2. How to Open & Sign In

1. Open **`https://dbnodefs.ssh.net.in`** in any browser.
2. On the **Landing Page** ([Landing.tsx](https://github.com/Nithin0620/DBNodesFS/blob/main/apps/web/src/Landing.tsx)), click **Sign in with Google**.
   - Requires `https://dbnodefs.ssh.net.in` to be listed under **Authorized JavaScript origins** in Google Cloud Console for your `GOOGLE_CLIENT_ID`.
   - Note: `VITE_GOOGLE_CLIENT_ID` is injected at build time by Jenkins from AWS Secrets Manager (`dbnodesfs/prod`) into [Dockerfile.web](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/docker/Dockerfile.web).
3. After signing in:
   - Regular users get role **`user`** and their own isolated workspace (`ws-<userId>`).
   - Any email listed in `ADMIN_EMAIL` (AWS Secrets Manager) gets role **`admin`** and unlocks the **`Infrastructure`** tab!

---

## 3. Tab-by-Tab Walkthrough

### Tab 1: Overview (`Overview.tsx`)
- Shows your workspace summary: signed-in user, workspace ID, live `coordinator` health (`GET /health`), file count, storage usage, and quick navigation to upload files.

### Tab 2: My Files (`Files.tsx`)
- **Upload a file:** Uses the resumable chunked upload protocol (`POST /uploads/init` -> `PUT /uploads/:id/chunks/:i` -> `POST /uploads/:id/complete`) with automatic retry so uploads survive mid-flight storage-node or coordinator crashes.
- **Inspect Chunk Placement ("Locations"):** Calls `GET /files/:id/locations` to show **which exact storage nodes** (`storage-node-0`, `storage-node-1`, ...) hold every chunk of that file and each chunk's SHA-256 hash.
- **Download:** Streams from `GET /files/:id/download` with transparent SHA-256 verification and automatic replica fallback.
- **Delete:** Marks the file deleted, clears its AI vectors from Qdrant Cloud, and triggers BullMQ `QUEUE_GC` to delete unreferenced chunks from storage disks.
- **Index Status badge:** Shows live AI pipeline state (`pending` -> `extracting` -> `indexing` -> `indexed`, or `skipped` for non-text binary files).

### Tab 3: Search & Ask (`Search.tsx` + `Chat.tsx`)
- **Hybrid Search mode:** Queries `POST /search` (Qdrant dense + BM25 sparse RRF fusion) and displays ranked matching text snippets with scores, filenames, and chunk indices.
- **AI Chat mode (`Chat.tsx`):**
  - Create, rename, switch, and delete persistent chat sessions (`/chat/sessions`).
  - **File scoping:** Optionally pin specific files (`fileIds`) so the AI searches *only* inside those documents.
  - **Streaming answers:** Tokens stream live over Server-Sent Events (`?stream=1`), with clickable numbered citations (`[1]`, `[2]`) linking directly back to the exact file and chunk snippet!

### Tab 4: Billing (`Billing.tsx`)
- Shows your current subscription (**Starter Free**, **Pro $12/mo**, **Cluster Scale $39/mo**, or **Pay-As-You-Go**), monthly `UsageLedger` progress bars (`logicalBytes`, `replicatedBytes`, `downloadBytes`, `aiQueries`), and checkout history (`PaymentEvent`).
- Lets you switch plans or toggle between fixed Plan mode and PAYG mode via `POST /billing/checkout`.

### Tab 5: Infrastructure (`Admin.tsx` — Admin Only)
This is your live cluster control center:

1. **Storage Nodes Table (`GET /nodes`):**
   - Lists every storage node's `nodeId`, Kubernetes DNS `advertiseUrl`, status (`healthy`, `draining`, `down`), EBS disk usage (`usedBytes` / `freeBytes`), `chunkCount`, and last heartbeat timestamp.
   - **Drain button (`PATCH /admin/nodes/:nodeId` -> `draining`):** Stops placing *new* chunks on that node while keeping existing chunks readable and queuing a `repair` job to copy its chunks to other healthy nodes. Does **not** kill the EC2/pod.
   - **Activate button (`PATCH /admin/nodes/:nodeId` -> `healthy`):** Returns a draining node to active placement.
2. **Cluster Settings Form (`GET/PUT /admin/settings`):**
   - **Replication Factor:** How many copies of each chunk to store (must be `<= healthy nodes` and `<= Desired Nodes`).
   - **Chunk Size in Bytes:** Size of each chunk split on new uploads (e.g., `4194304` = 4 MB, or `102400` = 100 KB for demos).
   - **Desired Nodes:** **Live-scales your real Kubernetes cluster & AWS EC2s!**
3. **Platform Billing & User Management:**
   - View platform-wide usage/revenue (`GET /admin/billing/overview`) and override any user's plan or status (`PATCH /admin/users/:userId/subscription`).

---

## 4. How Changing `Desired Nodes` Scales Real K8s Pods & AWS EC2s

```mermaid
flowchart TD
    UI["Admin UI: Save Desired Nodes = N"] --> Coord["coordinator reconcileNodes()"]
    Coord -->|PATCH statefulsets/storage-node/scale\nvia ServiceAccount RBAC| K8s["Kubernetes StatefulSet\nstorage-node"]
    K8s --> Spread["topologySpreadConstraints\n(maxSkew: 1, nodeTaintsPolicy: Honor)"]

    Spread -->|N = 1| Case1["1 pod (storage-node-0)\nAfter 3m idle, Cluster Autoscaler\nshrinks AWS ASG 2 -> 1 EC2!"]
    Spread -->|N = 2| Case2["2 pods (1 per storage EC2)\nCluster Autoscaler grows AWS ASG\n1 -> 2 EC2s automatically!"]
    Spread -->|N = 3..5| Case3["3..5 pods spread evenly across\nthe 2 storage EC2s (e.g., 2+2 or 3+2)\nEach pod gets its own 20 Gi gp3 EBS!"]
```

### Safe Node Maintenance Runbook (Using Drain + Kubernetes)
If you want to manually reboot or upgrade a storage EC2 without losing availability:
1. In **Infrastructure tab**, click **Drain** on the target `storage-node-X` (wait ~15s for repair to copy chunks).
2. On `k8s-master-1`: `kubectl drain <ec2-node-name> --ignore-daemonsets --delete-emptydir-data`.
3. Perform maintenance, then run `kubectl uncordon <ec2-node-name>`.
4. Click **Activate** in the Infrastructure tab to resume new chunk writes.
