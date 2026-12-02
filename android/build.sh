#!/usr/bin/env bash
# Builds build/GameBridge.apk without Gradle: aapt2 -> javac -> d8 -> zipalign -> apksigner.
# Needs ANDROID_HOME (default /opt/android-sdk) with build-tools 34 and platforms;android-34, plus a JDK.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-/opt/android-sdk}"
BT="$SDK/build-tools/${BUILD_TOOLS:-35.0.0}"
JAR="$SDK/platforms/android-34/android.jar"
B=build
rm -rf "$B" && mkdir -p "$B"/{gen,classes,assets,dex}

# The app UI comes from the PC; the APK only bundles the PC picker page and the icon.
cp -r assets/. "$B/assets/"
mkdir -p "$B/assets/web" && cp ../client/public/icon.svg "$B/assets/web/icon.svg"

"$BT/aapt2" compile --dir res -o "$B/res.zip"
"$BT/aapt2" link -o "$B/unsigned.apk" -I "$JAR" --manifest AndroidManifest.xml -A "$B/assets" \
  --java "$B/gen" --min-sdk-version 24 --target-sdk-version 34 "$B/res.zip"
javac -source 8 -target 8 -nowarn -Xlint:-options -encoding UTF-8 -classpath "$JAR" -d "$B/classes" \
  $(find src "$B/gen" -name '*.java')
"$BT/d8" --release --min-api 24 --lib "$JAR" --output "$B/dex" $(find "$B/classes" -name '*.class')
(cd "$B/dex" && zip -q ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 "$B/unsigned.apk" "$B/aligned.apk"

KS="${GAMEBRIDGE_KEYSTORE:-$HOME/.android/gamebridge.keystore}"
if [ ! -f "$KS" ]; then
  mkdir -p "$(dirname "$KS")"
  keytool -genkeypair -keystore "$KS" -storepass gamebridge -keypass gamebridge -alias gamebridge \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=GameBridge" >/dev/null 2>&1
fi
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:gamebridge --key-pass pass:gamebridge --ks-key-alias gamebridge \
  --out "$B/GameBridge.apk" "$B/aligned.apk"
"$BT/apksigner" verify "$B/GameBridge.apk"
echo "$B/GameBridge.apk"
