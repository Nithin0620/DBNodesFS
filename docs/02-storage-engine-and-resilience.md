# 02 — Distributed Storage Engine, Multi-Node Replication & Chaos Testing

This chapter explains **step-by-step how files are split, saved, and replicated across multiple storage nodes**, **what happens to your data when any storage node or coordinator fails**, and how to run the **9 automated chaos & resilience tests** that prove it.

---

## 1. How a File Is Saved & Replicated (Concrete Example)

Suppose you upload a **10 MB file** (`report.pdf`) with `chunkSizeBytes = 4 MB` and `replicationFactor = 3` onto a **4-node cluster** (`storage-node-0..3`):

```mermaid
flowchart TB
    File["report.pdf (10 MB)"] --> Split["Coordinator splits by chunkSizeBytes (4 MB)"]
    Split --> C0["Chunk 0 (4 MB)\nsha256: a1b2..."]
    Split --> C1["Chunk 1 (4 MB)\nsha256: 9f03..."]
    Split --> C2["Chunk 2 (2 MB)\nsha256: 4c77..."]

    C0 -->|chooseNodes offset 0| N0["storage-node-0 (EBS /data)\nchunks/a1/a1b2...\nchunks/4c/4c77..."]
    C0 --> N1["storage-node-1 (EBS /data)\nchunks/a1/a1b2...\nchunks/9f/9f03..."]
    C0 --> N2["storage-node-2 (EBS /data)\nchunks/a1/a1b2...\nchunks/9f/9f03...\nchunks/4c/4c77..."]

    C1 -->|chooseNodes offset 1| N1 & N2 & N3["storage-node-3 (EBS /data)\nchunks/9f/9f03...\nchunks/4c/4c77..."]
    C2 -->|chooseNodes offset 2| N2 & N3 & N0

    Split -.->|Manifest ONLY - 0 file bytes!| Mongo[("MongoDB Atlas (files)\nchunk 0 -> [node-0, node-1, node-2]\nchunk 1 -> [node-1, node-2, node-3]\nchunk 2 -> [node-2, node-3, node-0]")]
```

### Key Things to Understand About Multi-Node Replication
1. **Chunks are COPIED in full (replicated, NOT split into parity pieces):**
   - `replicationFactor = 3` means **every single chunk** is written in full to **3 different healthy storage nodes**.
   - Total physical disk used across the cluster is ~`replicationFactor × file size` (10 MB file × 3 = ~30 MB total across disks).
2. **Where each piece of data actually lives:**
   - **MongoDB Atlas (`files` collection):** Stores ONLY the lightweight JSON manifest (~500 bytes): filename, overall SHA-256, and the list of `chunks[{ index, sha256, size, nodeIds }]`. **Zero file bytes ever enter MongoDB.**
   - **Storage Node EBS Disks (`/data/chunks/<first-2-hex>/<sha256>`):** Hold the raw binary chunk bytes on separate AWS EBS `gp3` volumes attached to separate EC2 servers.
3. **Deduplication comes for free:**
   - Because chunks are named after their SHA-256 hash, if two files contain an identical 4 MB chunk, `storage-node` sees the file already exists on disk and skips rewriting it—and `QUEUE_GC` only deletes a chunk when **0** non-deleted files in MongoDB still reference that hash!

---

## 2. What Happens to Your Data When a Storage Node Fails?

| Failure Scenario | Does Your Data Survive? | What Happens Automatically Step-by-Step |
| :--- | :---: | :--- |
| **Case A: Storage pod crashes or EC2 dies, ASG replaces EC2 (EBS intact)** | **100% Yes — zero chunks lost** | 1. Downloads immediately succeed from surviving replica(s).<br>2. AWS ASG boots a new EC2 in the same AZ (`ap-southeast-2a`) and `storage_user_data` auto-joins K8s.<br>3. **AWS EBS CSI** detaches the 20 Gi `gp3` disk from the dead EC2 and **re-attaches the exact same `/data` disk** to the new EC2!<br>4. Node sends heartbeat -> `coordinator` flips it back `down -> healthy`. |
| **Case B: Storage node AND its disk are permanently destroyed (`RF >= 2`)** | **100% Yes — auto-healed!** | 1. Downloads keep succeeding from surviving healthy/draining replica(s) with SHA-256 verification.<br>2. After 30s of missed heartbeats, `coordinator` marks the node `down` and enqueues a BullMQ `repair` job.<br>3. `worker` finds every chunk with `< replicationFactor` healthy replicas, reads verified clean bytes from a surviving node, and writes new copies to healthy/newly-joined nodes until every chunk is back at full `RF`! |
| **Case C: Silent disk corruption (bit rot) on 1 storage node** | **100% Yes — bad copy skipped** | 1. On `GET /internal/chunks/:sha256`, `storage-node` re-hashes the bytes off disk and returns **`500 CORRUPT_CHUNK`** instead of serving corrupted data.<br>2. Both `coordinator` (on download) and `worker` (on repair) automatically skip the corrupt replica and read clean, SHA-256-verified bytes from another replica! |
| **Case D: ALL replicas of a chunk die simultaneously (e.g., `RF=1` disk lost, or both nodes lost in `RF=2`)** | **Requires Velero Backup** | `GET /files/:id/download` returns **`503 NO_REPLICA`** (never returns corrupt or partial data). Recover the EBS disk and manifests via `velero restore create --from-backup <nightly-backup>`. |
| **Case E: Manually draining a node (Admin UI "Drain" or `PATCH /admin/nodes/:nodeId`)** | **100% Yes — zero downtime** | 1. Does **not** stop the pod or EC2.<br>2. **New uploads:** Skipped immediately (`chooseNodes()` only picks `healthy` nodes).<br>3. **Existing reads:** Still served normally (`GET /files/:id/download` reads from both `healthy` and `draining` nodes).<br>4. **Auto-evacuation:** Coordinator immediately queues a BullMQ `repair-node` job so `worker` copies chunks that now have `< RF` *healthy* replicas onto other healthy nodes.<br>5. Once repair completes, you can safely run `kubectl drain` / reboot the EC2—or click **Activate** to return it to `healthy` anytime. |

### How Many Node Failures Can Your Cluster Survive?
- **`Replication Factor = 1`:** Survives **0** permanent node failures (faster/cheaper, no redundancy).
- **`Replication Factor = 2`:** Survives **1** storage node dying at any time (even mid-upload!).
- **`Replication Factor = 3`:** Survives **2** storage nodes dying for reads, and **1** dying mid-upload (write quorum `ceil(3/2) = 2`).

---

## 3. Content-Addressed Storage Node (`apps/storage-node`)

Each `storage-node` runs an Express HTTP server on port `5001` with local/EBS disk mounted at `STORAGE_NODE_DATA_DIR` (`/data` in Kubernetes).

### On-Disk Layout
Chunks are addressed purely by their **SHA-256 hex digest** and sharded by their first 2 hex characters:
```text
/data/chunks/
├── 0a/
│   └── 0a9f3e7c...64-hex-chars
├── 4f/
│   └── 4f21b8d1...64-hex-chars
```

### Write Safety (Atomic + Idempotent + Hash-Verified)
When `PUT /internal/chunks/:hash` arrives ([apps/storage-node/src/index.ts](https://github.com/Nithin0620/DBNodesFS/blob/main/apps/storage-node/src/index.ts)):
1. **Hash validation:** Recomputes `sha256(body)`. If it does not equal `:hash`, rejects with `422 BAD_HASH`.
2. **Idempotency:** If the file already exists at the destination path, returns `200` immediately without rewriting.
3. **Atomic write:** Writes bytes to `<dest>.<pid>.tmp`, then atomically `rename()`s to `<dest>`. If the node is `SIGKILL`ed mid-write, the final path never contains partial/corrupt bytes.

### Read Safety (Verify-on-Read)
When `GET /internal/chunks/:hash` is requested:
- Reads the file from disk and recomputes `sha256(body)` **before** responding.
- If silent disk corruption occurred (bit rot or tampered file), returns **`500 CORRUPT_CHUNK`** so `coordinator` or `worker` immediately skips this node and reads from another clean replica!

### Heartbeats & Disk Metrics
Every `NODE_HEARTBEAT_INTERVAL_MS` (`5000` ms), each `storage-node` calls `POST /internal/heartbeat` on `coordinator` reporting:
- `nodeId` (in K8s: pod name `storage-node-0`, `storage-node-1`, ...)
- `advertiseUrl` (in K8s: `http://storage-node-0.storage-node.dbnodesfs.svc.cluster.local:5001`)
- `usedBytes`, `freeBytes` (via `statfs`), and `chunkCount`.

If `coordinator` misses heartbeats for `NODE_HEARTBEAT_TIMEOUT_MS` (default `30s`), it automatically marks the node **`down`** and enqueues a BullMQ `repair` job.

---

## 4. Placement Algorithm (`apps/coordinator/src/placement.ts`)

```ts
export function chooseNodes<T>(nodes: T[], count: number, offset: number): T[] {
  if (nodes.length < count) return [];
  return Array.from({ length: count }, (_, index) => nodes[(offset + index) % nodes.length]!);
}
```
- Only nodes with status **`healthy`** participate (never `draining` or `down`).
- For a cluster of 4 healthy nodes (`node-1..4`) and `replicationFactor = 3`:
  - Chunk `0` -> `[node-1, node-2, node-3]`
  - Chunk `1` -> `[node-2, node-3, node-4]`
  - Chunk `2` -> `[node-3, node-4, node-1]`
- Every chunk is **fully copied** to `replicationFactor` nodes (replicated, not erasure-coded). Storage usage is ~`replicationFactor × file size`.

---

## 5. Surviving Any Node Dying Mid-Upload

DBNodesFS handles **four distinct mid-upload failure modes** cleanly:

```mermaid
flowchart TD
    Start["Chunk PUT starts\n(5s AbortSignal.timeout)"] --> Write["Parallel PUT to target nodes"]
    Write --> Check{"All RF targets\nsucceeded?"}
    Check -->|Yes| OK["Save chunk manifest\n(full RF replicas)"]
    Check -->|No| Mark["Add failed node to deadNodeIds\nMark down in Mongo + enqueue repair"]
    Mark --> Spare{"Spare healthy\nnode available?"}
    Spare -->|Yes| Retry["Retry PUT on spare node(s)"]
    Retry --> Quorum
    Spare -->|No| Quorum{"succeeded >= quorum?\n(ceil(RF/2), min 1)"}
    Quorum -->|Yes| Degraded["Save ONLY succeeded nodeIds\nCommit file + enqueue under-replicated repair"]
    Quorum -->|No| Fail["Return 503 QUORUM_FAILED\nRollback / let orphan sweeper clean partial chunks"]
```

### Failure Mode 1 — Storage Node Dies (`SIGKILL`) When a Spare Node Exists
- Example: 4 healthy nodes, `RF = 3`. `node-1` is `SIGKILL`ed after chunk 3 of 64.
- `coordinator` catches the connection error on `node-1`, adds `node-1` to an in-flight `deadNodeIds` set, marks `node-1` `down` in MongoDB, and **immediately writes the chunk to the spare 4th node (`node-4`)**.
- All remaining chunks (`4..63`) skip `node-1` automatically.
- **Outcome:** Upload returns `201 Created`, all 64 chunks have **3 live verified replicas**, and download matches SHA-256 byte-for-byte.

### Failure Mode 2 — Storage Node Dies (`SIGKILL`) With NO Spare Node (Degraded Quorum + Auto-Heal)
- Example: 3 healthy nodes, `RF = 3`. `node-3` is `SIGKILL`ed mid-upload.
- No 4th node exists, so only 2 of 3 targets succeed.
- Because `2 >= ceil(3 / 2)` (write quorum met!), `coordinator` records **only `[node-1, node-2]`** in the chunk manifest (never recording the dead node) and finishes the upload (`201 Created`).
- The moment `node-3` restarts (or a brand-new `node-4` joins) and heartbeats `healthy`, `coordinator` detects the state transition (`new` or `down -> healthy`) and enqueues an **`under-replicated` repair job** (note: routine healthy heartbeats do *not* spam repair jobs!).
- `worker` copies the missing chunks from a SHA-256-verified replica onto `node-3`/`node-4` and `$addToSet`s the node ID -> all 64 chunks automatically heal back to `RF = 3`.

### Failure Mode 3 — Storage Node Freezes / Hangs (`SIGSTOP` / Blackhole)
- Every storage `fetch` uses an explicit timeout (`AbortSignal.timeout`, default `5000` ms).
- If a storage node freezes without closing TCP sockets (`SIGSTOP`), the request aborts after ~5 seconds, marks the node down, fails over to a spare node (or commits degraded quorum), and finishes the upload cleanly instead of hanging forever.

### Failure Mode 4 — Coordinator Dies (`SIGKILL`) Mid-Upload (Two-Phase Resumable Uploads)
Instead of buffering an entire upload inside one coordinator's RAM, clients use the **3-step resumable upload protocol**:
1. **`POST /uploads/init`** with an **`idempotencyKey`**:
   - Creates a `File` document in MongoDB with `status: "uploading"` and `uploadExpiresAt` (with a unique partial index on `{ workspaceId, idempotencyKey }`).
   - If called again with the same `idempotencyKey` (for example, on **Coordinator B** after **Coordinator A** was `SIGKILL`ed!), returns `200` with the existing `uploadId` and `uploadedChunks: [0, 1, ..., 19]`.
2. **`PUT /uploads/:uploadId/chunks/:index`**:
   - Writes & replicates that single chunk (with full storage-node failover!) and persists `{ index, sha256, size, nodeIds }` in MongoDB immediately.
3. **`POST /uploads/:uploadId/complete`**:
   - Verifies all `0..totalChunks-1` chunks exist, checks overall SHA-256 if provided, atomically flips `status: "uploading" -> "committed"`, updates `UsageLedger`, and enqueues the BullMQ `index` job.
- **Outcome:** Coordinator A can be `SIGKILL`ed after chunk 20 of 64; the client seamlessly resumes on Coordinator B from chunk 20 -> finishes with `201`, **zero duplicate files**, and exact SHA-256 match!

---

## 6. Download Fallback, Repair, Garbage Collection & Orphan Sweeper

### Verified Fallback Reads (`GET /files/:id/download`)
- Queries both **`healthy`** and **`draining`** nodes (so draining a node never interrupts downloads).
- For every chunk, iterates through its candidate replica URLs with a timeout and recomputes `sha256(bytes)`.
- If replica #1 is frozen (`SIGSTOP`), offline, or corrupt, automatically falls back to replica #2 without failing the download.

### Self-Healing Repair (`QUEUE_REPAIR` in `apps/worker/src/index.ts`)
- Handles both dead-node repair (`{ nodeId }`) and cluster-wide under-replicated repair (`{ mode: "under-replicated" }`).
- Scans committed files for any chunk whose healthy replica count `< replicationFactor`.
- Reads source bytes from reachable healthy/draining replicas, **verifies SHA-256** (automatically skipping corrupt sources!), copies to new healthy target nodes, and records them with `$addToSet` (guaranteeing zero duplicate `nodeIds`).

### Garbage Collection & Expired-Upload Orphan Sweeper (`QUEUE_GC`)
- **On `DELETE /files/:id`:** Marks `File` as `status: "deleted"`, decrements usage, deletes Qdrant vectors and `TextChunk` docs, and enqueues `QUEUE_GC`.
- **Safe reference-counted deletion:** For every chunk in the deleted file, `worker` checks `File.countDocuments({ "chunks.sha256": sha256, status: { $ne: "deleted" } })`. Only if **zero** active/uploading files reference that hash does `worker` send `DELETE /internal/chunks/:sha256` to storage nodes.
- **Orphan Sweeper:** A periodic sweeper marks expired `status: "uploading"` sessions past `uploadExpiresAt` as `deleted` and enqueues `QUEUE_GC`, guaranteeing that abandoned or quorum-failed uploads leave **0 orphan chunks on disk**.

---

## 7. Automated Chaos & Resilience Test Suite (`pnpm test`)

You can prove every single guarantee above locally in under a minute using real processes (MongoDB + Redis + 2 Coordinators + Worker + 4 Storage Nodes).

### How to Run
```bash
# 1. Make sure local MongoDB and Redis are up
pnpm infra:up

# 2. Run ALL 9 automated chaos + resilience tests
pnpm test

# Or run each suite individually:
pnpm test:chaos       # 5 mid-upload chaos tests (test/chaos.mjs)
pnpm test:resilience  # 4 edge-case resilience tests (test/resilience.mjs)
```

### What All 9 Tests Prove (Deterministic — No Flaky Sleeps)
Each chaos test watches actual chunk files landing on disk (`countDiskChunks >= 3`) before sending `SIGKILL`/`SIGSTOP`—proving the failure hits **strictly mid-upload**:

| Suite | # | Scenario Proven | Verified Assertions |
| :--- | :-: | :--- | :--- |
| **`test/chaos.mjs`** | 1 | **Storage node `SIGKILL` mid-upload (4 nodes, `RF=3`, spare)** | `201 Created`, 64/64 chunks have 3 live replicas, dead `node-1` excluded, download SHA-256 matches |
| **`test/chaos.mjs`** | 2 | **Storage node `SIGKILL` mid-upload (3 nodes, `RF=3`, no spare -> degraded + auto-repair)** | `201 Created` with degraded 2/3 chunks, download matches -> restart `node-3` -> auto-heals 64/64 chunks back to `RF=3` (`64` chunks on `node-3` disk) |
| **`test/chaos.mjs`** | 3 | **Storage node `SIGSTOP` (frozen/hung) mid-upload** | Timeout triggers failover in ~5s (`4.5s–15s`), `201 Created`, `RF=3`, download SHA-256 matches |
| **`test/chaos.mjs`** | 4 | **Coordinator A `SIGKILL` mid-upload -> resume on Coordinator B** | Kill `coord-0` after chunk 20/64 -> `POST /uploads/init` with same `idempotencyKey` on `coord-1` resumes at chunk 20 -> `201`, **0 duplicate files**, download SHA-256 matches |
| **`test/chaos.mjs`** | 5 | **Quorum broken (2 of 3 storage nodes killed) + orphan sweep** | Returns `503 QUORUM_FAILED`, **0 committed corrupt files**, sweeper + GC deletes all partial chunks (**`0` orphans left on `node-1` disk**) |
| **`test/resilience.mjs`** | 6 | **Download from `draining` node & frozen (`SIGSTOP`) replica fallback** | Returns `200` with verified SHA-256 even when only a `draining` replica is alive or the first healthy replica is frozen |
| **`test/resilience.mjs`** | 7 | **Brand-new node join auto-heal & zero heartbeat repair spam** | Degraded 2/3 file auto-heals onto newly joined `node-4` (12/12 chunks); routine heartbeats enqueue **0** extra repair jobs |
| **`test/resilience.mjs`** | 8 | **Corrupt source skipped during repair** | Tampering bytes on `node-1` causes repair to detect hash mismatch, skip `node-1`, and copy verified clean bytes from `node-2` onto `node-4` |
| **`test/resilience.mjs`** | 9 | **Legacy `POST /files` multi-upload index safety** | Multiple uploads without `idempotencyKey` in the same workspace succeed with zero MongoDB unique-index collisions |
