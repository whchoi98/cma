#!/usr/bin/env bash
# Builds the CMA Desk tool runner image.
#
#   runner/build.sh <repository-uri> [--push]
#
# 1. downloads the AWS tool runner bundle to runner/.bundle/ (never committed: it is provided
#    under the AWS Intellectual Property License, for use with Claude Managed Agents only)
# 2. stages runner/.build/ the way the bundle's README describes for the S3-mount image
# 3. builds the AWS image as cma-desk-runner-base, then this directory's Dockerfile on top
# 4. with --push, signs in to ECR and pushes
#
# The tag is a hash of the files the image is built from, so the same inputs give the same tag
# and the repository's immutable tags are never overwritten.
# Progress goes to stderr. The last line of stdout is the image URI.
set -euo pipefail

BUNDLE_URL="https://docs.aws.amazon.com/bedrock/latest/userguide/samples/claude-managed-agents-tool-runner.zip"
BUILDER="default"   # the docker driver: the second build reads the first build's local image

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
bundle="$here/.bundle"
build="$here/.build"

repository=${1:-}
push=0
[ "${2:-}" = "--push" ] && push=1
if [ -z "$repository" ]; then
  echo "usage: $0 <repository-uri> [--push]" >&2
  exit 2
fi
log() { echo "build: $*" >&2; }

# 1. the bundle
mkdir -p "$bundle"
if [ ! -f "$bundle/tool-runner/image/Dockerfile.s3-mounts" ]; then
  log "downloading the AWS tool runner bundle"
  curl -fsSL --retry 3 -o "$bundle/tool-runner.zip" "$BUNDLE_URL"
  (cd "$bundle" && unzip -q -o tool-runner.zip)
fi
src="$bundle/tool-runner"
binary="$src/bin/cma-tool-runner-linux-arm64"
want=$(awk '$2 == "cma-tool-runner-linux-arm64" && length($1) == 64 { print $1 }' "$src/bin/BUILD-INFO")
have=$(sha256sum "$binary" | cut -d' ' -f1)
if [ -z "$want" ] || [ "$want" != "$have" ]; then
  log "the tool runner binary does not match the SHA-256 in BUILD-INFO"
  exit 1
fi

# 2. the build directory of the AWS image
rm -rf "$build"
mkdir -p "$build/workspace"
cp "$src/image/Dockerfile.s3-mounts" "$build/Dockerfile"
cp "$src/LICENSE" "$src/NOTICE" "$src/THIRD-PARTY-NOTICES" "$build/"
cp "$binary" "$build/cma-tool-runner"
CMA_IMAGE_CACHE="$bundle/cache" python3 -I "$src/image/stage-mountpoint.py" "$build"

# the tag: a hash of everything the image is built from
tag=$(cat "$build/Dockerfile" "$build/cma-tool-runner" "$src/image/stage-mountpoint.py" \
          "$here/Dockerfile" "$here/matplotlibrc" "$here"/fonts/* | sha256sum | cut -c1-12)
image="$repository:$tag"

# 3. the two builds
log "building the AWS tool runner image"
docker buildx build --builder "$BUILDER" --pull --platform linux/arm64 --load -t cma-desk-runner-base "$build" >&2
log "building $tag"
docker buildx build --builder "$BUILDER" --platform linux/arm64 --load --build-arg BASE=cma-desk-runner-base -t "$image" "$here" >&2

# 4. push
if [ "$push" = 1 ]; then
  registry=${repository%%/*}
  region=$(echo "$registry" | cut -d. -f4)
  name=${repository#*/}
  if aws ecr describe-images --region "$region" --repository-name "$name" --image-ids "imageTag=$tag" >/dev/null 2>&1; then
    log "tag $tag is already in the repository; not pushing again"
  else
    aws ecr get-login-password --region "$region" | docker login --username AWS --password-stdin "$registry" >&2
    docker push "$image" >&2
  fi
fi

echo "$image"
