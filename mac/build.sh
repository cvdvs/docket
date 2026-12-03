#!/bin/sh
# ============================================================
# Builds "Docket.app" and installs it to /Applications.
#
#   ./build.sh                build + install
#   ./build.sh --no-install   build into ./build only
#
# Needs only the Command Line Tools (clang). No Xcode, no Swift.
# Change the icon in icon.py, run it, then run this.
#
# Settings, from the environment or from ../local/mac.env:
#   DOCKET_LABEL       the LaunchAgent the app wakes   (default local.docket)
#   DOCKET_PORT        the port Docket runs on         (default 4890)
#   DOCKET_BUNDLE_ID   the app's bundle id             (default local.docket.app)
# ============================================================
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -f "$HERE/../local/mac.env" ] && . "$HERE/../local/mac.env"
BUILD="$HERE/build"
APP="$BUILD/Docket.app"
DEST="/Applications/Docket.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

echo "→ compiling"
clang -fobjc-arc -fmodules -O2 \
  -mmacosx-version-min=12.0 \
  -framework Cocoa -framework WebKit \
  -o "$APP/Contents/MacOS/Docket" \
  "$HERE/main.m"

echo "→ bundling"
cp "$HERE/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
cp "$HERE/Info.plist"   "$APP/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string "${DOCKET_BUNDLE_ID:-local.docket.app}" "$APP/Contents/Info.plist"
plutil -replace DocketAgent -string "${DOCKET_LABEL:-local.docket}" "$APP/Contents/Info.plist"
plutil -replace DocketPort -string "${DOCKET_PORT:-4890}" "$APP/Contents/Info.plist"
printf 'APPL????' > "$APP/Contents/PkgInfo"

# Ad-hoc signature: unsigned bundles won't launch on Apple silicon.
echo "→ signing (ad-hoc)"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP" && echo "  signature ok"

if [ "$1" = "--no-install" ]; then
  echo "✓ built at $APP"
  exit 0
fi

if pgrep -x Docket >/dev/null; then
  echo "! Docket is running. Quit it first, then run this again."
  exit 1
fi

echo "→ installing to $DEST"
rm -rf "$DEST"
ditto "$APP" "$DEST"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST" 2>/dev/null || true
touch "$DEST"
echo "✓ installed: open Docket from Applications or Spotlight"
