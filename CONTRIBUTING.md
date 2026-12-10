# Contributing to BB-Plus

BB-Plus is a maintained fork of Blue Blocker. Contributions are welcome, but the
extension changes real accounts, so the bar is higher than a typical UI project.
Read this file and the pull request template before opening a pull request.

## Before you start

- Open an issue for a behaviour change, a new permission, a new dependency, or a
  data-format change. Small fixes and documentation corrections can go straight to
  a pull request.
- Report security problems privately through [SECURITY.md](SECURITY.md), never in a
  public issue.
- By contributing, you agree that your contribution is licensed under the
  repository's MPL-2.0 licence.

## Development setup

Requirements: Node.js 22.18 or later and npm.

```shell
npm install
npm run typecheck
npm test
npm run build
```

`npm run build` writes the unpacked extension to `build/`. Load that directory in
`chrome://extensions` or `edge://extensions` with Developer mode enabled.

## Workflow

1. Fork the repository and create a topic branch (`feat/...`, `fix/...`,
   `docs/...`).
2. Keep each pull request focused on one change. Unrelated formatting churn makes
   review harder.
3. Sign every commit. OpenPGP and SSH signing both satisfy this requirement:

   ```shell
   git config commit.gpgsign true
   ```

4. Disclose AI assistance in the pull request: describe any AI or harness tools
   used, what they helped with, and how you reviewed and tested the output. Write
   "None" if no AI was used. A `Co-Authored-By` trailer is optional; the AI
   statement is the requirement. The issue templates require the same statement
   for bug reports, feature requests, and questions.
5. Run `npm run typecheck`, `npm test`, and `npm run build` before opening the pull
   request. CI runs the same checks.
6. Describe the manual browser checks needed for the change in the pull request.
   After the merge, run them on the GitHub release packages. Parser, blocking,
   scheduling, and permission changes include a controlled test on `x.com`.
   Record the results with the release before submitting the packages to stores.

## Code rules

- TypeScript strict mode. Avoid `any` unless the surrounding code or an external
  payload requires it; explain why in a comment.
- Keep parsing and decision logic in pure modules where possible, and add tests for
  new response shapes. X changes its schema frequently.
- Preserve schema tolerance: read current and legacy fields through the accessors
  in `src/user_fields.ts`, and never throw on a missing optional field.
- Do not weaken blocking defaults, pacing bounds, or safety checks without
  discussion. Slower and reversible is preferred to faster and destructive.
- Request the smallest manifest permission that works. Justify every permission
  change in the pull request.
- No telemetry or third-party analytics. If a change touches data flow, update
  `privacy.md` and `readme.md` in the same pull request.
- Do not bundle or copy Make X Great Again code or data. BB-Plus reads a
  user-supplied file or calls MXGA's public API; MXGA is AGPL-3.0.
- Do not commit secrets, tokens, cookies, absolute user paths, or personal data.
  Run `git diff --cached` and inspect it before committing.

## Commit and pull request rules

- Commit subjects are imperative and explain what changed; the body explains why.
- Every commit must be signed. The ruleset enforces this on `main` for accounts
  without a bypass; the owner's bypass does not change the policy.
- `main` is PR-only for contributors. Open a pull request from a topic branch;
  direct pushes are rejected for accounts without a ruleset bypass. The required
  checks are `build-and-test` (including the Chromium smoke test), `package`,
  `dependency-review`, `Analyze (actions)`, and `Analyze (javascript-typescript)`.
- The repository owner has a ruleset bypass with `always` mode. The owner may push
  directly or merge without waiting for checks. The bypass is ruleset-wide, so it
  also covers required signatures and force-push/deletion protection. The owner
  continues to sign commits and run the local gates; CI still runs on every push.
- Every pull request and issue report includes an AI statement. You remain
  responsible for the change or report, including content you did not write
  yourself.
- Keep the pull request description accurate: summary, type, testing, and risk.
- Complete the checklist in `.github/pull_request_template.md`.
- A maintainer reviews on a best-effort basis. Required checks must pass before
  merge for contributors; the owner may bypass them.

## Releases

The maintainer signs and pushes a tag for each version-bumping commit. The
release workflow publishes the checked Chromium and Firefox ZIPs. Versions
committed on topic branches are GitHub prereleases. Versions on the first-parent
history of `main` use standard releases. See the [release checklist](store/release-checklist.md)
for verification and browser acceptance. Feature pull requests increment the
second version component by one and reset the third to zero. Bug fixes,
improvements, and ordinary version-bumping commits increment only the third
version component by one. Documentation-only pull requests do not bump the
version.

Keep the same version in `package.json`, `package-lock.json`, and `src/manifest.ts`.
The popup displays the manifest version with a `v` prefix, as in `v1.0.0`.
Update `CHANGELOG.md` with the release.

## Questions

Open an issue for behaviour or design questions. For security, use the private
channel in [SECURITY.md](SECURITY.md).
