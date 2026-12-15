#!/usr/bin/env bash
# Builds the all-in-one GameBridge app (server + host + web client [+ Android APK]).
#   ./build-allinone.sh                 -> bin/GameBridge.exe (Windows x64)
#   GOOS=linux ./build-allinone.sh      -> bin/gamebridge (for testing)
set -euo pipefail
cd "$(dirname "$0")"
ROOT=..
(cd "$ROOT/client" && npm run build >/dev/null)
rm -rf cmd/gamebridge/web/* && cp -r "$ROOT/client/dist/." cmd/gamebridge/web/ && rm -f cmd/gamebridge/web/*.map
rm -f cmd/gamebridge/dl/*.apk
if [ -f "$ROOT/android/build/GameBridge.apk" ]; then cp "$ROOT/android/build/GameBridge.apk" cmd/gamebridge/dl/; fi
export GOOS="${GOOS:-windows}" GOARCH="${GOARCH:-amd64}" CGO_ENABLED=0
out=bin/gamebridge; [ "$GOOS" = windows ] && out=bin/GameBridge.exe
mkdir -p bin
go build -trimpath -ldflags "-s -w" -o "$out" ./cmd/gamebridge
echo "$out"
