#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# Radiology Enterprise Training Hub — Data & Media Migration Script
# Migrates Cloud Firestore (courses, taxonomy, pathways, exams, users, DOPS,
# simulator scenarios) and GCS media assets from the legacy project
# (radiology-training-hub) to radmanagement-prod.
#
# Run this from Google Cloud Shell authenticated as an account with access
# to radiology-training-hub (export) and radmanagement-prod (import).
# ============================================================================

OLD_PROJECT="${OLD_PROJECT:-radiology-training-hub}"
NEW_PROJECT="${NEW_PROJECT:-radmanagement-prod}"
OLD_MEDIA_BUCKET="${OLD_MEDIA_BUCKET:-radiology-training-hub-media}"
NEW_MEDIA_BUCKET="${NEW_MEDIA_BUCKET:-radmanagement-prod-radtraining-media}"
TRANSFER_BUCKET="${TRANSFER_BUCKET:-radmanagement-prod-radtraining-migration}"
EXPORT_PREFIX="firestore-export-$(date +%Y%m%d-%H%M%S)"

echo "==> Step 1: Exporting Cloud Firestore from ${OLD_PROJECT} to gs://${TRANSFER_BUCKET}/${EXPORT_PREFIX}"
gcloud firestore export "gs://${TRANSFER_BUCKET}/${EXPORT_PREFIX}" \
  --project="${OLD_PROJECT}"

echo "==> Step 2: Importing Cloud Firestore into ${NEW_PROJECT}"
gcloud firestore import "gs://${TRANSFER_BUCKET}/${EXPORT_PREFIX}" \
  --project="${NEW_PROJECT}"

echo "==> Step 3: Syncing media files from gs://${OLD_MEDIA_BUCKET} to gs://${NEW_MEDIA_BUCKET}"
gcloud storage rsync --recursive \
  "gs://${OLD_MEDIA_BUCKET}" \
  "gs://${NEW_MEDIA_BUCKET}"

echo "==> Migration complete! Existing courses, users, assessments, simulator scenarios, and media are now in ${NEW_PROJECT}."
