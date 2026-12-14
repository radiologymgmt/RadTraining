resource "google_artifact_registry_repository" "cloud_run_source_deploy" {
  description = "Cloud Run Source Deployments"
  format      = "DOCKER"
  labels = {
    managed-by-cnrm = "true"
  }
  location      = "us-east1"
  mode          = "STANDARD_REPOSITORY"
  project       = "radiology-training-hub"
  repository_id = "cloud-run-source-deploy"
}
# terraform import google_artifact_registry_repository.cloud_run_source_deploy projects/radiology-training-hub/locations/us-east1/repositories/cloud-run-source-deploy
resource "google_project" "radiology_training_hub" {
  auto_create_network = true
  labels = {
    managed-by-cnrm = "true"
  }
  name       = "Radiology Training Hub"
  org_id     = "57402462626"
  project_id = "radiology-training-hub"
}
# terraform import google_project.radiology_training_hub projects/radiology-training-hub
resource "google_container_analysis_occurrence" "422fe77b_a49b_4697_a87f_732dd2c0a9fa" {
  attestation {
    serialized_payload = "eyJjcml0aWNhbCI6eyJpZGVudGl0eSI6eyJkb2NrZXItcmVmZXJlbmNlIjoidXMtZWFzdDEtZG9ja2VyLnBrZy5kZXYvcmFkaW9sb2d5LXRyYWluaW5nLWh1Yi9jbG91ZC1ydW4tc291cmNlLWRlcGxveS9yYWRtYW5hZ2VtZW50LWh1YiJ9LCJpbWFnZSI6eyJkb2NrZXItbWFuaWZlc3QtZGlnZXN0Ijoic2hhMjU2OjllZGVkYWQ0NmI1ZTNhNzVhMTE3YzRiY2QyMzMyNzlhMDgwNjZmY2M3Y2EzZjlmYmFhNTNhODgyYWQwYjJmZTkifSwidHlwZSI6Ikdvb2dsZSBjbG91ZCBiaW5hdXRoeiBjb250YWluZXIgc2lnbmF0dXJlIn19"
    signatures {
      public_key_id = "//cloudkms.googleapis.com/v1/projects/verified-builder/locations/us-east1/keyRings/attestor/cryptoKeys/builtByGCB/cryptoKeyVersions/1"
      signature     = "MEYCIQDF1BGXkiUILenxRcl8A4z5H5vkMMqNUyOs/fBN9hKgCAIhAOVZh7bQ0+E7z0gNXwAdGwfi7GV5bWLxu8K/6r+EIBDX"
    }
  }
  note_name    = "projects/radiology-training-hub/notes/built-by-cloud-build"
  project      = "radiology-training-hub"
  resource_uri = "us-east1-docker.pkg.dev/radiology-training-hub/cloud-run-source-deploy/radmanagement-hub@sha256:9ededad46b5e3a75a117c4bcd233279a08066fcc7ca3f9fbaa53a882ad0b2fe9"
}
# terraform import google_container_analysis_occurrence.422fe77b_a49b_4697_a87f_732dd2c0a9fa projects/radiology-training-hub/occurrences/422fe77b-a49b-4697-a87f-732dd2c0a9fa
resource "google_container_analysis_occurrence" "57a521bf_98e2_44e4_88b0_40a7b12ed432" {
  attestation {
    serialized_payload = "eyJjcml0aWNhbCI6eyJpZGVudGl0eSI6eyJkb2NrZXItcmVmZXJlbmNlIjoidXMtZWFzdDEtZG9ja2VyLnBrZy5kZXYvcmFkaW9sb2d5LXRyYWluaW5nLWh1Yi9jbG91ZC1ydW4tc291cmNlLWRlcGxveS9yYWRtYW5hZ2VtZW50LWh1YiJ9LCJpbWFnZSI6eyJkb2NrZXItbWFuaWZlc3QtZGlnZXN0Ijoic2hhMjU2OjBmMTA4MGRjZjRhMjhmYzI0YjAyNTM5MmI4YWI0Y2FhNTBmMzYzODZiN2JkZjlkZWJiZGIxNTUwMjFmZTExNTYifSwidHlwZSI6Ikdvb2dsZSBjbG91ZCBiaW5hdXRoeiBjb250YWluZXIgc2lnbmF0dXJlIn19"
    signatures {
      public_key_id = "//cloudkms.googleapis.com/v1/projects/verified-builder/locations/us-east1/keyRings/attestor/cryptoKeys/builtByGCB/cryptoKeyVersions/1"
      signature     = "MEUCIBmOtmQyVG3689kyVJXgbXFM05uGnht6VFY2sMKFP7wuAiEApUgd0Gs2t90BDU5kK7rF3M1KlC8FSmIV5+eRsu4z1rA="
    }
  }
  note_name    = "projects/radiology-training-hub/notes/built-by-cloud-build"
  project      = "radiology-training-hub"
  resource_uri = "us-east1-docker.pkg.dev/radiology-training-hub/cloud-run-source-deploy/radmanagement-hub@sha256:0f1080dcf4a28fc24b025392b8ab4caa50f36386b7bdf9debbdb155021fe1156"
}
# terraform import google_container_analysis_occurrence.57a521bf_98e2_44e4_88b0_40a7b12ed432 projects/radiology-training-hub/occurrences/57a521bf-98e2-44e4-88b0-40a7b12ed432
resource "google_service_account" "531992108555_compute" {
  account_id   = "531992108555-compute"
  display_name = "Default compute service account"
  project      = "radiology-training-hub"
}
# terraform import google_service_account.531992108555_compute projects/radiology-training-hub/serviceAccounts/531992108555-compute@radiology-training-hub.iam.gserviceaccount.com
resource "google_logging_project_sink" "a_default" {
  destination            = "logging.googleapis.com/projects/radiology-training-hub/locations/global/buckets/_Default"
  filter                 = "NOT LOG_ID(\"cloudaudit.googleapis.com/activity\") AND NOT LOG_ID(\"externalaudit.googleapis.com/activity\") AND NOT LOG_ID(\"cloudaudit.googleapis.com/system_event\") AND NOT LOG_ID(\"externalaudit.googleapis.com/system_event\") AND NOT LOG_ID(\"cloudaudit.googleapis.com/access_transparency\") AND NOT LOG_ID(\"externalaudit.googleapis.com/access_transparency\")"
  name                   = "_Default"
  project                = "531992108555"
  unique_writer_identity = true
}
# terraform import google_logging_project_sink.a_default 531992108555###_Default
resource "google_logging_project_sink" "a_required" {
  destination            = "logging.googleapis.com/projects/radiology-training-hub/locations/global/buckets/_Required"
  filter                 = "LOG_ID(\"cloudaudit.googleapis.com/activity\") OR LOG_ID(\"externalaudit.googleapis.com/activity\") OR LOG_ID(\"cloudaudit.googleapis.com/system_event\") OR LOG_ID(\"externalaudit.googleapis.com/system_event\") OR LOG_ID(\"cloudaudit.googleapis.com/access_transparency\") OR LOG_ID(\"externalaudit.googleapis.com/access_transparency\")"
  name                   = "_Required"
  project                = "531992108555"
  unique_writer_identity = true
}
# terraform import google_logging_project_sink.a_required 531992108555###_Required
resource "google_pubsub_topic" "container_analysis_notes_v1" {
  labels = {
    goog-managed-by = "artifact-analysis"
    managed-by-cnrm = "true"
  }
  name    = "container-analysis-notes-v1"
  project = "radiology-training-hub"
}
# terraform import google_pubsub_topic.container_analysis_notes_v1 projects/radiology-training-hub/topics/container-analysis-notes-v1
resource "google_pubsub_topic" "container_analysis_notes_v1beta1" {
  labels = {
    goog-managed-by = "artifact-analysis"
    managed-by-cnrm = "true"
  }
  name    = "container-analysis-notes-v1beta1"
  project = "radiology-training-hub"
}
# terraform import google_pubsub_topic.container_analysis_notes_v1beta1 projects/radiology-training-hub/topics/container-analysis-notes-v1beta1
resource "google_pubsub_topic" "container_analysis_occurrences_v1" {
  labels = {
    goog-managed-by = "artifact-analysis"
    managed-by-cnrm = "true"
  }
  name    = "container-analysis-occurrences-v1"
  project = "radiology-training-hub"
}
# terraform import google_pubsub_topic.container_analysis_occurrences_v1 projects/radiology-training-hub/topics/container-analysis-occurrences-v1
resource "google_pubsub_topic" "container_analysis_occurrences_v1beta1" {
  labels = {
    goog-managed-by = "artifact-analysis"
    managed-by-cnrm = "true"
  }
  name    = "container-analysis-occurrences-v1beta1"
  project = "radiology-training-hub"
}
# terraform import google_pubsub_topic.container_analysis_occurrences_v1beta1 projects/radiology-training-hub/topics/container-analysis-occurrences-v1beta1
resource "google_cloud_run_v2_service" "radmanagement_hub" {
  client         = "gcloud"
  client_version = "594.0.1"
  ingress        = "INGRESS_TRAFFIC_ALL"
  labels = {
    managed-by-cnrm = "true"
  }
  launch_stage = "GA"
  location     = "us-east1"
  name         = "radmanagement-hub"
  project      = "radiology-training-hub"
  template {
    containers {
      env {
        name  = "GCP_PROJECT_ID"
        value = "radiology-training-hub"
      }
      env {
        name  = "GCP_PROJECT_NUMBER"
        value = "531992108555"
      }
      env {
        name  = "GCS_BUCKET_NAME"
        value = "radiology-training-hub-media"
      }
      env {
        name  = "INITIAL_ADMIN_EMAILS"
        value = "nicholas.hopkins@nycancer.com"
      }
      env {
        name  = "ALLOWED_DOMAINS"
        value = "nycancer.com,nyimaging.com,nyhealth.com"
      }
      image = "us-east1-docker.pkg.dev/radiology-training-hub/cloud-run-source-deploy/radmanagement-hub@sha256:0f1080dcf4a28fc24b025392b8ab4caa50f36386b7bdf9debbdb155021fe1156"
      ports {
        container_port = 8080
        name           = "http1"
      }
      resources {
        cpu_idle = true
        limits = {
          cpu    = "1000m"
          memory = "512Mi"
        }
        startup_cpu_boost = true
      }
      startup_probe {
        failure_threshold     = 1
        initial_delay_seconds = 0
        period_seconds        = 240
        tcp_socket {
          port = 8080
        }
        timeout_seconds = 240
      }
    }
    max_instance_request_concurrency = 80
    scaling {
      max_instance_count = 3
    }
    service_account = "531992108555-compute@developer.gserviceaccount.com"
    timeout         = "300s"
  }
  traffic {
    percent = 100
    type    = "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST"
  }
}
# terraform import google_cloud_run_v2_service.radmanagement_hub projects/radiology-training-hub/locations/us-east1/services/radmanagement-hub
resource "google_project_service" "aiplatform_googleapis_com" {
  project = "531992108555"
  service = "aiplatform.googleapis.com"
}
# terraform import google_project_service.aiplatform_googleapis_com 531992108555/aiplatform.googleapis.com
resource "google_project_service" "alloydb_googleapis_com" {
  project = "531992108555"
  service = "alloydb.googleapis.com"
}
# terraform import google_project_service.alloydb_googleapis_com 531992108555/alloydb.googleapis.com
resource "google_project_service" "analyticshub_googleapis_com" {
  project = "531992108555"
  service = "analyticshub.googleapis.com"
}
# terraform import google_project_service.analyticshub_googleapis_com 531992108555/analyticshub.googleapis.com
resource "google_project_service" "apphub_googleapis_com" {
  project = "531992108555"
  service = "apphub.googleapis.com"
}
# terraform import google_project_service.apphub_googleapis_com 531992108555/apphub.googleapis.com
resource "google_project_service" "apptopology_googleapis_com" {
  project = "531992108555"
  service = "apptopology.googleapis.com"
}
# terraform import google_project_service.apptopology_googleapis_com 531992108555/apptopology.googleapis.com
resource "google_project_service" "appoptimize_googleapis_com" {
  project = "531992108555"
  service = "appoptimize.googleapis.com"
}
# terraform import google_project_service.appoptimize_googleapis_com 531992108555/appoptimize.googleapis.com
resource "google_project_service" "bigquerydatatransfer_googleapis_com" {
  project = "531992108555"
  service = "bigquerydatatransfer.googleapis.com"
}
# terraform import google_project_service.bigquerydatatransfer_googleapis_com 531992108555/bigquerydatatransfer.googleapis.com
resource "google_project_service" "ces_googleapis_com" {
  project = "531992108555"
  service = "ces.googleapis.com"
}
# terraform import google_project_service.ces_googleapis_com 531992108555/ces.googleapis.com
resource "google_project_service" "cloudresourcemanager_googleapis_com" {
  project = "531992108555"
  service = "cloudresourcemanager.googleapis.com"
}
# terraform import google_project_service.cloudresourcemanager_googleapis_com 531992108555/cloudresourcemanager.googleapis.com
resource "google_project_service" "bigqueryreservation_googleapis_com" {
  project = "531992108555"
  service = "bigqueryreservation.googleapis.com"
}
# terraform import google_project_service.bigqueryreservation_googleapis_com 531992108555/bigqueryreservation.googleapis.com
resource "google_project_service" "bigquerystorage_googleapis_com" {
  project = "531992108555"
  service = "bigquerystorage.googleapis.com"
}
# terraform import google_project_service.bigquerystorage_googleapis_com 531992108555/bigquerystorage.googleapis.com
resource "google_project_service" "cloudapis_googleapis_com" {
  project = "531992108555"
  service = "cloudapis.googleapis.com"
}
# terraform import google_project_service.cloudapis_googleapis_com 531992108555/cloudapis.googleapis.com
resource "google_project_service" "cloudasset_googleapis_com" {
  project = "531992108555"
  service = "cloudasset.googleapis.com"
}
# terraform import google_project_service.cloudasset_googleapis_com 531992108555/cloudasset.googleapis.com
resource "google_project_service" "cloudtrace_googleapis_com" {
  project = "531992108555"
  service = "cloudtrace.googleapis.com"
}
# terraform import google_project_service.cloudtrace_googleapis_com 531992108555/cloudtrace.googleapis.com
resource "google_project_service" "bigqueryconnection_googleapis_com" {
  project = "531992108555"
  service = "bigqueryconnection.googleapis.com"
}
# terraform import google_project_service.bigqueryconnection_googleapis_com 531992108555/bigqueryconnection.googleapis.com
resource "google_project_service" "contactcenterinsights_googleapis_com" {
  project = "531992108555"
  service = "contactcenterinsights.googleapis.com"
}
# terraform import google_project_service.contactcenterinsights_googleapis_com 531992108555/contactcenterinsights.googleapis.com
resource "google_project_service" "bigquery_googleapis_com" {
  project = "531992108555"
  service = "bigquery.googleapis.com"
}
# terraform import google_project_service.bigquery_googleapis_com 531992108555/bigquery.googleapis.com
resource "google_project_service" "artifactregistry_googleapis_com" {
  project = "531992108555"
  service = "artifactregistry.googleapis.com"
}
# terraform import google_project_service.artifactregistry_googleapis_com 531992108555/artifactregistry.googleapis.com
resource "google_project_service" "bigquerymigration_googleapis_com" {
  project = "531992108555"
  service = "bigquerymigration.googleapis.com"
}
# terraform import google_project_service.bigquerymigration_googleapis_com 531992108555/bigquerymigration.googleapis.com
resource "google_project_service" "cloudbuild_googleapis_com" {
  project = "531992108555"
  service = "cloudbuild.googleapis.com"
}
# terraform import google_project_service.cloudbuild_googleapis_com 531992108555/cloudbuild.googleapis.com
resource "google_project_service" "cloudaicompanion_googleapis_com" {
  project = "531992108555"
  service = "cloudaicompanion.googleapis.com"
}
# terraform import google_project_service.cloudaicompanion_googleapis_com 531992108555/cloudaicompanion.googleapis.com
resource "google_project_service" "containerregistry_googleapis_com" {
  project = "531992108555"
  service = "containerregistry.googleapis.com"
}
# terraform import google_project_service.containerregistry_googleapis_com 531992108555/containerregistry.googleapis.com
resource "google_project_service" "bigquerydatapolicy_googleapis_com" {
  project = "531992108555"
  service = "bigquerydatapolicy.googleapis.com"
}
# terraform import google_project_service.bigquerydatapolicy_googleapis_com 531992108555/bigquerydatapolicy.googleapis.com
resource "google_project_service" "designcenter_googleapis_com" {
  project = "531992108555"
  service = "designcenter.googleapis.com"
}
# terraform import google_project_service.designcenter_googleapis_com 531992108555/designcenter.googleapis.com
resource "google_project_service" "datastore_googleapis_com" {
  project = "531992108555"
  service = "datastore.googleapis.com"
}
# terraform import google_project_service.datastore_googleapis_com 531992108555/datastore.googleapis.com
resource "google_project_service" "servicemanagement_googleapis_com" {
  project = "531992108555"
  service = "servicemanagement.googleapis.com"
}
# terraform import google_project_service.servicemanagement_googleapis_com 531992108555/servicemanagement.googleapis.com
resource "google_project_service" "recommender_googleapis_com" {
  project = "531992108555"
  service = "recommender.googleapis.com"
}
# terraform import google_project_service.recommender_googleapis_com 531992108555/recommender.googleapis.com
resource "google_project_service" "speech_googleapis_com" {
  project = "531992108555"
  service = "speech.googleapis.com"
}
# terraform import google_project_service.speech_googleapis_com 531992108555/speech.googleapis.com
resource "google_project_service" "privilegedaccessmanager_googleapis_com" {
  project = "531992108555"
  service = "privilegedaccessmanager.googleapis.com"
}
# terraform import google_project_service.privilegedaccessmanager_googleapis_com 531992108555/privilegedaccessmanager.googleapis.com
resource "google_project_service" "logging_googleapis_com" {
  project = "531992108555"
  service = "logging.googleapis.com"
}
# terraform import google_project_service.logging_googleapis_com 531992108555/logging.googleapis.com
resource "google_project_service" "dataplex_googleapis_com" {
  project = "531992108555"
  service = "dataplex.googleapis.com"
}
# terraform import google_project_service.dataplex_googleapis_com 531992108555/dataplex.googleapis.com
resource "google_project_service" "firestore_googleapis_com" {
  project = "531992108555"
  service = "firestore.googleapis.com"
}
# terraform import google_project_service.firestore_googleapis_com 531992108555/firestore.googleapis.com
resource "google_project_service" "dataform_googleapis_com" {
  project = "531992108555"
  service = "dataform.googleapis.com"
}
# terraform import google_project_service.dataform_googleapis_com 531992108555/dataform.googleapis.com
resource "google_project_service" "firebaserules_googleapis_com" {
  project = "531992108555"
  service = "firebaserules.googleapis.com"
}
# terraform import google_project_service.firebaserules_googleapis_com 531992108555/firebaserules.googleapis.com
resource "google_project_service" "geminicloudassist_googleapis_com" {
  project = "531992108555"
  service = "geminicloudassist.googleapis.com"
}
# terraform import google_project_service.geminicloudassist_googleapis_com 531992108555/geminicloudassist.googleapis.com
resource "google_project_service" "generativelanguage_googleapis_com" {
  project = "531992108555"
  service = "generativelanguage.googleapis.com"
}
# terraform import google_project_service.generativelanguage_googleapis_com 531992108555/generativelanguage.googleapis.com
resource "google_project_service" "iap_googleapis_com" {
  project = "531992108555"
  service = "iap.googleapis.com"
}
# terraform import google_project_service.iap_googleapis_com 531992108555/iap.googleapis.com
resource "google_project_service" "iam_googleapis_com" {
  project = "531992108555"
  service = "iam.googleapis.com"
}
# terraform import google_project_service.iam_googleapis_com 531992108555/iam.googleapis.com
resource "google_project_service" "iamcredentials_googleapis_com" {
  project = "531992108555"
  service = "iamcredentials.googleapis.com"
}
# terraform import google_project_service.iamcredentials_googleapis_com 531992108555/iamcredentials.googleapis.com
resource "google_project_service" "pubsub_googleapis_com" {
  project = "531992108555"
  service = "pubsub.googleapis.com"
}
# terraform import google_project_service.pubsub_googleapis_com 531992108555/pubsub.googleapis.com
resource "google_project_service" "sql_component_googleapis_com" {
  project = "531992108555"
  service = "sql-component.googleapis.com"
}
# terraform import google_project_service.sql_component_googleapis_com 531992108555/sql-component.googleapis.com
resource "google_project_service" "run_googleapis_com" {
  project = "531992108555"
  service = "run.googleapis.com"
}
# terraform import google_project_service.run_googleapis_com 531992108555/run.googleapis.com
resource "google_project_service" "storage_api_googleapis_com" {
  project = "531992108555"
  service = "storage-api.googleapis.com"
}
# terraform import google_project_service.storage_api_googleapis_com 531992108555/storage-api.googleapis.com
resource "google_project_service" "serviceusage_googleapis_com" {
  project = "531992108555"
  service = "serviceusage.googleapis.com"
}
# terraform import google_project_service.serviceusage_googleapis_com 531992108555/serviceusage.googleapis.com
resource "google_project_service" "monitoring_googleapis_com" {
  project = "531992108555"
  service = "monitoring.googleapis.com"
}
# terraform import google_project_service.monitoring_googleapis_com 531992108555/monitoring.googleapis.com
resource "google_storage_bucket" "radiology_training_hub_media" {
  force_destroy = false
  labels = {
    managed-by-cnrm = "true"
  }
  location                 = "US-EAST1"
  name                     = "radiology-training-hub-media"
  project                  = "radiology-training-hub"
  public_access_prevention = "enforced"
  soft_delete_policy {
    retention_duration_seconds = 604800
  }
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
}
# terraform import google_storage_bucket.radiology_training_hub_media radiology-training-hub-media
resource "google_project_service" "texttospeech_googleapis_com" {
  project = "531992108555"
  service = "texttospeech.googleapis.com"
}
# terraform import google_project_service.texttospeech_googleapis_com 531992108555/texttospeech.googleapis.com
resource "google_project_service" "storage_component_googleapis_com" {
  project = "531992108555"
  service = "storage-component.googleapis.com"
}
# terraform import google_project_service.storage_component_googleapis_com 531992108555/storage-component.googleapis.com
resource "google_project_service" "storage_googleapis_com" {
  project = "531992108555"
  service = "storage.googleapis.com"
}
# terraform import google_project_service.storage_googleapis_com 531992108555/storage.googleapis.com
resource "google_storage_bucket" "run_sources_radiology_training_hub_us_east1" {
  cors {
    method = ["GET"]
    origin = ["https://*.cloud.google.com", "https://*.corp.google.com", "https://*.corp.google.com:*", "https://*.cloud.google", "https://*.byoid.goog"]
  }
  force_destroy = false
  labels = {
    managed-by-cnrm = "true"
    used-by         = "cloudrun"
  }
  location                 = "US-EAST1"
  name                     = "run-sources-radiology-training-hub-us-east1"
  project                  = "radiology-training-hub"
  public_access_prevention = "inherited"
  soft_delete_policy {
    retention_duration_seconds = 604800
  }
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
}
# terraform import google_storage_bucket.run_sources_radiology_training_hub_us_east1 run-sources-radiology-training-hub-us-east1
resource "google_project_service" "telemetry_googleapis_com" {
  project = "531992108555"
  service = "telemetry.googleapis.com"
}
# terraform import google_project_service.telemetry_googleapis_com 531992108555/telemetry.googleapis.com
