#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# Radiology Enterprise Training Hub — Cross-Org Data & Media Migration Script
#
# Because radiology-training-hub (nycancer.com org) and radmanagement-prod
# (radmgmt.org org) are in separate GCP organizations with Domain Restricted
# Sharing, run in two clean steps:
#
#   Step 1 (in radiology-training-hub Cloud Shell):
#     ./scripts/migrate-data.sh export
#     -> Creates ~/radtraining-migration-bundle.tar.gz containing:
#        - Full Cloud Firestore export (courses, taxonomy, pathways, exams,
#          assignments, users, DOPS evaluations, simulator scenarios)
#        - All media files from gs://radiology-training-hub-media
#
#   Step 2 (in radmanagement-prod Cloud Shell, after uploading the tarball):
#     ./scripts/migrate-data.sh import ~/radtraining-migration-bundle.tar.gz
#     -> Imports Firestore into radmanagement-prod and uploads all media files
#        to gs://radmanagement-prod-radtraining-media
# ============================================================================

MODE="${1:-}"
OLD_PROJECT="${OLD_PROJECT:-radiology-training-hub}"
NEW_PROJECT="${NEW_PROJECT:-radmanagement-prod}"
OLD_MEDIA_BUCKET="${OLD_MEDIA_BUCKET:-radiology-training-hub-media}"
NEW_MEDIA_BUCKET="${NEW_MEDIA_BUCKET:-radmanagement-prod-radtraining-media}"
NEW_STAGING_BUCKET="${NEW_STAGING_BUCKET:-radmanagement-prod-radtraining-migration}"

case "$MODE" in
  export)
    STAMP="$(date +%Y%m%d-%H%M%S)"
    WORK_DIR="/tmp/radtraining-export-${STAMP}"
    FS_PREFIX="_firestore_migration_${STAMP}"
    BUNDLE="${HOME}/radtraining-migration-bundle.tar.gz"

    mkdir -p "${WORK_DIR}/firestore" "${WORK_DIR}/media"

    echo "==> [1/3] Exporting Cloud Firestore from ${OLD_PROJECT}..."
    gcloud firestore export "gs://${OLD_MEDIA_BUCKET}/${FS_PREFIX}" \
      --project="${OLD_PROJECT}"

    echo "==> [2/3] Downloading Firestore export and media files from gs://${OLD_MEDIA_BUCKET}..."
    gcloud storage cp -r "gs://${OLD_MEDIA_BUCKET}/${FS_PREFIX}/*" "${WORK_DIR}/firestore/"
    gcloud storage rsync --recursive --exclude="^${FS_PREFIX}/.*" "gs://${OLD_MEDIA_BUCKET}" "${WORK_DIR}/media"

    echo "==> [3/3] Creating migration bundle at ${BUNDLE}..."
    tar -czf "${BUNDLE}" -C "${WORK_DIR}" firestore media
    rm -rf "${WORK_DIR}"

    echo ""
    echo "DONE! Bundle created: ${BUNDLE}"
    ls -lh "${BUNDLE}"
    echo "Download it from Cloud Shell (More -> Download -> ${BUNDLE}), then either:"
    echo "  - Upload to radmanagement-prod Cloud Shell and run: ./scripts/migrate-data.sh import radtraining-migration-bundle.tar.gz"
    echo "  - Or attach it in Antigravity chat to import automatically into radmanagement-prod."
    ;;

  import)
    BUNDLE="${2:-${HOME}/radtraining-migration-bundle.tar.gz}"
    if [ ! -f "${BUNDLE}" ]; then
      echo "ERROR: Bundle not found at ${BUNDLE}" >&2
      exit 1
    fi
    STAMP="$(date +%Y%m%d-%H%M%S)"
    WORK_DIR="/tmp/radtraining-import-${STAMP}"
    FS_PREFIX="firestore-import-${STAMP}"
    mkdir -p "${WORK_DIR}"

    echo "==> [1/3] Extracting ${BUNDLE}..."
    tar -xzf "${BUNDLE}" -C "${WORK_DIR}"

    echo "==> [2/3] Uploading Firestore export to gs://${NEW_STAGING_BUCKET}/${FS_PREFIX} and importing into ${NEW_PROJECT}..."
    gcloud storage cp -r "${WORK_DIR}/firestore/*" "gs://${NEW_STAGING_BUCKET}/${FS_PREFIX}/"
    gcloud firestore import "gs://${NEW_STAGING_BUCKET}/${FS_PREFIX}" \
      --project="${NEW_PROJECT}"

    echo "==> [3/3] Syncing media assets to gs://${NEW_MEDIA_BUCKET}..."
    if [ -d "${WORK_DIR}/media" ] && [ "$(ls -A "${WORK_DIR}/media" 2>/dev/null)" ]; then
      gcloud storage rsync --recursive "${WORK_DIR}/media" "gs://${NEW_MEDIA_BUCKET}"
    else
      echo "No media files found in bundle (skipping media rsync)."
    fi

    rm -rf "${WORK_DIR}"
    echo ""
    echo "DONE! Existing courses, users, assessments, simulator scenarios, and media are now live in ${NEW_PROJECT}."
    ;;

  *)
    echo "Usage:"
    echo "  $0 export                         # Run in radiology-training-hub Cloud Shell"
    echo "  $0 import <bundle.tar.gz>         # Run in radmanagement-prod Cloud Shell"
    exit 1
    ;;
esac
