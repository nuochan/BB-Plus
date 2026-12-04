# Release checklist

## Before building

1. Update the version in `package.json`, `package-lock.json`, and `src/manifest.ts`.
   `npm version <version>` updates all three, but run it before staging.
2. Add the release to `CHANGELOG.md`.
3. Run the gates:
   ```shell
   npm ci
   npm run typecheck
   npm test
   npm run build
   ```
4. Confirm `build/manifest.json` has the expected name, version, icons, and
   permissions.
5. Confirm the privacy page at `https://nuochan.github.io/BB-Plus/privacy.html`
   reflects the current data flow.

## Packages

```shell
make chromium
make firefox
python3 ci/browser/check-packages.py
```

Inspect the Chromium and Firefox ZIPs (`bb-plus-chromium-<version>.zip` and
`bb-plus-firefox-<version>.zip`). Chrome and Microsoft Edge use the Chromium ZIP.

-   `manifest.json` has the right version and name.
-   Firefox has `browser_specific_settings.gecko.id` and
   `data_collection_permissions`.
-   No source maps, test files, `.git`, or `node_modules` are included.

## Publish the GitHub testing release

After the PR merges to `main`, publish a GitHub release from the signed version
tag at the merge commit. Verify that the release workflow attaches the versioned
Chromium and Firefox ZIPs. Include this line in the release notes and share the
release link and the scenarios to test.

> Chrome and Microsoft Edge use the same file. Download the Chromium ZIP for either browser.

## Manual browser acceptance before store submission

PR CI runs the unpacked MV3 extension in Playwright Chromium and branded Edge
on Windows, installs the packaged Firefox MV2 add-on temporarily in Firefox
on Linux, verifies the Chromium and Firefox ZIP structure, and builds an unsigned
macOS Safari app with Xcode. The Edge and Firefox tests exercise extension
pages, sync storage, background messaging, a synthetic IndexedDB queue round
trip, and integration consent persistence and revocation. Safari runtime,
live X behavior, and full startup consent enforcement remain separate checks.

For each current release target (Chrome, Edge and Firefox), install the ZIP
from the GitHub release in a clean test profile. Record the OS, browser version,
release version, package digest and result with the release. Verify:

- Installation and background initialization without uncaught errors.
- Startup consent before page interception; accept, refresh and confirm normal operation.
- Popup, settings persistence, integration consent acceptance/revocation.
- Queue, History and Safelist initialization.
- For parser, blocking, scheduling or permission changes, one reversible mute
  or block on live X using a dedicated test account.

For Chrome and Edge, extract the Chromium ZIP and select the folder using
**Load unpacked**. The separate Selenium Edge job uses the actual Microsoft Edge browser.
For Firefox, load the converted MV2 package as a temporary add-on.

## Safari experimental download and App Store roadmap

The release workflow builds and attaches a versioned unsigned macOS app ZIP for
beta testing. Verify installation, consent, settings, queue/history/safelist and
reversible live mute/block behavior on Safari when a test Mac is available.
Label the archive experimental until runtime validation succeeds. Apple's unsigned
extension testing option must be enabled again after Safari restarts. The unsigned
app is not notarized and macOS may refuse to launch it. It is not a marketplace
package. Only App Store publication is deferred, pending Apple Developer Program
membership and signing/distribution preparation.

## Submit to the stores

1. Upload the Chromium ZIP to the Chrome Web Store. Complete the Privacy practices tab from
   `chrome-privacy-practices.md`.
2. Upload the same ZIP to Edge Add-ons; the listing text is shared.
3. Upload the Firefox ZIP to AMO; complete the data-collection declaration and attach
   the source-code note if requested.
4. Update the README release badge and any install links.

## After store publication

-   Verify the store listing shows the privacy policy URL.
-   Install from the store in a clean profile and repeat the applicable live check
    from the browser acceptance section above.
-   Record the store item IDs in `store/README.md` once assigned.
