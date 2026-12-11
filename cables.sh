#!/bin/bash
# starts cables electron from this repo, restarts it when "Restart" was chosen after code changes
cd "$(dirname "$0")" || exit 1
while true; do
    rm -f .restart
    ./node_modules/electron/dist/electron "$@" .
    [ -f .restart ] || break
done
