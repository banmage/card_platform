#!/usr/bin/env bash
# Install Playwright's Linux browser dependencies without root.
#
# Playwright normally asks for `npx playwright install-deps`, which needs sudo.
# On a machine where the user cannot install system packages, this script
# downloads the missing Debian/Ubuntu packages and extracts them into a
# per-user prefix. `apps/web/playwright.config.ts` automatically points
# LD_LIBRARY_PATH at that prefix when it exists.
#
# Usage:
#   scripts/setup-playwright-deps.sh
#   PLAYWRIGHT_DEPS_DIR=/opt/pw-deps scripts/setup-playwright-deps.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${PLAYWRIGHT_DEPS_DIR:-$HOME/.local/share/card-platform/playwright-deps}"

if ! command -v apt-get >/dev/null 2>&1 || ! command -v dpkg-deb >/dev/null 2>&1; then
  echo "This helper only supports Debian/Ubuntu. Install Chromium dependencies with your package manager." >&2
  exit 1
fi

if [ -f "$TARGET/usr/lib/x86_64-linux-gnu/libnspr4.so" ]; then
  echo "Playwright dependencies already present in $TARGET"
  exit 0
fi

if ldconfig -p 2>/dev/null | grep -q 'libnspr4\.so'; then
  echo "System libnspr4 is already available; no local bundle is needed."
  exit 0
fi

echo "Resolving missing Playwright browser dependencies..."
mapfile -t packages < <(
  cd "$ROOT/apps/web"
  npx playwright install-deps --dry-run chromium 2>/dev/null |
    awk '
      /Missing system dependencies/ { found = 1; next }
      found && /^  / { sub(/^ +/, ""); print; next }
      found && !/^  / { exit }
    '
)

if [ "${#packages[@]}" -eq 0 ]; then
  echo "Playwright reported no missing system dependencies."
  exit 0
fi

echo "Downloading ${#packages[@]} packages into a local prefix..."
mkdir -p "$TARGET/debs" "$TARGET"
(
  cd "$TARGET/debs"
  apt-get download "${packages[@]}"
)

for deb in "$TARGET"/debs/*.deb; do
  dpkg-deb -x "$deb" "$TARGET"
done
rm -rf "$TARGET/debs"

echo "Installed Playwright browser dependencies into $TARGET"
echo "Run: npm run test:e2e:web"
