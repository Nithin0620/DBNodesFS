locals {
  ecr_repos = toset([
    "coordinator",
    "worker",
    "storage-node",
    "embedder",
    "web"
  ])
}

resource "aws_ecr_repository" "apps" {
  for_each             = local.ecr_repos
  name                 = "${var.project_name}/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "apps" {
  for_each   = aws_ecr_repository.apps
  repository = each.value.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Keep last 10 images"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = 10
        }
        action = {
          type = "expire"
        }
      }
    ]
  })
}

resource "aws_secretsmanager_secret" "app" {
  name                    = "${var.project_name}/prod"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "app" {
  secret_id = aws_secretsmanager_secret.app.id

  secret_string = jsonencode({
    AUTH_SECRET      = var.auth_secret
    API_TOKEN        = var.api_token
    MONGO_URI        = var.mongo_uri
    REDIS_URL        = var.redis_url
    QDRANT_URL       = var.qdrant_url
    QDRANT_API_KEY   = var.qdrant_api_key
    GOOGLE_CLIENT_ID = var.google_client_id
    ADMIN_EMAIL      = var.admin_email
    LLM_API_KEY      = var.llm_api_key
  })
}
