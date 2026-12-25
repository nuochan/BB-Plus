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
5. Confirm the privacy page at `https://bb-plus.nuochen.dev/privacy`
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

For each version bump, sign and push a `vX.Y.Z` tag at the commit that changed the
version. Push the tags individually when releasing several versions so each
starts its own run. The **Release artifacts** workflow verifies the signed tag,
runs CI on that commit, uploads both ZIPs to a draft and verifies their SHA-256
digests before publication. Topic-branch versions publish as prereleases, and
versions on the first-parent history of `main` publish as standard releases.
The release notes identify the shared Chromium ZIP for Chrome and Microsoft
Edge and explain how to load the Firefox ZIP.

Check the workflow result and the release page before sharing the link and the
scenarios to test. To retry a failed run, rerun **Release artifacts** at the same
tag. Keep the existing tag and use the workflow's draft, if present.

## Manual browser acceptance before store submission

PR CI runs the unpacked MV3 extension in Playwright Chromium and branded Edge
on Windows, installs the packaged Firefox MV2 add-on temporarily in Firefox
on Linux, and verifies the Chromium and Firefox ZIP structure. The Edge and
Firefox tests exercise extension pages, sync storage, background messaging, a
synthetic IndexedDB queue round trip, and integration consent persistence and
revocation. Live X behaviour and full startup consent enforcement remain separate
checks.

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

Safari CI and release packaging are paused through `1.0.0`. To resume them after the
release, set the repository Actions variable `BB_PLUS_ENABLE_SAFARI` to `true`.
Verify installation, consent, settings,
Queue, History, Safelist and a reversible live action on Safari before advancing
from experimental builds. App Store distribution also requires signing and
distribution preparation.

## Submit to the stores

1. Upload the Chromium ZIP to the Chrome Web Store. Complete the Privacy practices tab from
   `chrome-privacy-practices.md` (note the 500-character limit on **Access → Test
   instructions → Additional instructions**).
2. Upload the same ZIP to Edge Add-ons; the listing text is shared (see
   `listing.md` for Partner Center's 30-character **Search terms** cap and
   `_locales/` locale-row asset requirements).
3. Upload the Firefox ZIP to AMO; complete the data-collection declaration and attach
   the source-code note if requested.
4. Update the README release badge and any install links.

## After store publication

-   Verify the store listing shows the privacy policy URL.
-   Install from the store in a clean profile and repeat the applicable live check
    from the browser acceptance section above.
-   Record the store item IDs in `store/README.md` once assigned.
