# DevOps Concepts Cheat Sheet & Study Notes (Easy Words)

Use this file to revise the **core DevOps concepts** used in your DBNodesFS deployment plan—great for understanding *why* we use each tool and for explaining your project in interviews.

---

## 1. Core Concepts Explained Simply

### Infrastructure as Code (IaC — Terraform)
Instead of clicking buttons in the AWS Console to make VPCs and EC2 servers (which you'll forget how to recreate later), you describe everything in `.tf` text files.
- `terraform plan` = preview what AWS will create/change.
- `terraform apply` = actually build it.
- `terraform destroy` = delete everything cleanly when you're done studying so you stop paying AWS!

### Configuration Management (Ansible)
Terraform builds the *empty house* (EC2 servers); Ansible furnishes the *inside* (installs Docker, Kubernetes, firewalls, users). Ansible is **idempotent**, meaning running the same playbook twice produces the exact same result safely without breaking things.

### Immutable Infrastructure & Container Tags
Never log into a live server to edit code or overwrite a `:latest` Docker image. Instead, every Git commit builds a brand-new image tagged with its commit SHA (`sha-9f3a12c`). If something breaks, you just point back to the previous tag.

### CI vs. CD & GitOps (Jenkins + ArgoCD)
- **CI (Continuous Integration):** Automatically test, scan, and build code on every push (Jenkins).
- **CD (Continuous Delivery):** Automatically deploy built code to servers.
- **GitOps (Pull-based CD):** Instead of Jenkins pushing into K8s, **ArgoCD sits inside K8s and pulls** the desired state from Git. If someone manually deletes a Service, ArgoCD notices the drift and recreates it automatically.

### Deployment vs. StatefulSet (Kubernetes)
- **Deployment:** For *stateless* apps (`coordinator`, `worker`, `web`, `embedder`). Pods are interchangeable—if one dies, K8s makes a random new name like `coordinator-7d8f9b-x2k9p`.
- **StatefulSet:** For *stateful* apps that care about identity and disk (`storage-node`). Pods get predictable names (`storage-node-0`, `storage-node-1`) and keep their own dedicated EBS hard drives even if restarted on another EC2. *(MongoDB Atlas, Cloud Redis, and Qdrant Cloud are managed externally so they don't need K8s StatefulSets.)*

### Topology Spread Constraints & Node Selector
- **`nodeSelector`:** "Put this pod ONLY on servers with sticker `role=storage`."
- **`topologySpreadConstraints` (`maxSkew: 1`):** "Spread pods as evenly as possible across all storage EC2s!"
  - `Desired = 1` -> 1 pod (Cluster Autoscaler scales AWS ASG down to 1 EC2).
  - `Desired = 2` -> 1 pod on each of the 2 storage EC2s.
  - `Desired = 4` -> 2 pods on `k8s-storage-1` + 2 pods on `k8s-storage-2` (still fits inside AWS Free Plan's 8 vCPUs!).

### AWS ASG vs. Kubernetes Cluster Autoscaler
- **AWS ASG (Auto Scaling Group):** Keeps a target number of EC2s alive (e.g., `desired = 2`). If 1 crashes, AWS automatically launches a replacement.
- **Cluster Autoscaler:** Watches Kubernetes. If a pod is stuck in `Pending` because there are no free EC2s, it asks the AWS ASG to raise `desired` (e.g., `2 -> 3`, when AWS vCPU quota allows).

### KEDA (Event-Driven Autoscaling)
Normal Kubernetes HPA scales pods on CPU/RAM. That's bad for background workers (`worker` in DBNodesFS), because a queue can have 500 waiting files while CPU looks normal. **KEDA** reads Redis directly and scales `worker` pods based on actual BullMQ queue depth.

### External Secrets Operator (ESO)
A bridge between **AWS Secrets Manager** and Kubernetes. You never put secrets in Git and never SSH `.env` files onto servers. ESO reads AWS Secrets Manager using the EC2's IAM Role and creates K8s `Secret` objects automatically.

### Zero-Trust Networking (NetworkPolicies)
By default in Kubernetes, *every pod can talk to every other pod*. A **NetworkPolicy** acts like a firewall between pods: we block everything by default and explicitly allow only required paths (for example, `web` can never talk directly to `storage-node` or `embedder`).

### Observability (OpenTelemetry + MELT)
- **Metrics** (Prometheus): Numbers (CPU %, disk %, request count, queue size).
- **Logs** (Loki): Event text lines (DBNodesFS already uses `pino` JSON logs!).
- **Traces** (Tempo): The timeline of one user request hopping across multiple services.
- **OpenTelemetry (OTel):** One universal standard to collect all three without vendor lock-in.

### Chaos Engineering
Intentionally breaking something in a controlled way (like terminating `k8s-storage-2`) to *prove* your auto-healing, chunk replication, and monitoring alerts actually work before a real outage happens.

---

## 2. Handy Daily Commands Cheat Sheet

### Terraform
```bash
terraform init          # Download AWS provider & connect to S3 state
terraform plan          # Preview changes before touching AWS
terraform apply         # Create/update AWS resources
terraform destroy       # Tear down everything to save AWS cost
```

### Ansible
```bash
ansible -i inventory.ini all -m ping                 # Test SSH to all EC2s
ansible-playbook -i inventory.ini playbooks/site.yml # Configure all servers
```

### Kubernetes (`kubectl`)
```bash
kubectl get nodes --show-labels                      # See all EC2 nodes & role labels
kubectl get pods -n dbnodesfs -o wide                # See which EC2 each pod runs on
kubectl describe pod storage-node-0 -n dbnodesfs     # Debug why a pod is Pending/CrashLoop
kubectl logs -f deploy/coordinator -n dbnodesfs      # Live tail coordinator logs
kubectl get externalsecret -n dbnodesfs              # Check AWS Secrets Manager sync
kubectl get pvc -n dbnodesfs                         # Check EBS hard drives attached
```

### Safe Storage Node Maintenance
```bash
# 1. Tell DBNodesFS to stop writing new chunks to storage-node-1
curl -X PATCH https://api.yourdomain.com/admin/nodes/storage-node-1 \
  -H "Content-Type: application/json" -d '{"status":"draining"}'

# 2. Drain its EC2 in Kubernetes
kubectl drain k8s-storage-2 --ignore-daemonsets --delete-emptydir-data

# 3. After maintenance, allow scheduling again & mark healthy
kubectl uncordon k8s-storage-2
```

---

## 3. AWS Cost-Saving Tips for Studying

Running 4 EC2s (8 vCPUs) fits inside the AWS Free Plan, and these habits keep your bill/credits stretched even further:

1. **Stay on Free-Tier On-Demand types** (`c7i-flex.large`, `m7i-flex.large`, `t3.small`) so AWS Free Plan credits cover them.
2. **Skip AWS NAT Gateway (~$32/mo)** while studying—use public subnets with strict Security Groups instead.
3. **Stop EC2s when not studying:** Stopping (not terminating) EC2s pauses compute billing; you only pay pennies for EBS storage.
4. **Destroy when finished (`terraform destroy`):** Because everything is in Terraform + Ansible + ArgoCD, you can wipe the entire AWS environment on Friday and rebuild the whole 4-server cluster in ~15 minutes on Monday!
5. **Set an AWS Billing Alarm** in AWS Budgets (e.g., email alert at $5 and $10/month).
