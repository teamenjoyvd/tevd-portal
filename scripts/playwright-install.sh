#!/usr/bin/env bash
# 2612-DEV-966: installs Playwright's Chromium and its system packages, retrying
# when the Ubuntu package mirrors time out (apt exit 100). Without a browser
# every spec fails, so a transient mirror outage used to block auto-merge.
# Fails after the last attempt.
set -u
attempts=3
for i in $(seq 1 "$attempts"); do
  if npx playwright install --with-deps chromium; then
    exit 0
  fi
  if [ "$i" -lt "$attempts" ]; then
    echo "::warning::Playwright install attempt $i of $attempts failed; retrying in $((i * 30))s"
    sleep $((i * 30))
  fi
done
echo "::error::Playwright install failed after $attempts attempts"
exit 1
