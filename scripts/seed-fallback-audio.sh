#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <fallback-mp3-file> <audio-bucket-name>" >&2
  exit 2
fi

source_mp3="$1"
bucket_name="$2"
if [[ ! -f "$source_mp3" ]]; then
  echo "Fallback MP3 not found: $source_mp3" >&2
  exit 2
fi

aws s3 cp "$source_mp3" "s3://${bucket_name}/briefs/pickup-brief-fallback.mp3" \
  --region "${AWS_REGION:-ap-south-1}" \
  --content-type "audio/mpeg" \
  --cache-control "private, max-age=900"
