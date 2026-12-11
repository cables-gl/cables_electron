#!/bin/bash
# starts cables electron from this repo (doubleclick or "npm run start"), restarts it when "Restart" was chosen after code changes
# "open" makes Electron.app the responsible app, so macos asks for permissions (camera, microphone, ...) for electron instead of the terminal
cd "$(dirname "$0")" || exit 1
DIR="$PWD"
while true; do
    rm -f "$DIR/.restart"
    open -n -W --stdout "$(tty)" --stderr "$(tty)" -a "$DIR/node_modules/electron/dist/Electron.app" --args "$@" "$DIR"
    [ -f "$DIR/.restart" ] || break
done
