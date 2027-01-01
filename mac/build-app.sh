#!/bin/zsh
# Arma «Consolas de Claude.app» en ~/Applications y deja un alias en el Escritorio.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(dirname "$HERE")"
command -v swiftc >/dev/null || { echo "Falta swiftc: instala las herramientas de Apple con  xcode-select --install"; exit 1; }
[ -d "$REPO/node_modules" ] || { echo "Ejecuta antes  npm install  en $REPO"; exit 1; }
# Nombre según el idioma del sistema; si ya la tenías instalada, conserva el suyo.
NAME="Claude Consoles"
if [ -d "$HOME/Applications/Consolas de Claude.app" ] || defaults read -g AppleLanguages 2>/dev/null | sed -n 2p | grep -q '"*es'; then NAME="Consolas de Claude"; fi
APP="$HOME/Applications/$NAME.app"
mkdir -p "$HOME/Applications"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O -o "$APP/Contents/MacOS/consolas" "$HERE/ConsolasApp.swift" -framework Cocoa -framework WebKit -framework UserNotifications
chmod +x "$APP/Contents/MacOS/consolas"
cp "$HERE/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
cat > "$APP/Contents/Info.plist" << PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>io.github.molchu.claude-consoles</string>
  <key>CFBundleVersion</key><string>1.1.1</string>
  <key>CFBundleShortVersionString</key><string>1.1.1</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>consolas</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
PLIST
/usr/bin/plutil -insert ConsolasHome -string "$REPO" "$APP/Contents/Info.plist"
codesign --force --deep -s - "$APP" 2>/dev/null || true
touch "$APP"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" 2>/dev/null || true
# Alias en el Escritorio (sin reemplazar nada que no sea un enlace anterior)
LINK="$HOME/Desktop/$NAME.app"
if [ -L "$LINK" ] || [ ! -e "$LINK" ]; then ln -sfn "$APP" "$LINK"; fi
echo "App lista: $APP"
