#!/bin/bash
# Zostaví natívnu macOS aplikáciu (Apple Silicon aj Intel) a inštalačné DMG. Nastavenia sú v app.conf.
# Použitie:  macos/build_dmg.sh [výstupný_priečinok]     (predvolene dist/ v koreni repozitára)
# Potrebuje Xcode Command Line Tools.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(dirname "$HERE")"
. "$HERE/app.conf"
OUT="${1:-$ROOT/dist}"; mkdir -p "$OUT"
VERSION="$(cd "$ROOT" && eval "$VERSION_CMD")"
[[ "$VERSION" =~ ^[0-9]+(\.[0-9]+)*$ ]] || { echo "Neznáma verzia: '$VERSION'" >&2; exit 1; }
BUILD_NO="$(git -C "$ROOT" rev-list --count HEAD 2>/dev/null || echo 1)"
FLAGS=(); if [ -n "${SELFTEST:-}" ]; then FLAGS=(-D SELFTEST); BUNDLE_ID="$BUNDLE_ID.selftest"; fi
echo "$APP_NAME $VERSION"

# mimo iCloudu: jeho rozšírené atribúty by pokazili podpis
WORK="$(mktemp -d "${TMPDIR:-/tmp}/webapp.XXXXXX")"; trap 'rm -rf "$WORK"' EXIT
STAGE="$WORK/stage"; APP="$STAGE/$APP_NAME.app"; RES="$APP/Contents/Resources"
mkdir -p "$APP/Contents/MacOS" "$RES/web"

for arch in arm64 x86_64; do
  swiftc -O -swift-version 5 ${FLAGS[@]+"${FLAGS[@]}"} -target $arch-apple-macos12.0 "$HERE/main.swift" -o "$WORK/bin-$arch" &
  pids="${pids:-} $!"
done
for p in $pids; do wait $p; done
lipo -create "$WORK/bin-arm64" "$WORK/bin-x86_64" -output "$APP/Contents/MacOS/$EXECUTABLE"

(cd "$ROOT" && for f in "${WEB_FILES[@]}"; do rsync -aR --exclude '.*' "$f" "$RES/web/"; done)

mkdir "$WORK/icon.iconset"
swift "$HERE/make_icon.swift" "$ROOT/$ICON" "$WORK/icon.png"
for s in 16 32 128 256 512; do
  sips -z $s $s "$WORK/icon.png" --out "$WORK/icon.iconset/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$WORK/icon.png" --out "$WORK/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$WORK/icon.iconset" -o "$RES/AppIcon.icns"

PL="$APP/Contents/Info.plist"; plutil -create xml1 "$PL"
put() { plutil -insert "$1" -string "$2" "$PL"; }
put CFBundleName "$APP_NAME"; put CFBundleDisplayName "$APP_NAME"; put CFBundleExecutable "$EXECUTABLE"
put CFBundleIdentifier "$BUNDLE_ID"; put CFBundleIconFile AppIcon; put CFBundlePackageType APPL
put CFBundleInfoDictionaryVersion 6.0; put CFBundleDevelopmentRegion "$MENU_LANG"
put CFBundleShortVersionString "$VERSION"; put CFBundleVersion "$BUILD_NO"
put LSMinimumSystemVersion 12.0; put LSApplicationCategoryType "$CATEGORY"; put NSPrincipalClass NSApplication
put WebAppHome "$HOME_URL"; put WebAppLang "$MENU_LANG"; put WebAppWidth "$WIDTH"; put WebAppHeight "$HEIGHT"; put WebAppDocuments "${DOCUMENTS:-no}"
plutil -insert NSHighResolutionCapable -bool YES "$PL"
if [ -f "$HERE/documents.json" ]; then
  for key in CFBundleDocumentTypes UTExportedTypeDeclarations; do
    plutil -insert $key -json "$(plutil -extract $key json -o - "$HERE/documents.json")" "$PL"
  done
fi
printf 'APPL????' > "$APP/Contents/PkgInfo"
xattr -cr "$APP"; codesign --force --sign - --timestamp=none "$APP"; codesign --verify --strict "$APP"

if [ -n "${SELFTEST:-}" ]; then ditto "$APP" "$OUT/$APP_NAME.app"; echo "Test: $OUT/$APP_NAME.app"; exit; fi

ln -s /Applications "$STAGE/Applications"
for f in README.txt PRECITAJ_MA.txt; do sed -e "s|@NAME@|$APP_NAME|g" -e "s|@HOME@|$HOME_URL|g" "$HERE/$f" > "$STAGE/$f"; done
DMG="$OUT/$DMG_NAME-$VERSION.dmg"; rm -f "$DMG"
for i in 1 2 3 4 5; do   # hdiutil občas hlási „Resource busy“
  hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG" >/dev/null && break
  [ $i = 5 ] && exit 1; sleep 2
done
echo "Hotovo: $DMG"
