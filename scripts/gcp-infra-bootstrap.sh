#!/usr/bin/env bash
set -euo pipefail

# Permanent GCP Infrastructure Lock for IWG Voice VM (instance-20261112-182829)
export VM_PROJECT="${VM_PROJECT:-gen-lang-client-0066265560}"
export VM_ZONE="${VM_ZONE:-us-central1-c}"
export VM_NAME="${VM_NAME:-instance-20261112-182829}"

gcloud config set project "$VM_PROJECT" --quiet
gcloud config set compute/zone "$VM_ZONE" --quiet

# Enable Compute Engine & Identity-Aware Proxy (IAP) APIs
gcloud services enable iap.googleapis.com compute.googleapis.com --project="$VM_PROJECT" --quiet

# Idempotently ensure HTTP/HTTPS (80, 443) ingress firewall rule exists
if ! gcloud compute firewall-rules describe allow-iwg-https --project="$VM_PROJECT" >/dev/null 2>&1; then
  gcloud compute firewall-rules create allow-iwg-https \
    --project="$VM_PROJECT" \
    --direction=INGRESS \
    --action=ALLOW \
    --rules=tcp:80,tcp:443 \
    --source-ranges=0.0.0.0/0 \
    --quiet
fi

# Idempotently ensure IAP SSH (35.235.240.0/20 -> tcp:22) ingress firewall rule exists
if ! gcloud compute firewall-rules describe allow-ssh-ingress-from-iap --project="$VM_PROJECT" >/dev/null 2>&1; then
  gcloud compute firewall-rules create allow-ssh-ingress-from-iap \
    --project="$VM_PROJECT" \
    --direction=INGRESS \
    --action=ALLOW \
    --rules=tcp:22 \
    --source-ranges=35.235.240.0/20 \
    --quiet
fi

# Lock VM scheduling so it never stays terminated
gcloud compute instances set-scheduling "$VM_NAME" \
  --project="$VM_PROJECT" \
  --zone="$VM_ZONE" \
  --restart-on-failure \
  --maintenance-policy=MIGRATE \
  --quiet

echo "[gcp-infra-bootstrap] Verified APIs, firewall rules, and VM scheduling on $VM_PROJECT."
