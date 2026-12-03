# Terraform 部署配置（GCP 方案 B：Cloud Run + GCS + BigQuery）

本目录将当前项目的 GCP 基础设施声明式固化为 Terraform 代码，包含：
- 所需 GCP API 启用（Cloud Run / Cloud Build / Artifact Registry / GCS / BigQuery）
- Artifact Registry Docker 仓库（`cloud-run-source-deploy`）
- Cloud Storage Bucket（含 30 天自动删除 Lifecycle 规则）
- BigQuery 数据集与分区聚簇表（按 `timestamp` 按天分区 + 90 天过期）
- Cloud Run v2 服务（`min_instance_count = 0` 缩容至零 + `cpu_idle = true`）
- 可选每小时 Cloud Scheduler 定时任务（`enable_scheduler = true` 时启用免费 BigQuery Batch Load）

## 快速使用

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars

# 1. 构建容器镜像（在仓库根目录执行）
gcloud builds submit .. \
  --project=gen-lang-client-0768696808 \
  --tag=us-central1-docker.pkg.dev/gen-lang-client-0768696808/cloud-run-source-deploy/posthog-web-analytics:latest

# 2. 初始化并部署
terraform init
terraform plan
terraform apply
```

## 纳管已存在的线上资源（Import）

如果你已通过 `gcloud` 创建了上述资源，可通过以下命令将其导入 Terraform State，避免重复创建：

```bash
terraform init
terraform import google_artifact_registry_repository.repo projects/gen-lang-client-0768696808/locations/us-central1/repositories/cloud-run-source-deploy
terraform import google_storage_bucket.analytics_bucket posthog-analytics-gen-lang-client-0768696808
terraform import google_bigquery_dataset.analytics_dataset projects/gen-lang-client-0768696808/datasets/posthog_analytics
terraform import google_bigquery_table.events_table projects/gen-lang-client-0768696808/datasets/posthog_analytics/tables/events
terraform import google_cloud_run_v2_service.web_analytics projects/gen-lang-client-0768696808/locations/us-central1/services/posthog-web-analytics
```
