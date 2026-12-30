output "ops_public_ip" {
  value = aws_instance.ops.public_ip
}

output "k8s_master_public_ip" {
  value = aws_instance.k8s_master.public_ip
}

output "k8s_master_private_ip" {
  value = aws_instance.k8s_master.private_ip
}

output "k8s_app_public_ip" {
  value = aws_instance.k8s_app.public_ip
}

output "k8s_storage_public_ips" {
  value = data.aws_instances.k8s_storage.public_ips
}

output "ecr_repository_urls" {
  value = { for k, r in aws_ecr_repository.apps : k => r.repository_url }
}

output "secrets_manager_arn" {
  value = aws_secretsmanager_secret.app.arn
}

output "storage_asg_name" {
  value = aws_autoscaling_group.k8s_storage.name
}

resource "local_file" "ansible_inventory" {
  filename = "${path.module}/../ansible/inventory.ini"

  content = <<-EOF
    [ops]
    ops-1 ansible_host=${aws_instance.ops.public_ip}

    [k8s_master]
    k8s-master-1 ansible_host=${aws_instance.k8s_master.public_ip} private_ip=${aws_instance.k8s_master.private_ip}

    [k8s_app]
    k8s-app-1 ansible_host=${aws_instance.k8s_app.public_ip} node_role=app

    [k8s_storage]
    %{for idx, ip in data.aws_instances.k8s_storage.public_ips~}
    k8s-storage-${idx + 1} ansible_host=${ip} node_role=storage
    %{endfor~}

    [k8s_workers:children]
    k8s_app
    k8s_storage

    [all:vars]
    ansible_user=ubuntu
    ansible_ssh_private_key_file=${var.ssh_private_key_path}
    ansible_ssh_common_args='-o StrictHostKeyChecking=no'
  EOF
}
