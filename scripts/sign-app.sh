#!/bin/bash
#
# Sign the packaged app with a STABLE identity, so macOS stops asking twice.
#
# THE PERMISSION PROMPTS ARE A SIGNING PROBLEM. macOS records what you allowed
# against the app's designated requirement, and an ad-hoc signature (`--sign -`)
# has none worth the name: the only thing identifying the app is the hash of the
# binaries, which changes on every single build. So every rebuild looked like a
# brand-new app that had never been granted anything, and the whole round of
# prompts came back.
#
# Signing with a real certificate - an Apple Development one from Xcode is
# enough - gives the app an identity made of its team and bundle id, which
# survives a rebuild. Grant once, and it stays granted until the app is removed.
#
# Picks the first codesigning identity in the keychain unless one is named in
# HARNES_SIGN_IDENTITY, and falls back to ad-hoc so a machine with no certificate
# still gets a launchable build - it just keeps the prompts.
set -euo pipefail

APP="${1:-release/mac-arm64/harNES.app}"

identity="${HARNES_SIGN_IDENTITY:-}"
if [ -z "$identity" ]; then
  identity=$(security find-identity -v -p codesigning 2>/dev/null | awk 'NR==1 && /\)/ {print $2}')
fi

if [ -z "$identity" ]; then
  echo "sign-app: no codesigning identity found - signing ad-hoc (macOS will re-prompt for permissions after every build)"
  identity="-"
fi

codesign --force --deep --sign "$identity" "$APP"
codesign --display --verbose=2 "$APP" 2>&1 | grep -E '^(Identifier|TeamIdentifier|Authority)' || true
