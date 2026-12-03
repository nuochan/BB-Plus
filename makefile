# Note: this makefile expects you to have run `npm install` and `npm run build`
# first before using it.

export PATH = $(shell echo "$${PATH}:./node_modules/node-jq/bin")

VERSION := $(shell cat build/manifest.json | jq -r .version)
PKG_VERSION := $(shell jq -r .version package.json)

ifneq ($(VERSION), $(PKG_VERSION))
$(error Extension version mismatch. manifest: $(VERSION), package.json: $(PKG_VERSION))
endif

.PHONY: version
version:
	@echo ${VERSION}

.PHONY: firefox
firefox:
# ifneq (,$(wildcard bb-plus-firefox-$(VERSION).zip))
# 	rm "bb-plus-firefox-${VERSION}.zip"
# endif

# create temp copy of chrome manifest
	cp build/manifest.json firefox-manifest.json
# change version to 2
	jq '.manifest_version = 2' firefox-manifest.json >tmp.json && mv tmp.json firefox-manifest.json
# change background object to use script instead of service worker
	jq '.background = {"scripts": ["service-worker-loader.js"],"type": "module"}' firefox-manifest.json >tmp.json && mv tmp.json firefox-manifest.json
# make web_accessible_resources an array of strings
	jq '.web_accessible_resources = [.web_accessible_resources[].resources[]]' firefox-manifest.json >tmp.json && mv tmp.json firefox-manifest.json
# move action to browser_action
	jq '.["browser_action"] = .action | del(.action)' firefox-manifest.json >tmp.json && mv tmp.json firefox-manifest.json
# remove static content script
	jq '.content_scripts = []' firefox-manifest.json >tmp.json && mv tmp.json firefox-manifest.json
# add host permissions
	jq '.permissions += ["*://*.twitter.com/*", "*://twitter.com/*", "*://*.x.com/*", "*://x.com/*"]' firefox-manifest.json >tmp.json && mv tmp.json firefox-manifest.json
# replace chrome manifest with firefox manifest
	jq '.browser_specific_settings = {"gecko": {"id": "bb-plus@nuochen.xyz", "strict_min_version": "142.0", "data_collection_permissions": {"required": ["websiteContent", "authenticationInfo", "personallyIdentifyingInfo"]}}}'  firefox-manifest.json >tmp.json && mv tmp.json firefox-manifest.json
	mv firefox-manifest.json build/manifest.json

	cp LICENSE build/LICENSE
	cp readme.md build/readme.md
	cd build; zip "bb-plus-firefox-${VERSION}.zip" -r *
	mv "build/bb-plus-firefox-${VERSION}.zip" "bb-plus-firefox-${VERSION}.zip"

.PHONY: chrome
chrome:
# ifneq (,$(wildcard bb-plus-chrome-$(VERSION).zip))
# 	rm "bb-plus-chrome-${VERSION}.zip"
# endif

	cp LICENSE build/LICENSE
	cp readme.md build/readme.md
	cd build; zip "bb-plus-chrome-${VERSION}.zip" -r *
	mv "build/bb-plus-chrome-${VERSION}.zip" "bb-plus-chrome-${VERSION}.zip"

.PHONY: edge
edge: chrome
	cp "bb-plus-chrome-${VERSION}.zip" "bb-plus-edge-${VERSION}.zip"

.PHONY: safari
safari:
	cp LICENSE build/LICENSE
	cp readme.md build/readme.md
	@echo "Safari uses the same MV3 build as Chrome."
	@echo "On macOS, convert it to a Safari App Extension with:"
	@echo "  xcrun safari-web-extension-converter ./build"
	@echo "Then open the generated project in Xcode and run the app."
