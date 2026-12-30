#!/bin/sh
# Runs one factory command against the code baked into the image (rebuild the
# image to analyse a newer commit - see docs/software-factory/OPERATIONS.md).
# The container holds NO application credentials (the factory refuses to
# start if it finds any) and never deploys.
set -eu
cd /opt/factory/software-factory
exec npx tsx src/cli.ts "$@"
