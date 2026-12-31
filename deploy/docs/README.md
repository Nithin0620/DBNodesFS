# DBNodesFS — DevOps Study & Deployment Plan

Welcome! This folder contains a complete, beginner-friendly study guide and deployment blueprint for running **DBNodesFS** on **AWS EC2** using real-world DevOps tools and practices.

Everything here is written in **simple, everyday language** so you can study the architecture first and then build it phase by phase.

---

## Reading Order

Start from the top and read in order:

1. **[designplan.md](./designplan.md)** — The big picture: how our 4 EC2 servers (8 vCPU AWS Free Plan) are arranged, how Kubernetes puts 1 storage node on each storage EC2, how failed EC2s auto-heal, and how networking + secrets work.
2. **[phases_plan.md](./phases_plan.md)** — The step-by-step build roadmap (Phases 0 to 8): what to build first, which tools to use in each phase, and how to test that each phase actually works.
3. **[cicd_and_monitoring.md](./cicd_and_monitoring.md)** — Deep dive into how code moves from `git push` -> Jenkins -> AWS ECR -> ArgoCD -> Kubernetes, and how OpenTelemetry + Grafana watch everything.
4. **[cheatsheet_and_concepts.md](./cheatsheet_and_concepts.md)** — Easy explanations of every DevOps concept and tool used here (great for studying and interviews), plus a quick command cheat sheet and AWS cost-saving tips.

---

## All Tools in One Quick Table (Easy Words)

| Tool | What it is in one simple sentence |
| :--- | :--- |
| **AWS EC2** | Virtual Linux servers in the cloud where our cluster runs. |
| **AWS VPC & Security Groups** | Your private virtual network and firewalls controlling who can talk to which server. |
| **AWS ASG (Auto Scaling Group)** | Automatically creates a fresh EC2 if a storage EC2 crashes or if we need more servers. |
| **AWS EBS** | Virtual hard drives attached to EC2s so file chunks survive restarts. |
| **AWS ECR** | Private cloud storage for your built Docker images. |
| **AWS Secrets Manager** | Encrypted vault that holds passwords and API keys instead of `.env` files. |
| **Terraform** | Writes your AWS infrastructure (VPC, EC2s, ECR, ASG) as code so you can create or destroy it in one command. |
| **Ansible** | Automatically logs into fresh EC2s over SSH and installs Docker, Kubernetes, Jenkins, and Grafana. |
| **Kubernetes (`k3s` or `kubeadm`)** | Runs, connects, restarts, and scales all DBNodesFS containers across your multiple EC2 servers. |
| **Jenkins** | Runs automated checks, security scans, and Docker builds whenever you push code (CI). |
| **Gitleaks & Trivy** | Security scanners that catch leaked passwords in Git and known bugs in Docker images. |
| **ArgoCD** | Watches your Kubernetes YAML files in Git and automatically updates the cluster when they change (GitOps CD). |
| **External Secrets Operator (ESO)** | Automatically pulls secrets from AWS Secrets Manager into Kubernetes. |
| **NGINX Ingress + cert-manager** | Routes web traffic (`api.*`, `app.*`) into Kubernetes and gives you free auto-renewing HTTPS certificates. |
| **Calico / Cilium** | Connects pods across different EC2s and blocks unauthorized traffic between services. |
| **KEDA** | Automatically scales DBNodesFS `worker` pods up when Redis/BullMQ has lots of queued jobs. |
| **OpenTelemetry (OTel)** | Collects metrics, logs, and traces from your Node.js and Python apps in one standard format. |
| **Prometheus, Loki, Tempo, Grafana** | Stores and visualizes metrics (numbers), logs (text), and traces (request paths) on dashboards, and sends alerts. |
| **Velero** | Takes automatic nightly backups of your Kubernetes setup and hard drives to AWS S3. |

---

## Core Strategy Summary

We use the **Clean Separation (AWS Free Plan 8-vCPU)** layout (4 EC2 servers total = 8 vCPUs, 16 GB RAM):

- **1 Ops Server (`ops-1`, `c7i-flex.large`, 4 GB)**: Runs **Jenkins + Monitoring (Grafana stack)** together, safely outside Kubernetes.
- **1 K8s Master + App Server (`k8s-master-1`, `m7i-flex.large`, 8 GB)**: Runs `kubeadm` control plane + ArgoCD + Ingress + ESO + DBNodesFS stateless apps (`coordinator`, `worker`, `embedder`, `web`).
- **2 K8s Storage Workers (`k8s-storage-1..2` in an AWS ASG, `t3.small`, 2 GB each)**: Each EC2 runs **exactly 1 `storage-node` pod** with its own EBS disk (`REPLICATION_FACTOR=2`).
- **Managed Cloud Data Services (outside EC2)**: **MongoDB Atlas**, **Managed Cloud Redis**, and **Qdrant Cloud** — so database data survives `terraform destroy` and saves RAM on our EC2s!
