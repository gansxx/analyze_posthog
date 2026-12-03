output "cloud_run_url" {
  description = "Public HTTPS URL of the Cloud Run service"
  value       = google_cloud_run_v2_service.web_analytics.uri
}

output "gcs_bucket_url" {
  description = "GCS bucket URI for events and session replays"
  value       = "gs://${google_storage_bucket.analytics_bucket.name}"
}

output "bigquery_table_id" {
  description = "Fully qualified BigQuery events table ID"
  value       = "${var.project_id}.${google_bigquery_dataset.analytics_dataset.dataset_id}.${google_bigquery_table.events_table.table_id}"
}

output "artifact_registry_repo" {
  description = "Artifact Registry repository path"
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.repo.repository_id}"
}
