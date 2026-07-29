#!/bin/bash
# ============================================================
#  O-AI — Build the macOS installer (.dmg)
#  Run on a Mac:   ./build-mac.sh
#  Produces:       dist/O-AI-1.0.0-arm64.dmg  (+ x64)
# ============================================================
set -e
cd "$(dirname "$0")"

BLUE='\033[0;36m'; GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'

echo ""
echo -e "${BLUE}============================================${NC}"
echo -e "${BLUE}   O-AI  —  Building macOS Installer${NC}"
echo -e "${BLUE}============================================${NC}"
echo ""

# --- Node check ---------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  echo -e "${RED}[X] Node.js is not installed.${NC}"
  echo ""
  echo "    Install it with:  brew install node"
  echo "    Or download from: https://nodejs.org  (LTS)"
  echo ""
  exit 1
fi
echo -e "${GREEN}[OK]${NC} Node.js $(node -v) found"

# --- Dependencies -------------------------------------------
if [ ! -d node_modules ]; then
  echo -e "${BLUE}[..]${NC} Installing dependencies (a few minutes the first time)…"
  npm install
  echo -e "${GREEN}[OK]${NC} Dependencies installed"
else
  echo -e "${GREEN}[OK]${NC} Dependencies already present"
fi

# --- Build --------------------------------------------------
echo ""
echo -e "${BLUE}[..]${NC} Building the .dmg (3–10 min; Electron downloads on first run)…"
echo ""
npm run dist:mac

echo ""
echo -e "${GREEN}============================================${NC}"
echo -e "${GREEN}   DONE${NC}"
echo -e "${GREEN}============================================${NC}"
echo ""
echo "  Your installers:"
ls -1 dist/*.dmg 2>/dev/null | sed 's/^/    /'
echo ""
echo "  Share the .dmg — users drag O-AI into Applications."
echo ""
echo "  Note: the app is ad-hoc signed, not Apple-notarized, so on a"
echo "  new Mac the first launch needs right-click → Open (once)."
echo ""

open dist 2>/dev/null || true
