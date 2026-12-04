# Store submission pack

Everything needed to submit BB-Plus to the Chrome Web Store, Firefox Add-ons, and
Microsoft Edge Add-ons. Safari App Store publication is on the roadmap; experimental unsigned macOS
builds are distributed through GitHub Releases for beta testing.

## Files

-   [`listing.md`](listing.md) — name, short and long descriptions, category, URLs.
-   [`permissions.md`](permissions.md) — plain-language justification for every
    permission and host match.
-   [`chrome-privacy-practices.md`](chrome-privacy-practices.md) — field-by-field
    answers for the Chrome Web Store privacy practices tab.
-   [`firefox-amo.md`](firefox-amo.md) — AMO data-collection declaration, source-code
    note, and reviewer instructions.
-   [`screenshots.md`](screenshots.md) — required image sizes and a capture checklist.
-   [`release-checklist.md`](release-checklist.md) — build, verify, upload, and tag.

## Submission order

1. Publish the privacy page (`https://nuochan.github.io/BB-Plus/privacy.html`) and
   confirm it loads.
2. Run the release checklist and produce the Chromium, Firefox and experimental Safari ZIPs.
3. Submit the Chromium ZIP to the Chrome Web Store and Edge Add-ons. Submit the Firefox ZIP to Firefox Add-ons.
4. Safari App Store distribution is deferred: verify actual Safari runtime behavior
   and arrange Apple Developer Program enrollment and distribution before submission.
   The unsigned macOS release download is for beta testing, not a store package.

## Identity

The public name is **BB-Plus** (Blue Blocker Plus), with the subtitle “a maintained fork of Blue Blocker”
in descriptions. The icon is a blue verification-style badge crossed by a red prohibition sign on a dark rounded square. Descriptions state
that the project is unofficial and not affiliated with X Corp. or the Blue Blocker
maintainers.

## Licence boundary

BB-Plus is MPL-2.0. It does not bundle Make X Great Again code or data; the importer
reads a file the user chooses. An imported snapshot remains under MXGA's AGPL-3.0
terms. No store assets include X or Blue Blocker logos.
