# 06 — AWS Infrastructure, Terraform, Ansible & Kubernetes Guide

This chapter documents every cloud resource, Terraform file, Ansible playbook, Kubernetes add-on, and Zero-Trust security rule that powers DBNodesFS on AWS (`ap-southeast-2`, Sydney).

---

## 1. AWS Server Topology (4 EC2s = 8 vCPUs, AWS Free Plan Compatible)

AWS Free Plan restricts accounts to **8 vCPUs total** and **Free-Tier-eligible On-Demand instances** (blocking Spot instances via an Organizations SCP). Our 4-EC2 layout uses every vCPU wisely:

| EC2 Server | Instance Type | Specs | Disk | Role & Workloads |
| :--- | :--- | :---: | :---: | :--- |
| **`ops-1`** | `c7i-flex.large` | 2 vCPU, **4 GB RAM** (+2 GB swap) | 40 GB `gp3` | **Jenkins CI** (`:8080`), **Grafana** (`:3000`), **Prometheus** (`:9090`), **Loki** (`:3100`), **Tempo** (`:3200/:4317/:4318`), **Alertmanager** (`:9093`) |
| **`k8s-master-1`** | `m7i-flex.large` | 2 vCPU, **8 GB RAM** | 40 GB `gp3` | **`kubeadm` v1.32 Control Plane** (`etcd`, `apiserver`), Calico, EBS CSI controller, NGINX Ingress (`hostNetwork` `:80/:443`), cert-manager, ESO, ArgoCD (`:30080`), KEDA, Cluster Autoscaler, Velero, `otel-gateway`, **`coordinator` (2×), `web` (2×), `worker`, `embedder`** (untainted + labeled `role=app`) |
| **`k8s-storage-1..2`** (AWS ASG `min=1, desired=2, max=2`) | `t3.small` | 2 vCPU, **2 GB RAM** each | 20 GB `gp3` root + 20 Gi `gp3` EBS PVC per pod | Labeled `role=storage`; runs `storage-node-*` pods + DaemonSets (`calico-node`, `kube-proxy`, `ebs-csi-node`, `otel-agent`) |

---

## 2. Terraform Layer (`deploy/infra/terraform/`)

Terraform manages **all AWS infrastructure declaratively**, storing encrypted remote state in S3 (`dbnodesfs-terraform-state`, `ap-southeast-2`) with native S3 locking (`use_lockfile = true`).

| File | What It Creates |
| :--- | :--- |
| [providers.tf](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/terraform/providers.tf) | Terraform `>= 1.10`, `hashicorp/aws ~> 5.0`, `hashicorp/local ~> 2.5`, S3 backend with native lockfile, default tags (`Project=dbnodesfs`, `ManagedBy=terraform`) |
| [variables.tf](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/terraform/variables.tf) | Region (`ap-southeast-2`), SSH key (`dbnodesfs-key`), `my_ip_cidr`, EC2 types (`c7i-flex.large`, `m7i-flex.large`, `t3.small`), ASG bounds (`min=1, desired=2, max=2`), and all sensitive app secret variables |
| [network.tf](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/terraform/network.tf) | VPC (`10.0.0.0/16`), Internet Gateway, 2 public subnets (`10.0.1.0/24`, `10.0.2.0/24`), public route table, and 3 Security Groups (`sg-ops`, `sg-k8s-master`, `sg-k8s-worker`) |
| [iam.tf](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/terraform/iam.tf) | **2 IAM Roles & Instance Profiles** (zero static AWS keys!): `dbnodesfs-ops-role` (ECR push, Secrets Manager read on `dbnodesfs/prod`, SSM `/dbnodesfs/*`) and `dbnodesfs-k8s-node-role` (ECR read, `AmazonEBSCSIDriverPolicy`, Secrets Manager read on `dbnodesfs/prod`, SSM `/dbnodesfs/*`, ASG/EC2 Cluster Autoscaler permissions) |
| [ecr_secrets.tf](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/terraform/ecr_secrets.tf) | 5 immutable AWS ECR repos (`coordinator`, `worker`, `storage-node`, `embedder`, `web`) with scan-on-push, `force_delete = true`, lifecycle policy keeping last 10 images + AWS Secrets Manager secret `dbnodesfs/prod` (`recovery_window_in_days = 0`) |
| [compute.tf](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/terraform/compute.tf) | Latest Ubuntu 24.04 LTS AMI lookup, `ops-1`, `k8s-master-1`, Launch Template with **self-bootstrapping `storage_user_data`**, and `dbnodesfs-k8s-storage-asg` (pinned to subnet 0 / single AZ so EBS volumes always re-attach cleanly!) |
| [velero.tf](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/terraform/velero.tf) | Private encrypted S3 backup bucket (`dbnodesfs-velero-backups-830214927666`, `force_destroy = true`) + least-privilege S3 & EC2 snapshot policy on `dbnodesfs-k8s-node-role` |
| [outputs.tf](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/terraform/outputs.tf) | Prints all EC2 IPs, ECR URLs, Secrets ARN, ASG name, Velero bucket, and **auto-generates `deploy/infra/ansible/inventory.ini`** |

### Security Group Port Summary

| Security Group | Open Ports | Allowed Source |
| :--- | :--- | :--- |
| **`dbnodesfs-sg-ops`** | `22` (SSH), `8080` (Jenkins), `3000` (Grafana) | `var.my_ip_cidr` (`0.0.0.0/0` or your IP) |
| **`dbnodesfs-sg-ops`** | All internal ports (`9090`, `3100`, `3200`, `4317`, `4318`) | VPC `10.0.0.0/16` only |
| **`dbnodesfs-sg-k8s-master`** | `80` (HTTP), `443` (HTTPS) | `0.0.0.0/0` (public web/API traffic) |
| **`dbnodesfs-sg-k8s-master`** | `22` (SSH), `6443` (K8s API), `30080` (ArgoCD) | `var.my_ip_cidr` |
| **`dbnodesfs-sg-k8s-master`** | All internal cluster traffic | VPC `10.0.0.0/16` only |
| **`dbnodesfs-sg-k8s-worker`** | `22` (SSH) / All internal cluster traffic | `var.my_ip_cidr` / VPC `10.0.0.0/16` only |

---

## 3. Ansible Automation Layer (`deploy/infra/ansible/`)

Running **`ansible-playbook site.yml`** from `deploy/infra/ansible/` executes all 8 playbooks in order:

| Order | Playbook | Target Hosts | What It Configures |
| :-: | :--- | :--- | :--- |
| 1 | [common.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/common.yml) | `all` | Installs `prometheus-node-exporter` (`:9100`), AWS CLI v2, 2 GB swap on `ops-1`; disables swap, loads `overlay`/`br_netfilter` + sysctl, configures `containerd` (`SystemdCgroup = true`), installs & holds `kubelet`, `kubeadm`, `kubectl` (`v1.32`) on K8s nodes |
| 2 | [k8s-master.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/k8s-master.yml) | `k8s_master` | Runs `kubeadm init` (with public IP in `--apiserver-cert-extra-sans`), installs **Calico CNI `v3.28.2`**, untaints master & labels `role=app`, installs Helm 3, saves `kubeadm join` to AWS SSM `/dbnodesfs/kubeadm-join` + 12h refresh cron |
| 3 | [k8s-workers.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/k8s-workers.yml) | `k8s_workers` | Fetches `/dbnodesfs/kubeadm-join` from AWS SSM, joins cluster, labels `role=storage`, patches `spec.providerID` (`aws:///<az>/<instance-id>`) from IMDSv2 so Cluster Autoscaler maps nodes to AWS EC2s |
| 4 | [k8s-addons.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/k8s-addons.yml) | `k8s_master` | Installs 7 Helm add-ons: **AWS EBS CSI + `gp3` StorageClass**, **NGINX Ingress** (`hostNetwork`), **cert-manager + `letsencrypt-prod`**, **External Secrets Operator + `aws-secrets-manager`**, **ArgoCD (`NodePort: 30080`)**, **KEDA**, and **Cluster Autoscaler (`v1.32.1`)** |
| 5 | [ops.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/ops.yml) | `ops` | Installs Docker Engine + Compose on `ops-1`, builds custom **Jenkins LTS** container (with static Docker CLI `27.5.1`, Node 22 + pnpm, AWS CLI v2, Trivy, Gitleaks, `mem_limit: 2g`) on `:8080` |
| 6 | [monitoring.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/monitoring.yml) | `ops` | Copies `deploy/config/*` to `/opt/monitoring/` and starts **Prometheus, Alertmanager, Loki, Tempo, and Grafana** (`:3000`) |
| 7 | [k8s-monitoring.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/k8s-monitoring.yml) | `ops` + `k8s_master` | Discovers `ops-1`'s private VPC IP, installs `kube-state-metrics` via Helm, renders `deploy/config/k8s-otel.yml.j2`, deploys **`otel-gateway`** Deployment & **`otel-agent`** DaemonSet |
| 8 | [k8s-velero.yml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/ansible/playbooks/k8s-velero.yml) | `k8s_master` | Installs `velero` CLI and deploys **Velero + AWS plugin** via Helm using IAM Role auth with a nightly 2 AM UTC backup schedule (`dbnodesfs-nightly`) |

---

## 4. How Self-Healing Storage EC2s Auto-Join Kubernetes

When a storage EC2 dies (or Cluster Autoscaler scales ASG `1 -> 2`):
1. **AWS ASG** launches a fresh Ubuntu 24.04 EC2 from `aws_launch_template.k8s_storage` in the same AZ (`ap-southeast-2a`).
2. **`storage_user_data`** ([compute.tf#L56-L100](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/infra/terraform/compute.tf#L56-L100)) runs automatically on boot (~2 min):
   - Disables swap, configures kernel modules & sysctl, installs `containerd`, `prometheus-node-exporter`, `kubeadm`/`kubelet`/`kubectl` `v1.32`, and AWS CLI v2.
   - Reads its own AWS Instance ID & AZ via IMDSv2 and writes `KUBELET_EXTRA_ARGS="--node-labels=role=storage --provider-id=aws:///$AZ/$INSTANCE_ID"` into `/etc/default/kubelet`.
   - Fetches the non-expired join command from AWS SSM (`/dbnodesfs/kubeadm-join`) using its IAM Role and executes `kubeadm join`!
3. Within seconds, K8s sees a `Ready` `role=storage` node with valid `providerID` -> schedules the `Pending` `storage-node` pod -> **AWS EBS CSI** re-attaches its 20 Gi `gp3` volume -> `storage-node` heartbeats `healthy`!

---

## 5. Automatic HTTPS (`cert-manager` + Let's Encrypt ACME HTTP-01)

1. [deploy/k8s/base/ingress.yaml](https://github.com/Nithin0620/DBNodesFS/blob/main/deploy/k8s/base/ingress.yaml) sets `cert-manager.io/cluster-issuer: letsencrypt-prod` for `dbnodefs.ssh.net.in` and `dbnodefs-api.ssh.net.in` (`proxy-body-size: 60m`).
2. `cert-manager` asks Let's Encrypt for a certificate, spins up temporary `cm-acme-http-solver-*` pods to serve the HTTP-01 challenge token at `/.well-known/acme-challenge/...`, proves DNS ownership, stores the signed certificate in K8s Secret **`dbnodesfs-tls`**, deletes the solver pods, and NGINX Ingress hot-reloads HTTPS.
3. Certificates auto-renew 30 days before their 90-day expiry with zero manual work.

---

## 6. Zero-Trust Pod Networking (`deploy/k8s/base/network-policies.yaml`)

Calico enforces 6 `NetworkPolicy` manifests in namespace `dbnodesfs`:

```mermaid
flowchart LR
    Ing["NGINX Ingress\n(ingress-nginx / 10.0.1.0/24)"] -->|:80| Web["web"]
    Ing -->|:4000| Coord["coordinator"]
    Ing -->|HTTP-01| ACME["cert-manager solver"]
    Web -->|:4000 /api/| Coord
    SN["storage-node"] -->|:4000 heartbeat| Coord
    Coord -->|:5001| SN
    Worker["worker"] -->|:5001| SN
    Coord -->|:8000| Emb["embedder"]
    Worker -->|:8000| Emb
    Rogue["Any unauthorized pod"] -.-x|BLOCKED by default-deny-ingress| SN
    Rogue -.-x|BLOCKED by default-deny-ingress| Emb
```

- **Default rule (`default-deny-ingress`):** Blocks ALL incoming connections to every pod in `dbnodesfs`.
- Only the explicit arrows above are permitted; `web` or any rogue pod cannot reach `storage-node:5001` or `embedder:8000`.
