# 07 — CI/CD Pipeline (Jenkins), GitOps (ArgoCD) & Backups (Velero)

This chapter explains how automated builds, container security scanning, GitOps deployments, rollbacks, and Velero S3 backups work—and exactly how to open and use **Jenkins**, **ArgoCD**, and **Velero**.

---

## 1. Dockerfiles & Build Context (`deploy/docker/` + `.dockerignore`)

All 3 Dockerfiles live in `deploy/docker/` and build cleanly from the repository root `.` (protected by [.dockerignore](https://github.com/Nithin0620/DBNodesFS/blob/main/.dockerignore) which strips `node_modules/`, `.venv/`, `.git/`, `deploy/infra/`, and `.env*` so builds stay fast and clean):

| Dockerfile | Images Built | Key Features |
| :--- | :--- | :--- |
| [Dockerfile.node](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/docker/Dockerfile.node) | `coordinator`, `worker`, `storage-node` (`--build-arg APP=...`) | Multi-stage `node:22-alpine`, `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`, `--frozen-lockfile`, preloads OpenTelemetry via `node --import ./packages/shared/dist/telemetry.js apps/$APP/dist/index.js` |
| [Dockerfile.web](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/docker/Dockerfile.web) | `web` | Builds `@dbnodesfs/shared` + `@dbnodesfs/web` with `ARG VITE_GOOGLE_CLIENT_ID`, copies static bundle + [apps/web/nginx.conf](https://github.com/Nithin0620/DBNodesFS/blob/main/apps/web/nginx.conf) into `nginx:alpine` |
| [Dockerfile.embedder](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/docker/Dockerfile.embedder) | `embedder` | `python:3.12-slim`, installs `apps/embedder/requirements.txt` (FastEmbed + FastAPI + OTel), runs `uvicorn` on `:8000` |

---

## 2. Jenkins CI Pipeline ([Jenkinsfile](https://github.com/Nithin0620/DBNodesFS/blob/main/Jenkinsfile))

Jenkins runs inside Docker on **`ops-1`** (`http://<ops-1-ip>:8080`, capped at `2g` RAM, single concurrent build via `disableConcurrentBuilds()`).

### All 7 Pipeline Stages
1. **`Prepare`:** Computes `IMAGE_TAG = sha-<short-git-commit>` and checks the latest commit message. If it contains `[skip ci]` (such as Jenkins's own GitOps tag commit or K8s-only YAML edits), **skips all remaining stages** to prevent infinite CI loops.
2. **`Secret Scan`:** Runs `gitleaks detect --source . --no-git --redact` — immediately fails the build if a secret or token was accidentally committed.
3. **`Build & Typecheck`:** Runs `pnpm install --frozen-lockfile && pnpm build && pnpm --filter @dbnodesfs/web typecheck` so broken TypeScript never builds a Docker image.
4. **`Docker Build`:** Sequentially builds all 5 images tagged `830214927666.dkr.ecr.ap-southeast-2.amazonaws.com/dbnodesfs/<app>:sha-<commit>`. Before building `web`, fetches `GOOGLE_CLIENT_ID` directly from **AWS Secrets Manager (`dbnodesfs/prod`)** using `ops-1`'s IAM Role.
5. **`Trivy Security Scan`:** Runs `trivy image --severity CRITICAL --ignore-unfixed` on all 5 freshly built images, scanning both OS packages and app dependencies against Aqua's CVE database.
6. **`Push to AWS ECR`:** Authenticates to ECR via `aws ecr get-login-password` using `ops-1`'s **`dbnodesfs-ops-role` IAM Role** (**zero AWS keys stored in Jenkins!**) and pushes all 5 immutable tagged images.
7. **`GitOps Tag Bump`:** Uses the single stored Jenkins credential (`github-token`) to update `newTag: sha-<commit>` in [deploy/k8s/overlays/prod/kustomization.yaml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/k8s/overlays/prod/kustomization.yaml), commits `chore(gitops): deploy sha-<commit> [skip ci]`, and pushes to `main`.
- **`post { always }`:** Runs `docker image prune -f` so old build layers never fill `ops-1`'s 40 GB disk.

### How to Open & Use Jenkins
1. Open **`http://<ops-1-ip>:8080`** and sign in with your Jenkins admin account.
2. Click the **`dbnodesfs`** Pipeline job -> click **Build Now** (or enable **Poll SCM** with `H/2 * * * *` in Configure to trigger automatically every ~2 min after any `git push`).
3. Click any build number (e.g., `#5`) -> **Console Output** to watch every stage, Trivy vulnerability tables, ECR pushes, and the GitOps commit live.

---

## 3. ArgoCD GitOps CD (`deploy/k8s/argocd-app.yaml`)

ArgoCD runs inside `k8s-master-1` (namespace `argocd`) and implements **Pull-based GitOps**:
- Watches **`https://github.com/Nithin0620/DBNodesFS.git`**, branch **`main`**, path **`deploy/k8s/overlays/prod`**.
- **Never needs Jenkins credentials**, and Jenkins never needs `kubeconfig`.
- Syncs automatically whenever **any** file inside `deploy/k8s/` changes (whether pushed by Jenkins updating `newTag` or pushed by you updating `network-policies.yaml` / `configmap.yaml`).
- **`selfHeal: true`:** Automatically reverts accidental manual `kubectl edit` / `kubectl delete` drift.
- **`prune: true`:** Removes Kubernetes objects deleted from Git.
- **`ignoreDifferences` on `StatefulSet/storage-node` `/spec/replicas`:** Intentionally lets your Admin UI's **`Desired Nodes`** setting scale `storage-node` live without ArgoCD resetting it back to `2`!

### How to Open & Use ArgoCD
1. Open **`http://<k8s-master-1-ip>:30080`** in your browser.
2. Login with username **`admin`** (fetch initial password anytime on `k8s-master-1` via `kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath="{.data.password}" | base64 -d; echo` — change it under **User Info -> Update Password**!).
3. Click the **`dbnodesfs`** application card to see a live visual tree of every Deployment, StatefulSet, Service, Pod, PVC, ExternalSecret, Ingress, and NetworkPolicy.
4. Click **Refresh** (instead of waiting ~3 minutes for Git poll) to sync immediately after a push.

### How to Roll Back a Bad Release in Seconds
- **GitOps way (recommended):** Run `git revert <gitops-tag-commit> && git push` — ArgoCD automatically rolls all 5 services back to the previous immutable ECR `sha-...` tag!
- **ArgoCD UI way:** Open `dbnodesfs` -> **History and Rollback** -> pick a previous healthy revision -> **Rollback** (temporarily disable Auto-Sync until you revert in Git).

### Private AWS ECR Pull Auth on Raw `kubeadm`
Because AWS ECR tokens expire every 12 hours, [deploy/k8s/base/ecr-refresh.yaml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/k8s/base/ecr-refresh.yaml) runs a `CronJob` every 6 hours (`0 */6 * * *`) using `alpine/k8s` + the EC2 IAM Role to refresh the `ecr-registry` Docker pull secret automatically.

---

## 4. Automated Backups & Disaster Recovery (Velero -> AWS S3)

Velero runs in namespace `velero` on `k8s-master-1` and authenticates to AWS via `dbnodesfs-k8s-node-role` (**zero static AWS keys**).

### What Velero Backs Up
- **Schedule:** `dbnodesfs-nightly` runs every day at **2:00 AM UTC** (`ttl: 168h` = 7 days auto-expiry).
- **S3 Bucket:** `dbnodesfs-velero-backups-830214927666` (private, AES-256 encrypted) stores all Kubernetes manifests in namespace `dbnodesfs`.
- **AWS EBS Snapshots:** `snapshotVolumes: true` automatically takes incremental AWS EBS snapshots of every `storage-node` `/data` volume (`data-storage-node-0`, `data-storage-node-1`, ...).

### How to Trigger, Inspect & Restore Backups (on `k8s-master-1`)
```bash
# Check S3 backup storage location is Available
velero backup-location get

# List all scheduled and manual backups
velero backup get

# Trigger an on-demand backup right now
velero backup create dbnodesfs-manual --include-namespaces dbnodesfs --wait

# Inspect exact resources & EBS snapshots included in a backup
velero backup describe dbnodesfs-manual --details

# Disaster Recovery: restore the entire dbnodesfs namespace + EBS volumes
velero restore create --from-backup dbnodesfs-manual --wait
```
