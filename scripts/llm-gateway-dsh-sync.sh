#!/usr/bin/env bash
# Re-project the gateway's visible catalog into every DSH profile that routes
# through matter-gateway. Run by the com.matter.llm-gateway-dsh-project
# LaunchAgent on a schedule, or manually after a catalog change.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE="${NODE:-$(command -v node || true)}"
DSH_HOME="${DSH_HOME:-${HOME}/.dsh}"
KEY_FILE="${MATTER_GATEWAY_KEY_FILE:-${DSH_HOME}/.credentials.yaml}"
GATEWAY_URL="${MATTER_GATEWAY_URL:-http://127.0.0.1:4320}"
PROFILES="${MATTER_GATEWAY_DSH_PROFILES:-desktop web acp staging}"
PROJECTOR="${REPO}/scripts/llm-gateway-dsh-project.ts"

if [[ -z "${NODE}" || ! -x "${NODE}" ]]; then
  echo "llm-gateway-dsh-sync: node not found; set NODE=/path/to/node" >&2
  exit 1
fi

failed=0
for profile in ${PROFILES}; do
  patch="${DSH_HOME}/profiles/${profile}/cordis.patch.yml"
  if [[ ! -f "${patch}" ]]; then
    echo "llm-gateway-dsh-sync: skip ${profile} (no ${patch})"
    continue
  fi
  if ! "${NODE}" "${PROJECTOR}" \
    --profile "${profile}" \
    --gateway "${GATEWAY_URL}" \
    --key-from "${KEY_FILE}"; then
    failed=1
  fi
done
exit "${failed}"
