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

Manual checks planned for the published release packages. Include a controlled
test on x.com for parser, blocking, scheduling, or permission changes.

- Browser and scenario:
- Expected result:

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
- [ ] The AI statement below is complete (or says "None").
- [ ] Tests added or updated for new behaviour and response shapes.
- [ ] `readme.md`, `privacy.md`, or `CHANGELOG.md` updated when behaviour,
      permissions, or data flow changes.
- [ ] The staged diff contains no secrets, session cookies, CSRF tokens, absolute
      user paths, or personal data.
- [ ] No Make X Great Again code or data is bundled. MXGA is AGPL-3.0 and is read
      only from a user-supplied file or its public API.

## AI assistance

Required for every pull request. Describe any AI or harness tools used, what they
contributed, and how you reviewed and tested the output. Write "None" if no AI was
used. A `Co-Authored-By` trailer is optional; this statement is the requirement. You
remain responsible for the change, including code you did not write yourself.

- Tools used:
- Assisted with:
- Review and verification:

## Screenshots or recordings (optional)

Optional. For UI changes, a before and after image helps reviewers. Remove personal
account data.
