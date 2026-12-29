#!/usr/bin/env bash
set -euo pipefail

# Build AH.PROFIT Android APK (com.ahtraders.ahtrading)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v java >/dev/null 2>&1; then
  echo "Java JDK 17+ is required to compile AH.PROFIT.apk locally."
  echo "Tip: Open this /android-apk folder in Android Studio -> Build -> Build APK(s),"
  echo "or push to GitHub to run .github/workflows/build-android-apk.yml and download AH.PROFIT.apk."
  exit 1
fi

GRADLE_CMD=""
if [ -x "./gradlew" ]; then
  GRADLE_CMD="./gradlew"
elif command -v gradle >/dev/null 2>&1; then
  GRADLE_CMD="gradle"
else
  echo "Gradle not found. Install Gradle 8.9+ or open /android-apk in Android Studio."
  exit 1
fi

MODE="${1:-release}"
if [ "$MODE" = "debug" ]; then
  "$GRADLE_CMD" assembleDebug
  OUT_APK="app/build/outputs/apk/debug/AH.PROFIT-debug.apk"
else
  "$GRADLE_CMD" assembleRelease
  OUT_APK="app/build/outputs/apk/release/AH.PROFIT.apk"
fi

if [ -f "$OUT_APK" ]; then
  cp "$OUT_APK" "$SCRIPT_DIR/AH.PROFIT.apk"
  echo "APK generated at: $SCRIPT_DIR/AH.PROFIT.apk ($OUT_APK)"
fi
