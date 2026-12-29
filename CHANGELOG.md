# Changelog

## [0.1.0]

- Add the review kind and the `open`, `files` and `patch` agent tools.
- Read GitHub PRs through local Git or the GitHub files API.
- Store pinned snapshots and reuse a ready review of the same PR head.
- Hide tests, lockfiles, generated files and assets, with a reason for each file.
- Show the diff beside chat and as the review's full view: syntax colors, changed words, unified and split layouts, wrapped lines, hidden files on request.
- Differences from `pr`'s filter: `BUILD.bazel` files are no longer hidden by default (add a hide rule); generated-code markers match without case; binary files are hidden as assets; project-specific not-a-test folder names are gone (add keep rules).
