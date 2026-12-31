# 04 — Complete API, Data Models, Queues & Configuration Reference

This is the exact reference for every HTTP route, MongoDB collection, BullMQ queue, and environment variable in DBNodesFS.

---

## 1. Coordinator HTTP API (`apps/coordinator` — Port `4000`)

In production, reach these directly at `https://dbnodefs-api.ssh.net.in<path>` or via the web proxy at `https://dbnodefs.ssh.net.in/api<path>`.
All routes except `/health`, `/auth/google`, and `/internal/heartbeat` require `Authorization: Bearer <jwt>`.

### Health & Authentication

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Returns `{ status: "ok", mongo: true }` (used by K8s liveness/readiness probes) |
| `POST` | `/auth/google` | Public | Body `{ credential }` (Google ID token) -> returns `{ token, user }` |
| `GET` | `/auth/me` | User | Returns current authenticated `{ user }` profile |

### File Storage & Resumable Uploads

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/files?filename=&mime=&workspaceId=&replicationFactor=` | User | Single-request raw `application/octet-stream` upload (up to 50 MB) with mid-upload failover & quorum |
| `POST` | `/uploads/init` | User | Start or resume a chunked upload (`{ filename, mime, size, idempotencyKey, replicationFactor?, sha256? }`) -> `{ uploadId, chunkSizeBytes, totalChunks, uploadedChunks }` |
| `PUT` | `/uploads/:uploadId/chunks/:index` | User | Upload one raw `application/octet-stream` chunk with failover; persists manifest entry atomically |
| `POST` | `/uploads/:uploadId/complete` | User | Verify all chunks, flip `uploading -> committed`, update usage, enqueue AI indexing |
| `GET` | `/files` | User | List committed files in workspace (newest first) |
| `GET` | `/files/:id/locations` | User | Show chunk-to-node replica map + live node statuses for a file |
| `GET` | `/files/:id/download` | User | Reassemble file from healthy/draining replicas with SHA-256 verification and automatic fallback |
| `DELETE` | `/files/:id` | User | Soft-delete file, remove Qdrant vectors + TextChunks, enqueue `QUEUE_GC` |

### AI Search, Ask & Chat Sessions

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/search` | User | Hybrid dense+sparse Qdrant RRF search (`{ query, topK?, fileIds? }`) -> `{ hits }` |
| `POST` | `/ask` | User | One-shot RAG question answering (`{ question, topK?, fileIds? }`) -> `{ answer, citations }` |
| `GET` | `/chat/sessions` | User | List user's chat sessions newest first |
| `POST` | `/chat/sessions` | User | Create a new chat session (`{ title?, fileIds? }`) |
| `GET` | `/chat/sessions/:id` | User | Fetch full chat session with messages and citations |
| `PATCH` | `/chat/sessions/:id` | User | Update session `title` or scoped `fileIds` |
| `DELETE` | `/chat/sessions/:id` | User | Delete a chat session |
| `POST` | `/chat/sessions/:id/messages` | User | Send a message (`?stream=1` enables SSE token streaming) -> returns/streams citations + grounded answer |

### Billing

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/billing/summary` | User | Returns current plan/PAYG subscription, monthly usage, estimated cost, and payment history |
| `POST` | `/billing/checkout` | User | Switch plan (`free`, `pro`, `scale`) or `payg` mode and record a `PaymentEvent` |

### Admin & Internal Cluster Control

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/internal/heartbeat` | Internal | Storage nodes report metrics every 5s; auto-triggers under-replicated repair when a node joins or recovers |
| `GET` | `/nodes` | Admin | List all registered storage nodes, disk stats, chunk counts, and statuses |
| `PATCH` | `/admin/nodes/:nodeId` | Admin | Set node status to `"healthy"` or `"draining"` (draining enqueues repair) |
| `GET` | `/admin/settings` | Admin | Read cluster `replicationFactor`, `chunkSizeBytes`, `desiredNodeCount` |
| `PUT` | `/admin/settings` | Admin | Update settings and reconcile storage nodes (in K8s, patches `StatefulSet/storage-node` scale!) |
| `GET` | `/admin/nodes/spawned` | Admin | List locally spawned dev storage nodes |
| `GET` | `/admin/billing/overview` | Admin | Platform-wide MRR, PAYG revenue, and usage summary |
| `GET` | `/admin/users` | Admin | List all users, roles, workspaces, and subscriptions |
| `PATCH` | `/admin/users/:userId/subscription` | Admin | Admin override for a user's billing mode, plan, or status (`active`/`past_due`) |

### Quick `curl` Verification Examples
```bash
# Public health check
curl -fsS https://dbnodefs-api.ssh.net.in/health

# Upload a file (using your Bearer JWT from browser localStorage)
curl -X POST "https://dbnodefs-api.ssh.net.in/files?filename=hello.txt&mime=text/plain" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/octet-stream" \
  --data-binary "DBNodesFS distributed storage test"

# Hybrid AI search
curl -X POST "https://dbnodefs-api.ssh.net.in/search" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"distributed storage","topK":5}'
```

---

## 2. Storage Node HTTP API (`apps/storage-node` — Port `5001`, Internal Only)

Blocked from external access by AWS Security Groups and Kubernetes Calico `NetworkPolicy` (`allow-storage-node`).

| Method | Path | Description |
| :--- | :--- | :--- |
| `PUT` | `/internal/chunks/:hash` | Verify SHA-256, idempotent check, atomic `.tmp` -> `rename` write (`limit: 8mb`) |
| `GET` | `/internal/chunks/:hash` | Read chunk, verify SHA-256 (`500 CORRUPT_CHUNK` on mismatch), return raw bytes |
| `HEAD` | `/internal/chunks/:hash` | Fast existence check (`200` / `404`) |
| `DELETE` | `/internal/chunks/:hash` | Idempotent chunk removal (`204`) |
| `GET` | `/health` | Returns `{ status: "ok", nodeId }` |
| `GET` | `/internal/stats` | Returns `{ chunkCount, usedBytes, freeBytes }` |

---

## 3. Embedder HTTP API (`apps/embedder` — Port `8000`, Internal Only)

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Returns `{ "status": "ok" }` |
| `POST` | `/embed/dense` | Body `{ "texts": ["..."] }` -> `{ "vectors": [[384 floats], ...] }` |
| `POST` | `/embed/sparse` | Body `{ "texts": ["..."] }` -> `{ "vectors": [{ "indices": [...], "values": [...] }] }` |

---

## 4. MongoDB Data Models (`apps/coordinator/src/models.ts`)

| Collection | Key Fields | Purpose |
| :--- | :--- | :--- |
| **`files`** | `workspaceId`, `ownerId`, `filename`, `mime`, `size`, `sha256`, `status` (`uploading`/`committed`/`deleted`), `indexStatus`, `idempotencyKey` (unique partial index), `uploadExpiresAt`, `chunks[{ index, sha256, size, nodeIds }]` | File catalog and chunk placement manifest |
| **`storagenodes`** | `nodeId` (unique), `advertiseUrl`, `status` (`healthy`/`down`/`draining`), `usedBytes`, `freeBytes`, `chunkCount`, `lastHeartbeatAt` | Live cluster node registry |
| **`settings`** | `key: "cluster"`, `replicationFactor`, `chunkSizeBytes`, `desiredNodeCount`, `updatedAt` | Cluster-wide dynamic settings |
| **`textchunks`** | `fileId`, `workspaceId`, `chunkIndex`, `text` | Extracted text slices stored alongside Qdrant vectors |
| **`users`** | `googleSub` (unique), `email` (unique), `name`, `picture`, `role` (`user`/`admin`), `workspaceId` | User accounts & workspace mapping |
| **`subscriptions`** | `userId` (unique), `workspaceId`, `billingMode` (`plan`/`payg`), `planId`, `status` (`active`/`past_due`) | User billing plan & quota state |
| **`usageledgers`** | `{ workspaceId, month }` (unique), `logicalBytes`, `replicatedBytes`, `downloadBytes`, `aiQueries` | Monthly usage counters |
| **`paymentevents`** | `userId`, `workspaceId`, `email`, `billingMode`, `planId`, `amountUsd`, `status`, `createdAt` | Checkout/billing audit trail |
| **`chatsessions`** | `userId`, `workspaceId`, `title`, `fileIds[]`, `messages[{ role, content, citations[] }]`, `updatedAt` | Multi-turn RAG chat history |

---

## 5. BullMQ Redis Queues (`packages/shared/src/index.ts`)

| Queue Constant | Redis Key | Producer | Consumer | Job Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `QUEUE_INDEX` | `index` | `coordinator` (on file commit) | `worker` | Extract text, embed dense+sparse, upsert Qdrant |
| `QUEUE_REPAIR` | `repair` | `coordinator` (on node down, drain, join/recovery, or degraded write) | `worker` | Copy under-replicated chunks to healthy nodes with SHA-256 verification |
| `QUEUE_GC` | `gc` | `coordinator` (on file delete or expired upload sweep) | `worker` | Delete chunks with 0 remaining file references from storage disks |

---

## 6. Configuration & Secrets Map (Where Every Env Var Lives)

| Where It Is Stored | Exact Variables |
| :--- | :--- |
| **AWS Secrets Manager (`dbnodesfs/prod`)** -> synced to K8s Secret `dbnodesfs-secrets` via ESO | `AUTH_SECRET`, `API_TOKEN`, `MONGO_URI`, `REDIS_URL`, `QDRANT_URL`, `QDRANT_API_KEY`, `LLM_API_KEY`, `GOOGLE_CLIENT_ID`, `ADMIN_EMAIL` |
| **Kubernetes `ConfigMap` (`dbnodesfs-config`)** ([configmap.yaml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/k8s/base/configmap.yaml)) | `NODE_ENV`, `LOG_LEVEL`, `COORDINATOR_PORT`, `COORDINATOR_URL`, `EMBEDDER_URL`, `EMBEDDING_MODEL`, `SPARSE_MODEL`, `QDRANT_COLLECTION`, `LLM_BASE_URL`, `LLM_MODEL`, `CHUNK_SIZE_BYTES`, `REPLICATION_FACTOR`, `NODE_HEARTBEAT_INTERVAL_MS`, `NODE_HEARTBEAT_TIMEOUT_MS`, `OTEL_EXPORTER_OTLP_ENDPOINT` |
| **Per-Pod StatefulSet Env** ([storage-node.yaml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/k8s/base/storage-node.yaml)) | `APP="storage-node"`, `STORAGE_NODE_PORT="5001"`, `STORAGE_NODE_DATA_DIR="/data"`, `STORAGE_NODE_ID` (from `metadata.name`), `STORAGE_NODE_ADVERTISE_URL` (`http://$(STORAGE_NODE_ID).storage-node.dbnodesfs.svc.cluster.local:5001`) |
| **Docker Build Arg** ([Dockerfile.web](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/docker/Dockerfile.web)) | `VITE_GOOGLE_CLIENT_ID` (fetched by Jenkins from AWS Secrets Manager via `ops-1` IAM Role at build time) |
