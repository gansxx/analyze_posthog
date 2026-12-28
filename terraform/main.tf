locals {
  base_apis = [
    "run.googleapis.com",
    "cloudbuild.googleapis.com",
    "artifactregistry.googleapis.com",
    "storage.googleapis.com",
    "bigquery.googleapis.com",
  ]
  enabled_apis = var.enable_scheduler ? concat(local.base_apis, ["cloudscheduler.googleapis.com"]) : local.base_apis
}

resource "google_project_service" "apis" {
  for_each           = toset(local.enabled_apis)
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "repo" {
  project       = var.project_id
  location      = var.region
  repository_id = "cloud-run-source-deploy"
  description   = "Container repository for PostHog Stateless Web Analytics"
  format        = "DOCKER"

  depends_on = [google_project_service.apis]
}

resource "google_storage_bucket" "analytics_bucket" {
  project                     = var.project_id
  name                        = var.gcs_bucket_name
  location                    = upper(var.region)
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  force_destroy               = false

  lifecycle_rule {
    condition {
      age = var.gcs_retention_days
    }
    action {
      type = "Delete"
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_bigquery_dataset" "analytics_dataset" {
  project    = var.project_id
  dataset_id = var.bq_dataset_id
  location   = var.region

  depends_on = [google_project_service.apis]
}

resource "google_bigquery_table" "events_table" {
  project             = var.project_id
  dataset_id          = google_bigquery_dataset.analytics_dataset.dataset_id
  table_id            = var.bq_table_id
  deletion_protection = false

  time_partitioning {
    type          = "DAY"
    field         = "timestamp"
    expiration_ms = var.bq_partition_expiration_days * 24 * 60 * 60 * 1000
  }

  clustering = ["channel_type", "event"]

  schema = jsonencode([
    { name = "uuid", type = "STRING", mode = "REQUIRED" },
    { name = "event", type = "STRING", mode = "REQUIRED" },
    { name = "distinct_id", type = "STRING", mode = "REQUIRED" },
    { name = "session_id", type = "STRING", mode = "NULLABLE" },
    { name = "timestamp", type = "TIMESTAMP", mode = "REQUIRED" },
    { name = "channel_type", type = "STRING", mode = "NULLABLE" },
    { name = "pathname", type = "STRING", mode = "NULLABLE" },
    { name = "host", type = "STRING", mode = "NULLABLE" },
    { name = "properties_json", type = "STRING", mode = "NULLABLE" },
  ])
}

resource "google_cloud_run_v2_service" "web_analytics" {
  project  = var.project_id
  name     = var.service_name
  location = var.region
  ingress  = "INGRESS_TRAFFIC_ALL"

  template {
    max_instance_request_concurrency = var.cloud_run_concurrency

    scaling {
      min_instance_count = var.cloud_run_min_instances
      max_instance_count = var.cloud_run_max_instances
    }

    containers {
      image = var.container_image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = var.cloud_run_cpu
          memory = var.cloud_run_memory
        }
        cpu_idle = true
      }

      env {
        name  = "NODE_ENV"
        value = "production"
      }
      env {
        name  = "HOST"
        value = "0.0.0.0"
      }
      env {
        name  = "GCP_CLOUD_ENABLED"
        value = "true"
      }
      env {
        name  = "GCP_PROJECT_ID"
        value = var.project_id
      }
      env {
        name  = "GCP_REGION"
        value = var.region
      }
      env {
        name  = "GCS_BUCKET"
        value = google_storage_bucket.analytics_bucket.name
      }
      env {
        name  = "BQ_DATASET"
        value = google_bigquery_dataset.analytics_dataset.dataset_id
      }
      env {
        name  = "BQ_TABLE"
        value = google_bigquery_table.events_table.table_id
      }
      env {
        name  = "CLOUD_FLUSH_BATCH_SIZE"
        value = tostring(var.flush_batch_size)
      }
      env {
        name  = "CLOUD_FLUSH_INTERVAL_MS"
        value = tostring(var.flush_interval_ms)
      }
      env {
        name  = "CF_AUTH_URL"
        value = var.cf_auth_url
      }
      env {
        name  = "CF_AUTH_JWT_ISSUER"
        value = var.cf_auth_jwt_issuer
      }
      env {
        name  = "CF_AUTH_JWT_SECRET"
        value = var.cf_auth_jwt_secret
      }
      env {
        name  = "ALLOWED_ADMIN_EMAILS"
        value = var.allowed_admin_emails
      }
      env {
        name  = "INGEST_API_KEY"
        value = var.ingest_api_key
      }
      env {
        name  = "RATE_LIMIT_RPM"
        value = tostring(var.rate_limit_rpm)
      }
      env {
        name  = "ALLOWED_ORIGINS"
        value = var.allowed_origins
      }
    }
  }

  depends_on = [
    google_project_service.apis,
    google_storage_bucket.analytics_bucket,
    google_bigquery_table.events_table,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "public_invoker" {
  count    = var.allow_unauthenticated ? 1 : 0
  project  = var.project_id
  location = google_cloud_run_v2_service.web_analytics.location
  name     = google_cloud_run_v2_service.web_analytics.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_cloud_scheduler_job" "bq_hourly_load" {
  count       = var.enable_scheduler ? 1 : 0
  project     = var.project_id
  region      = var.region
  name        = "${var.service_name}-bq-hourly-load"
  description = "Hourly free BigQuery Batch Load from GCS"
  schedule    = "0 * * * *"
  time_zone   = "UTC"

  http_target {
    http_method = "POST"
    uri         = "${google_cloud_run_v2_service.web_analytics.uri}/api/cloud/bq-load"
    headers = {
      "Content-Type" = "application/json"
    }
    body = base64encode(jsonencode({ wait = false }))
  }

  depends_on = [google_project_service.apis]
}
