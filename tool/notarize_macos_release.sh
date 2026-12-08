#!/usr/bin/env bash
# Called on a tagged release on an ephemeral macOS runner, after flutter build.
set -euo pipefail

: "${MAC_CERTIFICATE_P12_BASE64:?Missing Developer ID certificate}"
: "${MAC_CERTIFICATE_PASSWORD:?Missing certificate password}"
: "${APPLE_ID:?Missing Apple ID}"
: "${APPLE_APP_PASSWORD:?Missing app-specific password}"
: "${APPLE_TEAM_ID:?Missing Apple Developer team ID}"
work="$(mktemp -d)"
keychain="$work/signing.keychain-db"
password="$(openssl rand -hex 24)"
old_keychains=()
while IFS= read -r line; do
  line="${line#*\"}"
  old_keychains+=("${line%\"*}")
done < <(security list-keychains -d user)
cleanup() {
  security list-keychains -d user -s "${old_keychains[@]}"
  security delete-keychain "$keychain" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
printf '%s' "$MAC_CERTIFICATE_P12_BASE64" | base64 -D > "$work/cert.p12"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$work/cert.p12" -k "$keychain" -P "$MAC_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
rm "$work/cert.p12"
security set-key-partition-list -S apple-tool:,apple: -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" "${old_keychains[@]}"
identity="$(security find-identity -v -p codesigning "$keychain" |
  awk -v team="($APPLE_TEAM_ID)" '/Developer ID Application:/ && index($0, team) {print $2; exit}')"
: "${identity:?No valid Developer ID Application identity for APPLE_TEAM_ID}"
xcrun notarytool store-credentials ondra-release --keychain "$keychain" \
  --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_PASSWORD"
unset APPLE_APP_PASSWORD MAC_CERTIFICATE_PASSWORD MAC_CERTIFICATE_P12_BASE64 password

bash tool/bundle_macos.sh --skip-build --sign "$identity"
app="build/macos/Build/Products/Release/空谷 Ondra.app"
rt="$app/Contents/Resources/runtime/macos-arm64"
"$rt/node" "$rt/dsh/lib/bin.js" --version
base="Ondra-${GITHUB_REF_NAME#v}-macos-arm64"
# First obtain and staple the ticket to the .app so the ZIP works offline.
ditto -c -k --keepParent "$app" "$work/notary.zip"
xcrun notarytool submit "$work/notary.zip" --keychain "$keychain" --keychain-profile ondra-release --wait
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute "$app"
ditto -c -k --keepParent "$app" "$base.zip"
# The DMG is a second signed container and needs its own ticket.
hdiutil create -volname "空谷 Ondra" -srcfolder "$app" -ov -format UDZO "$base.dmg"
codesign --force --timestamp --sign "$identity" "$base.dmg"
xcrun notarytool submit "$base.dmg" --keychain "$keychain" --keychain-profile ondra-release --wait
xcrun stapler staple "$base.dmg"
xcrun stapler validate "$base.dmg"
spctl --assess --type open --context context:primary-signature "$base.dmg"
