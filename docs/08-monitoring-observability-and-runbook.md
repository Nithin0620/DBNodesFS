# 08 — Monitoring, Observability & Day-2 Operations Runbook

This chapter explains how **Metrics, Logs, Traces, and Alerts (MELT)** are collected and visualized on **`ops-1`**, how to open and use **Grafana**, and provides your complete **Day-2 Operations & 15-Minute Rebuild Runbook**.

---

## 1. Observability Architecture (OTel + Grafana LGTM on `ops-1`)

All monitoring configs are version-controlled cleanly under `deploy/config/` and deployed to `ops-1` (`/opt/monitoring/`) by [monitoring.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/monitoring.yml) and to Kubernetes (namespace `monitoring`) by [k8s-monitoring.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/k8s-monitoring.yml):

```mermaid
flowchart LR
    subgraph K8S["Kubernetes Cluster (k8s-master-1 + all storage EC2s)"]
        NodeExp["prometheus-node-exporter (:9100)\n(CPU, RAM, EBS Disk on every EC2)"]
        PodLogs["/var/log/pods/dbnodesfs_*\n(Pino JSON & FastAPI logs)"]
        Agent["otel-agent (DaemonSet)\n1 pod on EVERY K8s EC2"]
        KSM["kube-state-metrics (:8080)\n(Pod, StatefulSet, PVC status)"]
        Apps["coordinator / worker / storage-node\n(telemetry.ts) + embedder (app.py)"]
        GW["otel-gateway (Deployment)\notel-collector.monitoring:4317/4318"]

        NodeExp & PodLogs --> Agent
        KSM & Apps --> GW
    end

    subgraph OPS["EC2: ops-1 (Private VPC IP - Outside K8s)"]
        Prom["Prometheus (:9090)\n3d retention + 4 Alert Rules"]
        AM["Alertmanager (:9093)"]
        Loki["Grafana Loki (:3100)\n72h retention, native /otlp"]
        Tempo["Grafana Tempo (:3200 / :4318)\n72h retention"]
        Grafana["Grafana UI (:3000)\nPre-provisioned Datasources + Dashboard"]

        Prom --> AM
        Prom & Loki & Tempo --> Grafana
    end

    Agent -->|remote_write| Prom
    Agent -->|OTLP logs| Loki
    GW -->|remote_write| Prom
    GW -->|OTLP traces| Tempo
```

### Why This Setup Scales Automatically
- **`otel-agent` is a Kubernetes `DaemonSet`:** Whenever AWS ASG boots a brand-new storage EC2, Kubernetes automatically places an `otel-agent` pod on it—so its host CPU/RAM/disk (`node_exporter`) and `storage-node` Pino logs appear in Grafana automatically with **zero manual config edits**!
- **`otel-gateway` is a single `Deployment`:** Scrapes cluster-wide `kube-state-metrics` **once** (avoiding duplicate metrics) and receives OTLP traces from all app pods at `http://otel-collector.monitoring.svc.cluster.local:4318`.
- **Memory safety on `ops-1`:** Every container in [deploy/config/docker-compose.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/config/docker-compose.yml) has a strict `mem_limit` (`prometheus: 512m`, `loki: 384m`, `tempo: 384m`, `grafana: 384m`, `alertmanager: 128m`) and 3-day retention so `ops-1`'s 4 GB RAM + 40 GB disk never overflow alongside Jenkins.

---

## 2. Application OpenTelemetry Instrumentation

- **Node services (`coordinator`, `worker`, `storage-node`):**
  - [packages/shared/src/telemetry.ts](https://github.com/Nithin0620/DBNodesFS/blob/main/packages/shared/src/telemetry.ts) initializes `NodeSDK` + `getNodeAutoInstrumentations()` + `OTLPTraceExporter` when `OTEL_EXPORTER_OTLP_ENDPOINT` is set (safe no-op locally!).
  - Loaded before ESM imports via `node --import ./packages/shared/dist/telemetry.js` in [Dockerfile.node](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/docker/Dockerfile.node), automatically tracing Express routes, outbound `fetch` calls to storage nodes / Qdrant / LLM, Mongoose queries, and Redis commands.
- **Python service (`embedder`):**
  - [apps/embedder/app.py](https://github.com/Nithin0620/DBNodesFS/blob/main/apps/embedder/app.py) activates `FastAPIInstrumentor` + `OTLPSpanExporter` when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.

---

## 3. How to Open & Use Grafana (`http://<ops-1-ip>:3000`)

1. Open **`http://<ops-1-ip>:3000`** in your browser.
2. Sign in (`admin` / `dbnodesfs-admin` initially — change this under **Profile -> Change Password**!).
3. **View Your Pre-Built Dashboard:**
   - Left menu -> **Dashboards** -> folder **`DBNodesFS`** -> **`DBNodesFS Cluster & Storage Overview`**.
   - Shows live **EC2 CPU %**, **EC2 Memory %**, **Root Disk %**, **Ready DBNodesFS Pods**, and **Live Pino Logs**.
4. **Search Container Logs (Loki):**
   - Left menu -> **Explore** -> pick datasource **`Loki`**.
   - Example queries:
     - All DBNodesFS logs: `{service_namespace="dbnodesfs"}`
     - Only coordinator errors: `{service_namespace="dbnodesfs", service_name="coordinator"} |= "error"`
     - Storage node heartbeats/writes: `{service_namespace="dbnodesfs", service_name="storage-node"}`
5. **Inspect End-to-End Request Traces (Tempo):**
   - Left menu -> **Explore** -> pick datasource **`Tempo`** -> click **Search** -> pick Service Name **`coordinator`** -> click **Run query**.
   - Click any `POST /files`, `PUT /uploads/...`, or `POST /chat/sessions/.../messages` trace to see a millisecond waterfall across `coordinator -> storage-node -> mongo -> redis -> worker -> embedder`—and click **Logs for this span** to jump straight to the matching Loki logs!
6. **Check Alert Rules (`deploy/config/alerts.yml`):**
   - Left menu -> **Alerting -> Alert rules** (or `Prometheus` -> `/alerts`):
     - `HighDiskUsage`: Root disk > 80% for 2m (`warning`)
     - `PodCrashLooping`: Any `dbnodesfs` pod restarting (`critical`)
     - `StorageNodeNotReady`: Any `storage-node-*` pod not ready for 1m (`critical`)
     - `K8sNodeNotReady`: Any EC2 node `NotReady` for 1m (`critical`)
   - To send alerts to Slack or Discord, add your webhook receiver to [deploy/config/alertmanager.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/config/alertmanager.yml) and re-run `ansible-playbook playbooks/monitoring.yml`.

---

## 4. Day-2 Operations & Debugging Runbook

### Watching the Live Cluster (on `k8s-master-1`)
```bash
# Watch all DBNodesFS pods + which EC2 each runs on (live)
kubectl get pods -n dbnodesfs -o wide -w

# Check all K8s nodes, labels, and AWS providerIDs
kubectl get nodes -L role -o custom-columns=NAME:.metadata.name,STATUS:.status.conditions[-1].type,ROLE:.metadata.labels.role,PROVIDER:.spec.providerID

# Check EBS PVCs, Secrets Manager sync, and Let's Encrypt TLS cert
kubectl get pvc,externalsecret,certificate,networkpolicy -n dbnodesfs

# Live tail logs from any service
kubectl logs -f deploy/coordinator -n dbnodesfs
kubectl logs -f deploy/worker -n dbnodesfs
kubectl logs -f storage-node-0 -n dbnodesfs

# Check Cluster Autoscaler decisions (scale-up / 3m scale-down countdown)
kubectl logs -n kube-system -l app.kubernetes.io/name=aws-cluster-autoscaler --tail=30

# Force immediate ArgoCD sync from GitHub (instead of waiting 3 min)
kubectl annotate application dbnodesfs -n argocd argocd.argoproj.io/refresh=hard --overwrite
```

### Quick Troubleshooting Table

| Symptom | First Command to Run | Common Cause & Fix |
| :--- | :--- | :--- |
| Pod stuck `Pending` | `kubectl describe pod <pod> -n dbnodesfs` | Usually CPU `requests` sum on `k8s-master-1` or waiting ~2 min for AWS ASG to boot a storage EC2 |
| Pod stuck `ImagePullBackOff` | `kubectl describe pod <pod> -n dbnodesfs` | Tag not yet pushed to ECR (run Jenkins Build Now) or `ecr-registry` secret missing (`kubectl create job --from=cronjob/ecr-token-refresh ecr-init -n dbnodesfs`) |
| `ExternalSecret` not synced | `kubectl describe externalsecret dbnodesfs-secrets -n dbnodesfs` | Verify `dbnodesfs/prod` exists in AWS Secrets Manager (`ap-southeast-2`) and IMDSv2 hop limit = 2 |
| HTTPS showing self-signed cert | `kubectl describe challenge -n dbnodesfs` | Check Cloudflare DNS `A` records point to `k8s-master-1` IP with **DNS Only (grey cloud)**; test in Incognito to bypass cached browser warning |
| `terraform apply` says `Error acquiring state lock` | Check no other terminal is running `terraform` | Run `terraform force-unlock <LOCK_ID>` |
| Old `localhost:5001..5006` nodes show `down` in Admin UI | Delete local test docs in MongoDB Atlas `storagenodes` collection | Shared Atlas DB kept records from local laptop dev |

---

## 5. Cost Control: Teardown & 15-Minute Full Rebuild From Scratch

### Tear Down Everything to $0/hr AWS Compute
```bash
cd ~/Projects/DBNodesFS/deploy/infra/terraform
terraform destroy
```
*(Wipes all 4 EC2s, EBS disks, VPC, ECR repos, Secrets Manager, and Velero S3 bucket. Your S3 Terraform state bucket, MongoDB Atlas, Managed Redis, and Qdrant Cloud remain untouched.)*

### Rebuild the Entire Platform From Scratch (~15 Minutes)
```bash
# 1. Provision all AWS infrastructure (~2 min)
cd ~/Projects/DBNodesFS/deploy/infra/terraform
terraform apply

# 2. Configure all 4 EC2s, kubeadm, Calico, all 7 Helm add-ons,
#    Jenkins, Grafana LGTM, OTel Collector, and Velero (~10 min)
cd ~/Projects/DBNodesFS/deploy/infra/ansible
ansible-playbook site.yml
```
Then finish the 3 quick links for your new EC2 IPs:
1. **DNS:** Update `dbnodefs` and `dbnodefs-api` `A` records to your new `k8s-master-1` public IP (and update MongoDB Atlas IP allowlist if not `0.0.0.0/0`).
2. **ArgoCD + ECR pull secret (on new `k8s-master-1`):**
   ```bash
   kubectl apply -f https://raw.githubusercontent.com/Nithin0620/DBNodesFS/main/deploy/k8s/argocd-app.yaml
   kubectl create job --from=cronjob/ecr-token-refresh ecr-init -n dbnodesfs
   ```
3. **Jenkins (`http://<new-ops-1-ip>:8080`):** Add `github-token`, create the `dbnodesfs` Pipeline job (`Jenkinsfile`), and click **Build Now** -> builds & pushes all 5 images to the fresh ECR repos -> ArgoCD syncs -> **everything is live over HTTPS again!**
