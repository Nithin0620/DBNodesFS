data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }
}

resource "aws_instance" "ops" {
  ami                         = data.aws_ami.ubuntu.id
  instance_type               = var.ops_instance_type
  subnet_id                   = aws_subnet.public[0].id
  vpc_security_group_ids      = [aws_security_group.ops.id]
  iam_instance_profile        = aws_iam_instance_profile.ops.name
  key_name                    = var.key_name
  associate_public_ip_address = true

  root_block_device {
    volume_size = 40
    volume_type = "gp3"
  }

  tags = {
    Name = "${var.project_name}-ops-1"
    Role = "ops"
  }
}

resource "aws_instance" "k8s_master" {
  ami                         = data.aws_ami.ubuntu.id
  instance_type               = var.master_instance_type
  subnet_id                   = aws_subnet.public[0].id
  vpc_security_group_ids      = [aws_security_group.k8s_master.id]
  iam_instance_profile        = aws_iam_instance_profile.k8s_node.name
  key_name                    = var.key_name
  associate_public_ip_address = true

  root_block_device {
    volume_size = 40
    volume_type = "gp3"
  }

  tags = {
    Name = "${var.project_name}-k8s-master-1"
    Role = "master"
  }
}

locals {
  storage_user_data = <<-EOF
    #!/bin/bash
    set -eux
    swapoff -a
    sed -i '/ swap / s/^/#/' /etc/fstab
    cat <<MOD >/etc/modules-load.d/k8s.conf
    overlay
    br_netfilter
    MOD
    modprobe overlay
    modprobe br_netfilter
    cat <<SYS >/etc/sysctl.d/k8s.conf
    net.bridge.bridge-nf-call-iptables  = 1
    net.bridge.bridge-nf-call-ip6tables = 1
    net.ipv4.ip_forward                 = 1
    SYS
    sysctl --system
    apt-get update -y
    apt-get install -y apt-transport-https ca-certificates curl gnupg unzip containerd prometheus-node-exporter
    mkdir -p /etc/containerd
    containerd config default > /etc/containerd/config.toml
    sed -i 's/SystemdCgroup = false/SystemdCgroup = true/' /etc/containerd/config.toml
    systemctl enable --now containerd prometheus-node-exporter
    mkdir -p /etc/apt/keyrings
    curl -fsSL https://pkgs.k8s.io/core:/stable:/v1.32/deb/Release.key | gpg --dearmor --yes -o /etc/apt/keyrings/kubernetes-apt-keyring.gpg
    echo "deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v1.32/deb/ /" > /etc/apt/sources.list.d/kubernetes.list
    apt-get update -y
    apt-get install -y kubelet kubeadm kubectl
    apt-mark hold kubelet kubeadm kubectl
    curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscliv2.zip
    unzip -qo /tmp/awscliv2.zip -d /tmp
    /tmp/aws/install --update
    rm -rf /tmp/aws /tmp/awscliv2.zip
    TOKEN=$(curl -sX PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 60")
    INSTANCE_ID=$(curl -sH "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id)
    AZ=$(curl -sH "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/placement/availability-zone)
    echo "KUBELET_EXTRA_ARGS=\"--node-labels=role=storage --provider-id=aws:///$AZ/$INSTANCE_ID\"" > /etc/default/kubelet
    systemctl daemon-reload
    systemctl enable kubelet
    JOIN_CMD=$(aws ssm get-parameter --region ${var.aws_region} --name "/${var.project_name}/kubeadm-join" --with-decryption --query "Parameter.Value" --output text 2>/dev/null || true)
    if [ -n "$JOIN_CMD" ]; then
      eval "$JOIN_CMD"
    fi
  EOF
}

resource "aws_launch_template" "k8s_storage" {
  name_prefix            = "${var.project_name}-k8s-storage-"
  image_id               = data.aws_ami.ubuntu.id
  instance_type          = var.storage_instance_type
  key_name               = var.key_name
  vpc_security_group_ids = [aws_security_group.k8s_worker.id]
  user_data              = base64encode(local.storage_user_data)

  iam_instance_profile {
    name = aws_iam_instance_profile.k8s_node.name
  }

  dynamic "instance_market_options" {
    for_each = var.use_spot_workers ? [1] : []
    content {
      market_type = "spot"
    }
  }

  block_device_mappings {
    device_name = "/dev/sda1"
    ebs {
      volume_size = 20
      volume_type = "gp3"
    }
  }

  tag_specifications {
    resource_type = "instance"
    tags = {
      Name    = "${var.project_name}-k8s-storage"
      Role    = "storage"
      Project = var.project_name
    }
  }
}

resource "aws_autoscaling_group" "k8s_storage" {
  name                = "${var.project_name}-k8s-storage-asg"
  min_size            = var.storage_min_size
  desired_capacity    = var.storage_desired_capacity
  max_size            = var.storage_max_size
  vpc_zone_identifier = [aws_subnet.public[0].id]
  health_check_type   = "EC2"

  launch_template {
    id      = aws_launch_template.k8s_storage.id
    version = "$Latest"
  }

  tag {
    key                 = "k8s.io/cluster-autoscaler/enabled"
    value               = "true"
    propagate_at_launch = false
  }

  tag {
    key                 = "k8s.io/cluster-autoscaler/${var.project_name}"
    value               = "owned"
    propagate_at_launch = false
  }
}

data "aws_instances" "k8s_storage" {
  depends_on = [aws_autoscaling_group.k8s_storage]

  instance_tags = {
    Project = var.project_name
    Role    = "storage"
  }

  instance_state_names = ["running", "pending"]
}
