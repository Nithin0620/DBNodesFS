# 03 — AI Retrieval Pipeline, Streaming Chat, Authentication & Billing

This chapter explains how DBNodesFS turns uploaded files into searchable AI knowledge with strict per-user workspace security, streaming RAG chat, and usage-based billing.

---

## 1. Asynchronous AI Indexing Pipeline (`apps/worker` + `apps/embedder`)

Uploads **never** wait on AI indexing. Once a file is committed, `coordinator` enqueues an `index-file` job in Redis (`QUEUE_INDEX`), and `worker` processes it asynchronously through 5 stages:

```mermaid
flowchart LR
    Job["BullMQ: index-file"] --> Check{"MIME in\nallowlist?"}
    Check -->|No| Skip["indexStatus = skipped"]
    Check -->|Yes| Reasm["Reassemble bytes from\nstorage-node chunks"]
    Reasm --> Extract["Extract text\n(PDF / DOCX / TXT / MD / JSON)"]
    Extract --> Slice["Slice into 512-char\nchunks (64-char overlap)"]
    Slice --> Mongo["Save TextChunk docs\nin MongoDB Atlas"]
    Slice --> Embed["Call Python Embedder\n/embed/dense + /embed/sparse"]
    Embed --> Qdrant["Upsert vectors + workspaceId\npayload into Qdrant Cloud"]
    Qdrant --> Done["indexStatus = indexed"]
```

### Supported Document Types (`TEXT_MIME_ALLOWLIST`)
- `text/plain` (`.txt`)
- `text/markdown` (`.md`)
- `application/json` (`.json`)
- `application/pdf` (`.pdf` — parsed with `pdf-parse`)
- `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (`.docx` — parsed with `mammoth`)

Binary files outside this allowlist (e.g., images, zip files) are stored and replicated normally, with `indexStatus: "skipped"`.

### Python Embedder Sidecar (`apps/embedder/app.py`)
A minimal FastAPI service running on port `8000` using **FastEmbed** (ONNX runtime on CPU):
- **Dense model:** `BAAI/bge-small-en-v1.5` (produces 384-dimensional semantic vectors).
- **Sparse model:** `Qdrant/bm25` (produces `{ indices, values }` lexical BM25 vectors for exact keyword/code/ID matching).
- **Endpoints:** `GET /health`, `POST /embed/dense`, `POST /embed/sparse`.
- **Kubernetes note:** Downloads model weights on first startup, so [embedder.yaml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/k8s/base/embedder.yaml) gives it a 5-minute `startupProbe` (`failureThreshold: 30, periodSeconds: 10`) and a `2560Mi` RAM limit.

### Qdrant Vector Storage (`chunks` collection)
Every text chunk point stored in Qdrant Cloud contains:
- **Named vectors:** `dense` (384-dim cosine) + `sparse` (BM25)
- **Payload:** `{ fileId, workspaceId, chunkIndex, text }`
- Deleting a file automatically removes all matching points from Qdrant Cloud by `fileId` filter.

---

## 2. Hybrid Search, Ask & Streaming RAG Chat

### Hybrid Retrieval (Dense + Sparse Prefetch + RRF Fusion)
When a user runs `/search`, `/ask`, or sends a chat message:
1. `coordinator` sends the query text in parallel to `embedder` (`/embed/dense` and `/embed/sparse`).
2. `coordinator` sends a single **Qdrant Query API** call with:
   - `prefetch[0]`: nearest `dense` vectors (semantic meaning)
   - `prefetch[1]`: nearest `sparse` vectors (exact words, filenames, error codes)
   - `query: { fusion: "rrf" }` (Reciprocal Rank Fusion merges both ranked lists cleanly without manual weight tuning!)
   - **Mandatory ACL Pre-Filter:** `must: [{ key: "workspaceId", match: { value: workspaceId } }]` (plus optional `fileIds` filter if the user scoped the search/chat to specific files!).
3. **Why pre-filtering matters:** Unauthorized chunks from other workspaces are filtered out *inside Qdrant before ranking*, so private data can **never** leak into an LLM prompt.

### One-Shot Ask (`POST /ask`) vs Multi-Turn Streaming Chat (`/chat/sessions`)
- **`POST /ask`:** Retrieves top-K chunks, calls the configured OpenAI-compatible LLM (`LLM_BASE_URL`, `LLM_MODEL = gemini-2.5-flash`, `LLM_API_KEY`) with strict grounding instructions (*"Answer using only the provided snippets and cite `[1]`, `[2]`"*), and returns `{ answer, citations }`. If `LLM_API_KEY` is unset, gracefully falls back to a snippet-based cited answer.
- **Persistent Chat Sessions (`/chat/sessions` + `Chat.tsx`):**
  - Stored per-user and per-workspace in MongoDB (`ChatSession` collection).
  - Supports **file-scoped chat** (`fileIds` array — chat with all files or pin specific documents).
  - **Smart follow-up retrieval:** If a follow-up question is short (`< 80` chars, e.g., *"explain step 2 more"*), `coordinator` combines the previous user message with the new message when querying Qdrant so retrieval keeps conversational context!
  - **Server-Sent Events (SSE) Streaming (`?stream=1` or `Accept: text/event-stream`):**
    - Sets `x-accel-buffering: no` so NGINX Ingress and `web` Nginx flush tokens immediately with zero buffering.
    - Streams `citations` -> token `delta` events -> `done` event, then persists the assistant turn + citations into MongoDB.

---

## 3. Authentication, Roles & Workspace Isolation (`apps/coordinator/src/auth.ts`)

```mermaid
flowchart LR
    G["Google Sign-In Button\n(VITE_GOOGLE_CLIENT_ID)"] -->|ID Token| Auth["POST /auth/google"]
    Auth --> Verify["Verify via Google tokeninfo\n+ check aud === GOOGLE_CLIENT_ID\n+ email_verified === true"]
    Verify --> Upsert["Upsert User in MongoDB\nAssign role: admin if in ADMIN_EMAIL\nWorkspace: ws-<userId>"]
    Upsert --> JWT["Sign 7-day HS256 JWT\nwith AUTH_SECRET (node:crypto)"]
    JWT --> Client["Stored in Browser\nSent as Authorization: Bearer <jwt>"]
```

### Security Highlights
- **Zero password database:** Login uses Google Identity Services (`window.google.accounts.id`).
- **Cryptographic JWT verification:** Built with Node's standard `node:crypto` (`createHmac("sha256")` + `timingSafeEqual` to prevent timing attacks). `AUTH_SECRET` is mandatory in `NODE_ENV=production` (server refuses to boot without it).
- **Roles:**
  - `user`: Isolated to their own `workspaceId` (`ws-<userId>`). Cannot access other users' files, chats, or `/admin/*` endpoints.
  - `admin`: Any email listed in comma-separated `ADMIN_EMAIL`. Unlocks the **Infrastructure** tab (`/admin/*`, `/nodes`, cluster settings, node draining, billing overview).
- **Internal Service Protection:** Storage node `/internal/*` routes accept an optional `x-internal-token` header (`INTERNAL_TOKEN`) and are additionally protected in Kubernetes by **Zero-Trust Calico `NetworkPolicy`** (`allow-storage-node`).

---

## 4. Plans, PAYG Billing & Usage Ledger

DBNodesFS includes a complete subscription & usage-metering system (`Subscription`, `UsageLedger`, `PaymentEvent` collections in MongoDB):

### Subscription Plans (`packages/shared/src/index.ts`)

| Plan ID | Display Name | Monthly Price | Max Replication Factor | Storage Quota | Monthly AI Queries |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **`free`** | Starter | $0 | 1× | 100 MB | 50 |
| **`pro`** | Pro | $12 | 3× | 5 GB | 1,000 |
| **`scale`** | Cluster Scale | $39 | 5× | 50 GB | 100,000 |

### Pay-As-You-Go (PAYG) Rates
Users can also switch to `billingMode: "payg"`, which removes fixed plan caps and meters actual monthly usage:
- **Replicated Storage:** `$0.05` / GB-month
- **Download Egress:** `$0.02` / GB
- **AI Queries (Search / Ask / Chat):** `$0.002` / query

### Enforcement & Metering
- Every workspace gets a monthly `UsageLedger` record (`{ workspaceId, month: "YYYY-MM" }`) tracking `logicalBytes`, `replicatedBytes`, `downloadBytes`, and `aiQueries`.
- Uploads check `sub.status !== "past_due"` and enforce plan `storageQuotaBytes` and `maxReplicationFactor` (admins bypass plan caps for cluster testing).
- Search, Ask, and Chat check and atomically increment `aiQueries`.
- Admins can view platform-wide billing metrics (`GET /admin/billing/overview`), list users (`GET /admin/users`), and override any user's plan/status (`PATCH /admin/users/:userId/subscription`).
