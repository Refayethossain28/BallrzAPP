#!/usr/bin/env bash
# Deploy Fixr to Google Cloud Run. Run from Google Cloud Shell:
#   gcloud config set project YOUR_PROJECT_ID
#   bash fixr/app/deploy-cloudrun.sh
# Safe to re-run: existing secrets are kept, and the app is redeployed.
set -euo pipefail
cd "$(dirname "$0")"

SERVICE=fixr
REGION="${REGION:-us-east4}"   # N. Virginia, next to Neon's AWS US East region
PROJECT="$(gcloud config get-value project 2>/dev/null)"
if [ -z "$PROJECT" ] || [ "$PROJECT" = "(unset)" ]; then
  echo "Set a project first: gcloud config set project YOUR_PROJECT_ID" >&2; exit 1
fi
SA="fixr-run@${PROJECT}.iam.gserviceaccount.com"

read -r -p "Deploy Fixr to project '$PROJECT' in $REGION? [y/N] " yes
[ "$yes" = y ] || [ "$yes" = Y ] || exit 1

gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com

has_secret() { gcloud secrets describe "$1" >/dev/null 2>&1; }

if ! has_secret fixr-database-url; then
  read -r -s -p "Paste your Neon connection string (it stays hidden), then Enter: " DB_URL; echo
  case "$DB_URL" in
    postgres://*|postgresql://*) ;;
    *) echo "That should start with postgresql://" >&2; exit 1 ;;
  esac
  printf %s "$DB_URL" | gcloud secrets create fixr-database-url --replication-policy=automatic --data-file=-
fi
if ! has_secret fixr-operator-key; then
  printf %s "$(openssl rand -hex 16)" | gcloud secrets create fixr-operator-key --replication-policy=automatic --data-file=-
fi

# Fixr runs as its own account that can read these two secrets and nothing else.
if ! gcloud iam service-accounts describe "$SA" >/dev/null 2>&1; then
  gcloud iam service-accounts create fixr-run --display-name="Fixr on Cloud Run"
  sleep 10   # new accounts take a moment to become usable
fi
for s in fixr-database-url fixr-operator-key; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA" \
    --role=roles/secretmanager.secretAccessor >/dev/null
done

# One instance only: live updates are held in memory. The hour-long timeout
# keeps live-update connections open.
gcloud run deploy "$SERVICE" --source . --region "$REGION" --service-account "$SA" \
  --allow-unauthenticated --min-instances 0 --max-instances 1 --concurrency 250 \
  --cpu 1 --memory 512Mi --timeout 3600 \
  --update-secrets "DATABASE_URL=fixr-database-url:latest,OPERATOR_KEY=fixr-operator-key:latest"

URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')"
echo; echo "Health: $(curl -fsS "$URL/api/health")"
echo "Passengers: $URL/client/"
echo "Console:    $URL/app/"
echo "To see your console key:"
echo "  gcloud secrets versions access latest --secret=fixr-operator-key"
