pipeline {
    agent any

    options {
        disableConcurrentBuilds()
        timestamps()
    }

    environment {
        AWS_REGION                      = 'ap-southeast-2'
        ECR_REGISTRY                    = '830214927666.dkr.ecr.ap-southeast-2.amazonaws.com'
        REPO_URL                        = 'github.com/Nithin0620/DBNodesFS.git'
        KUSTOMIZE_FILE                  = 'deploy/k8s/overlays/prod/kustomization.yaml'
        COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
    }

    stages {
        stage('Prepare') {
            steps {
                script {
                    env.COMMIT_MSG = sh(script: 'git log -1 --pretty=%B', returnStdout: true).trim()
                    env.SKIP_BUILD = env.COMMIT_MSG.contains('[skip ci]') ? 'true' : 'false'
                    env.IMAGE_TAG  = 'sha-' + sh(script: 'git rev-parse --short HEAD', returnStdout: true).trim()
                }
                echo "Commit tag: ${env.IMAGE_TAG} (skip=${env.SKIP_BUILD})"
            }
        }

        stage('Secret Scan') {
            when { expression { env.SKIP_BUILD == 'false' } }
            steps {
                sh 'gitleaks detect --source . --no-git --redact'
            }
        }

        stage('Build & Typecheck') {
            when { expression { env.SKIP_BUILD == 'false' } }
            steps {
                sh '''
                    pnpm install --frozen-lockfile
                    pnpm build
                    pnpm --filter @dbnodesfs/web typecheck
                '''
            }
        }

        stage('Docker Build') {
            when { expression { env.SKIP_BUILD == 'false' } }
            steps {
                sh '''
                    for app in coordinator worker storage-node; do
                      docker build -f deploy/docker/Dockerfile.node --build-arg APP=$app \
                        -t ${ECR_REGISTRY}/dbnodesfs/${app}:${IMAGE_TAG} .
                    done
                    docker build -f deploy/docker/Dockerfile.embedder \
                      -t ${ECR_REGISTRY}/dbnodesfs/embedder:${IMAGE_TAG} .
                    GOOGLE_CID=$(aws secretsmanager get-secret-value --region ${AWS_REGION} --secret-id dbnodesfs/prod --query SecretString --output text | jq -r '.GOOGLE_CLIENT_ID // ""')
                    docker build -f deploy/docker/Dockerfile.web \
                      --build-arg VITE_GOOGLE_CLIENT_ID="${GOOGLE_CID}" \
                      -t ${ECR_REGISTRY}/dbnodesfs/web:${IMAGE_TAG} .
                '''
            }
        }

        stage('Trivy Security Scan') {
            when { expression { env.SKIP_BUILD == 'false' } }
            steps {
                sh '''
                    for app in coordinator worker storage-node embedder web; do
                      trivy image --severity CRITICAL --ignore-unfixed --exit-code 0 \
                        ${ECR_REGISTRY}/dbnodesfs/${app}:${IMAGE_TAG}
                    done
                '''
            }
        }

        stage('Push to AWS ECR') {
            when { expression { env.SKIP_BUILD == 'false' } }
            steps {
                sh '''
                    aws ecr get-login-password --region ${AWS_REGION} \
                      | docker login --username AWS --password-stdin ${ECR_REGISTRY}
                    for app in coordinator worker storage-node embedder web; do
                      docker push ${ECR_REGISTRY}/dbnodesfs/${app}:${IMAGE_TAG}
                    done
                '''
            }
        }

        stage('GitOps Tag Bump') {
            when { expression { env.SKIP_BUILD == 'false' } }
            steps {
                withCredentials([usernamePassword(credentialsId: 'github-token', usernameVariable: 'GIT_USER', passwordVariable: 'GIT_TOKEN')]) {
                    sh '''
                        git config user.name "jenkins-ci"
                        git config user.email "jenkins@dbnodesfs.local"
                        sed -i "s/newTag: .*/newTag: ${IMAGE_TAG}/g" ${KUSTOMIZE_FILE}
                        if ! git diff --quiet ${KUSTOMIZE_FILE}; then
                          git add ${KUSTOMIZE_FILE}
                          git commit -m "chore(gitops): deploy ${IMAGE_TAG} [skip ci]"
                          git push "https://${GIT_USER}:${GIT_TOKEN}@${REPO_URL}" HEAD:main
                        fi
                    '''
                }
            }
        }
    }

    post {
        always {
            sh 'docker image prune -f || true'
        }
    }
}
