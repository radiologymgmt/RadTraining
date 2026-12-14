# Radiology Enterprise Training Hub

**Organization:** Radiology Management LLC  
**Production Domain:** `https://radtraining.org`  
**GCP Project:** `radmanagement-prod` (`us-east1`)  
**Cloud Run Service:** `radtraining-hub`

## Overview
Unified Cloud Run enterprise training platform consolidating:
- Knowledge Taxonomy & SOP Governance (`/`)
- Training Pathways & Accredited Competency Assessments
- Interactive Clinical Sandbox Studio (`/simulator`)
- Native In-Browser Media Capture Studio with Cloud TTS & Private GCS Media Streaming
- App-Level Session Sign-In (`/login`) with Email/Password, Admin-Issued Invite Codes, and optional Google OAuth SSO
- Interactive `CyberBrainLogo` Canvas Emblem (`app/components/CyberBrainLogo.tsx` and `app/public/assets/cyber-brain-logo.js`)

## Repository Layout
- `app/` — Node.js 20 Express server, Dockerfile, interactive `CyberBrainLogo`, and static web UI
- `main.tf` — Original GCP infrastructure export from `radiology-training-hub`
- `scripts/migrate-data.sh` — Firestore + GCS media migration script (`radiology-training-hub` -> `radmanagement-prod`)

## Deploy to Cloud Run (`radmanagement-prod`)
```bash
gcloud builds submit ./app \
  --project=radmanagement-prod \
  --tag=us-east1-docker.pkg.dev/radmanagement-prod/radtraining-hub/radtraining-hub:latest

gcloud run deploy radtraining-hub \
  --project=radmanagement-prod \
  --region=us-east1 \
  --image=us-east1-docker.pkg.dev/radmanagement-prod/radtraining-hub/radtraining-hub:latest \
  --allow-unauthenticated
```
