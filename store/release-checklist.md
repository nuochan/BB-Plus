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
make chrome
make firefox
```

Inspect both ZIPs:

-   `manifest.json` has the right version and name.
-   Firefox has `browser_specific_settings.gecko.id` and
   `data_collection_permissions`.
-   No source maps, test files, `.git`, or `node_modules` are included.
-   The package installs and the service worker starts without an error.

## Publish

1. Upload the Chrome ZIP; complete the Privacy practices tab from
   `chrome-privacy-practices.md`.
2. Upload the same ZIP to Edge Add-ons; the listing text is shared.
3. Upload the Firefox ZIP to AMO; complete the data-collection declaration and attach
   the source-code note if requested.
4. Create the GitHub release and tag; the release workflow attaches both ZIPs.
5. Update the README release badge and any install links.

## After publishing

-   Verify the store listing shows the privacy policy URL.
-   Install from the store in a clean profile and repeat the live test in
    `readme.md`.
-   Record the store item IDs in `store/README.md` once assigned.
