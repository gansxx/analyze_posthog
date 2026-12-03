variable "project_id" {
  description = "GCP Project ID"
  type        = string
}

variable "region" {
  description = "GCP Region (us-central1 recommended for Always Free tier)"
  type        = string
  default     = "us-central1"
}

variable "service_name" {
  description = "Cloud Run service name"
  type        = string
  default     = "posthog-web-analytics"
}

variable "container_image" {
  description = "Container image URI in Artifact Registry (build via gcloud builds submit or Cloud Build)"
  type        = string
}

variable "gcs_bucket_name" {
  description = "Globally unique GCS bucket name for events (.jsonl.gz) and replays (.jsonl.br)"
  type        = string
}

variable "gcs_retention_days" {
  description = "Number of days before GCS objects are automatically deleted"
  type        = number
  default     = 30
}

variable "bq_dataset_id" {
  description = "BigQuery dataset ID"
  type        = string
  default     = "posthog_analytics"
}

variable "bq_table_id" {
  description = "BigQuery events table ID"
  type        = string
  default     = "events"
}

variable "bq_partition_expiration_days" {
  description = "Number of days before BigQuery daily partitions expire"
  type        = number
  default     = 90
}

variable "cloud_run_min_instances" {
  description = "Minimum Cloud Run instances (0 for scale-to-zero cost optimization)"
  type        = number
  default     = 0
}

variable "cloud_run_max_instances" {
  description = "Maximum Cloud Run instances"
  type        = number
  default     = 3
}

variable "cloud_run_cpu" {
  description = "Cloud Run vCPU limit"
  type        = string
  default     = "1"
}

variable "cloud_run_memory" {
  description = "Cloud Run memory limit"
  type        = string
  default     = "512Mi"
}

variable "cloud_run_concurrency" {
  description = "Max concurrent requests per Cloud Run instance"
  type        = number
  default     = 80
}

variable "flush_batch_size" {
  description = "In-memory event batch size before flushing to GCS"
  type        = number
  default     = 20
}

variable "flush_interval_ms" {
  description = "Auto-flush interval in milliseconds"
  type        = number
  default     = 30000
}

variable "allow_unauthenticated" {
  description = "Allow public unauthenticated access to Cloud Run endpoint"
  type        = bool
  default     = true
}

variable "enable_scheduler" {
  description = "Enable hourly Cloud Scheduler job to trigger free BigQuery Batch Load from GCS"
  type        = bool
  default     = false
}
