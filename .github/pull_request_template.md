## Summary

Describe the change and why it is needed.

## Related issue

Closes #

## Type

- [ ] Bug fix
- [ ] Feature
- [ ] Refactor
- [ ] Documentation or metadata
- [ ] Build or CI
- [ ] Security hardening

## What changed

List the user-visible and internal changes. Call out anything that touches parsing,
blocking, pacing, permissions, or data formats.

## Verification

Commands:

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run build`

Manual test on x.com, required for parser, blocking, scheduling, or permission
changes:

- Browser and version:
- Steps:
- Observed result:

## Risk and reversibility

- [ ] Changes mute or block behaviour
- [ ] Changes pacing or scheduling
- [ ] Changes manifest permissions or host access
- [ ] Changes data formats (MXGA import/export or stored data)
- [ ] Changes privacy or network behaviour
- [ ] None of the above

If any box is checked, explain how the change can be reverted and whether existing
users are affected.

## Checklist

- [ ] Every commit is signed.
- [ ] No AI or harness `Co-Authored-By` trailer.
- [ ] Tests added or updated for new behaviour and response shapes.
- [ ] `readme.md`, `privacy.md`, or `CHANGELOG.md` updated when behaviour,
      permissions, or data flow changes.
- [ ] The staged diff contains no secrets, session cookies, CSRF tokens, absolute
      user paths, or personal data.
- [ ] No Make X Great Again code or data is bundled. MXGA is AGPL-3.0 and is read
      only from a user-supplied file or its public API.

## Screenshots or recordings

For UI changes, include a before and after image. Remove personal account data.
