#!/usr/bin/env bash
set -euo pipefail

# Apple's tool was renamed; support both installed Xcode versions.
if xcrun --find safari-web-extension-packager >/dev/null 2>&1; then
  tool=safari-web-extension-packager
else
  tool=safari-web-extension-converter
fi

output="$(mktemp -d)"
trap 'rm -rf "$output"' EXIT
xcrun "$tool" "$PWD/build" \
  --project-location "$output" \
  --app-name BBPlus \
  --bundle-identifier xyz.nuochen.BBPlus \
  --macos-only --swift --copy-resources --no-open --no-prompt

project="$(find "$output" -name '*.xcodeproj' -print -quit)"
test -n "$project"
# Select the generated shared macOS application scheme, not an extension scheme.
scheme="$(xcodebuild -list -json -project "$project" | python3 -c 'import json,sys; p=json.load(sys.stdin)["project"]; s=[x for x in p.get("schemes", []) if "extension" not in x.lower()]; assert len(s)==1, s; print(s[0])')"
xcodebuild -project "$project" -scheme "$scheme" \
  -configuration Release -destination 'generic/platform=macOS' \
  -derivedDataPath "$output/DerivedData" \
  CODE_SIGNING_ALLOWED=NO build

app="$(find "$output/DerivedData/Build/Products/Release" -maxdepth 1 -name '*.app' -print -quit)"
test -n "$app"
test -n "$(find "$app/Contents/PlugIns" -name '*.appex' -print -quit)"
test -n "$(find "$app/Contents/PlugIns" -name manifest.json -print -quit)"
version="$(python3 -c 'import json; print(json.load(open("build/manifest.json"))["version"])')"
ditto -c -k --keepParent "$app" "bb-plus-safari-macos-unsigned-${version}.zip"
echo 'Safari macOS unsigned container built; runtime enablement is a separate test.'
