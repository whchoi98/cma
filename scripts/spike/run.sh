#!/usr/bin/env bash
# Runs one verification script with the stack outputs it needs in the environment.
#   scripts/spike/run.sh 02-models.mjs [args]
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck disable=SC1091
. "$here/../deploy.sh"
load_env

export_cma_env

script=$1
shift
exec node "$here/$script" "$@"
