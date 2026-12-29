# Changelog

## [0.1.0]

- Add the review kind and the `open`, `files` and `patch` agent tools.
- Read GitHub PRs through local Git or the GitHub files API.
- Store pinned snapshots and reuse a ready review of the same PR head.
- Hide tests, lockfiles, generated files and assets, with a reason for each file.
- Open a review from Pi's New sheet (PR link, owner/repo#n or number); the server reads it for the page and for the agent's `open` alike, one review per PR head per place.
- Walk the person through the PR: `tour`, `go`, `highlight`, `note` (Markdown, Mermaid) and `where`; a stop bar; the person's file, lines, selection and stop in the agent's prompt.
- Mark and ask: select code in the diff for a bar with Ask (the selection as a mention in the chat's composer, which the agent reads with its review, lines, columns and text) and Mark (the person's own highlight, in the prompt and `where`; click or x removes it); keys m, a, x.
- Comments: a person's drafts on selected lines, sent to the session's main agent as one message; threads inline under their lines; the agent's `comments`, `reply` and `resolve`.
- Show the diff beside chat and as the review's full view: syntax colors, changed words, unified and split layouts, wrapped lines, hidden files on request.
- Differences from `pr`'s filter: `BUILD.bazel` files are no longer hidden by default (add a hide rule); generated-code markers match without case; binary files are hidden as assets; project-specific not-a-test folder names are gone (add keep rules).
- Configuration: `pr.reviews.json` (guide, filter rules, walkthrough settings) through Pi's config reader, and the repository's `.pi/review.md` and `.pi/review.json` read at the PR's merge base (never its head; `.pi/` and `.gitattributes` changes are never hidden and are named in the notes); nearest wins; bad fields are skipped and reported.
- A default review guide, a settings section on every guide, and the `guide` tool; `open` answers the settings. A reviewer subagent writes the stops above a size limit.
- The `pr-walkthrough` skill.
