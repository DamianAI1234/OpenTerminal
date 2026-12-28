#!/usr/bin/env bash
# OpenTerminal macOS One-Line Installer (Apple Silicon)
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/DamianAI1234/OpenTerminal/main/scripts/install-mac.sh | bash
# Optional pinned version:
#   curl -fsSL https://raw.githubusercontent.com/DamianAI1234/OpenTerminal/main/scripts/install-mac.sh | bash -s -- v2.19.1

set -euo pipefail

REPO="DamianAI1234/OpenTerminal"
VERSION_TAG="${1:-latest}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: This installer is for macOS only."
  exit 1
fi

ARCH="$(uname -m)"
if [[ "$ARCH" != "arm64" ]]; then
  echo "Error: OpenTerminal currently targets Apple Silicon Macs (arm64); detected '$ARCH'."
  exit 1
fi

if [[ "$VERSION_TAG" == "latest" ]]; then
  DMG_URL="https://github.com/${REPO}/releases/latest/download/OpenTerminal-arm64.dmg"
  LABEL="latest release"
else
  [[ "$VERSION_TAG" != v* ]] && VERSION_TAG="v${VERSION_TAG}"
  DMG_URL="https://github.com/${REPO}/releases/download/${VERSION_TAG}/OpenTerminal-arm64.dmg"
  LABEL="${VERSION_TAG}"
fi

# Choose writable Applications directory (prefers /Applications; falls back to ~/Applications)
if [[ -w "/Applications" ]]; then
  APP_DIR="/Applications"
else
  APP_DIR="${HOME}/Applications"
  mkdir -p "$APP_DIR"
fi

TARGET_APP="${APP_DIR}/OpenTerminal.app"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/openterminal-install.XXXXXX")"
DMG_PATH="${TMP_ROOT}/OpenTerminal-arm64.dmg"
MOUNT_DIR="${TMP_ROOT}/mount"
STAGE_ROOT="${APP_DIR}/.openterminal-stage-$$.noindex"

cleanup() {
  if [[ -d "$MOUNT_DIR" ]]; then
    /usr/bin/hdiutil detach "$MOUNT_DIR" -quiet -force >/dev/null 2>&1 || true
  fi
  /bin/rm -rf "$TMP_ROOT" "$STAGE_ROOT" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo ""
echo "  OpenTerminal Installer (${LABEL})"
echo "  -----------------------------------------"
echo "  Downloading OpenTerminal-arm64.dmg..."
echo ""

/usr/bin/curl -fL --progress-bar "$DMG_URL" -o "$DMG_PATH"

FILE_SIZE="$(stat -f%z "$DMG_PATH" 2>/dev/null || echo 0)"
if [[ "$FILE_SIZE" -lt 52428800 ]]; then
  echo "Error: Downloaded file looks incomplete (${FILE_SIZE} bytes). Aborting."
  exit 1
fi

echo ""
echo "  Mounting disk image..."
mkdir -p "$MOUNT_DIR"
/usr/bin/hdiutil attach "$DMG_PATH" -nobrowse -readonly -quiet -mountpoint "$MOUNT_DIR"

SRC_APP="${MOUNT_DIR}/OpenTerminal.app"
if [[ ! -x "${SRC_APP}/Contents/MacOS/OpenTerminal" ]]; then
  echo "Error: Mounted DMG did not contain a valid OpenTerminal.app bundle."
  exit 1
fi

# Quit any running instance cleanly before replacing
if pgrep -x "OpenTerminal" >/dev/null 2>&1; then
  echo "  Closing running OpenTerminal..."
  /usr/bin/osascript -e 'tell application "OpenTerminal" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    pgrep -x "OpenTerminal" >/dev/null 2>&1 || break
    sleep 0.25
  done
fi

echo "  Installing to ${TARGET_APP}..."
# Stage in hidden .noindex directory so macOS Spotlight never indexes Helper apps
mkdir -p "$STAGE_ROOT"
/usr/bin/touch "${STAGE_ROOT}/.metadata_never_index"
/usr/bin/ditto "$SRC_APP" "${STAGE_ROOT}/OpenTerminal.app"

if [[ -d "$TARGET_APP" ]]; then
  /bin/mv "$TARGET_APP" "${STAGE_ROOT}/OpenTerminal-backup.app"
fi
/bin/mv "${STAGE_ROOT}/OpenTerminal.app" "$TARGET_APP"
/bin/rm -rf "$STAGE_ROOT"

# Clear any extended attributes so macOS opens cleanly on first launch
/usr/bin/xattr -cr "$TARGET_APP" >/dev/null 2>&1 || true
/usr/bin/touch "$TARGET_APP" >/dev/null 2>&1 || true

/usr/bin/hdiutil detach "$MOUNT_DIR" -quiet -force >/dev/null 2>&1 || true

INSTALLED_VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "${TARGET_APP}/Contents/Info.plist" 2>/dev/null || echo 'installed')"

echo ""
echo "  Installed OpenTerminal v${INSTALLED_VER} -> ${TARGET_APP}"
echo "  Launching OpenTerminal..."
echo ""

/usr/bin/open "$TARGET_APP"
