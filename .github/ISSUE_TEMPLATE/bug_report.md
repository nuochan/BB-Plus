---
name: Bug report
about: Create a report to help us improve BB-Plus
title: "[bug]"
labels: bug
assignees: ''

body:
- type: markdown
  attributes:
    value: "Thank you for the report. Please remove personal information from logs before posting."
- type: checkboxes
  id: checked-dupes
  attributes:
    label: "Before you create your issue, have you checked if there is already an open issue related to the bug you encountered?"
    description: "[Click here](https://github.com/nuochan/BB-Plus/labels/bug) to check for open issues."
    options:
      - label: "Yes, I have made sure that this is not a duplicate issue"
        required: "true"
---

**Describe the bug**
A clear and concise description of what the bug is.

**To Reproduce**
Steps to reproduce the behavior:
1. Go to '...'
2. Click on '...'
3. Scroll down to '...'
4. See error

**Expected behavior**
A clear and concise description of what you expected to happen.

**Screenshots and console logs**
If applicable, add screenshots and console output. Filter the console for `[Blue Blocker]` and remove handles, IDs, or other personal data you do not want public.

**Unexpected mute or block**
If an account was muted or blocked despite not matching your settings, include the enabled options and the `[Blue Blocker]` line that queued it. This is a rule-matching bug, not a moderation appeal.

**Please fill in the following information:**
 - Browser and version [e.g. Edge 158, Firefox 142, Safari 18]
 - BB-Plus version (shown in the popup footer)
 - Did the problem occur with mute mode, block mode, or both?
 - Were you using an imported MXGA list?

**Additional context**
Add any other context about the problem here.
