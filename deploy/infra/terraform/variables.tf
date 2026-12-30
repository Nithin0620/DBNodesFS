variable "project_name" {
  type    = string
  default = "dbnodesfs"
}

variable "aws_region" {
  type    = string
  default = "ap-southeast-2"
}

variable "key_name" {
  type    = string
  default = "dbnodesfs-key"
}

variable "ssh_private_key_path" {
  type    = string
  default = "~/Desktop/keys/dbnodesfs-key.pem"
}

variable "my_ip_cidr" {
  type = string
}

variable "ops_instance_type" {
  type    = string
  default = "c7i-flex.large"
}

variable "master_instance_type" {
  type    = string
  default = "c7i-flex.large"
}

variable "app_instance_type" {
  type    = string
  default = "m7i-flex.large"
}

variable "storage_instance_type" {
  type    = string
  default = "t3.small"
}

variable "storage_min_size" {
  type    = number
  default = 3
}

variable "storage_desired_capacity" {
  type    = number
  default = 3
}

variable "storage_max_size" {
  type    = number
  default = 6
}

variable "use_spot_workers" {
  type    = bool
  default = false
}

variable "auth_secret" {
  type      = string
  sensitive = true
  default   = "change-me-auth-secret"
}

variable "api_token" {
  type      = string
  sensitive = true
  default   = "change-me-api-token"
}

variable "mongo_uri" {
  type      = string
  sensitive = true
  default   = "mongodb://mongo:27017/dbnodesfs"
}

variable "redis_url" {
  type      = string
  sensitive = true
  default   = "redis://redis:6379"
}

variable "qdrant_url" {
  type      = string
  sensitive = true
  default   = ""
}

variable "qdrant_api_key" {
  type      = string
  sensitive = true
  default   = ""
}

variable "google_client_id" {
  type      = string
  sensitive = true
  default   = ""
}

variable "admin_email" {
  type      = string
  sensitive = true
  default   = ""
}

variable "llm_api_key" {
  type      = string
  sensitive = true
  default   = ""
}
