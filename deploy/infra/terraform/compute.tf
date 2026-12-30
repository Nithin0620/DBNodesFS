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
    volume_size = 30
    volume_type = "gp3"
  }

  tags = {
    Name = "${var.project_name}-k8s-master-1"
    Role = "master"
  }
}

resource "aws_instance" "k8s_app" {
  ami                         = data.aws_ami.ubuntu.id
  instance_type               = var.app_instance_type
  subnet_id                   = aws_subnet.public[0].id
  vpc_security_group_ids      = [aws_security_group.k8s_worker.id]
  iam_instance_profile        = aws_iam_instance_profile.k8s_node.name
  key_name                    = var.key_name
  associate_public_ip_address = true

  dynamic "instance_market_options" {
    for_each = var.use_spot_workers ? [1] : []
    content {
      market_type = "spot"
    }
  }

  root_block_device {
    volume_size = 40
    volume_type = "gp3"
  }

  tags = {
    Name = "${var.project_name}-k8s-app-1"
    Role = "app"
  }
}

locals {
  storage_user_data = <<-EOF
    #!/bin/bash
    set -eux
    if ! command -v aws >/dev/null 2>&1; then
      apt-get update -y && apt-get install -y awscli
    fi
    JOIN_CMD=$(aws ssm get-parameter --region ${var.aws_region} --name "/${var.project_name}/kubeadm-join" --with-decryption --query "Parameter.Value" --output text 2>/dev/null || true)
    if [ -n "$JOIN_CMD" ] && command -v kubeadm >/dev/null 2>&1; then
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
