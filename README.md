# PR review

A Pi Roam plugin for reading a GitHub pull request with an agent. It stores a snapshot of the changed files and their patches. Tests, lockfiles, generated files and assets are hidden by default. Each hidden file keeps its reason.

## Use

Install this folder as a Pi Roam plugin. The session's machine needs `git` and an authenticated `gh`.

The agent tools are in `pr__reviews__review`:

- `open({ pr, folder? })`: read a PR URL, `owner/repo#number`, or a number in the current repository. `folder` is a checkout on the same machine to read from; by default the conversation's folder. Reuse a ready review of the same PR head in the target place.
- `files({ review })`: read the stored file list and hidden reasons.
- `patch({ review, path })`: read one stored patch, including hidden files.

After `open`, call `pi__things__workspace__open({ thing: review })` to show the review beside chat. The view shows the PR's head, every shown file's diff (syntax colored with Pi's code colors, changed words marked, unified or split, long lines wrapped), and the hidden files with their reason; each hidden file opens its diff on click. Files with more than 1,000 changed lines start collapsed. The walkthrough, marks, configuration and comments are later build steps.

A checkout matches when any of its remotes is the PR's repository on GitHub (for a fork, usually `upstream`). The plugin fetches missing commits from that remote by commit or full ref and reads the merge-base-to-head diff. It does not check out a branch or change working files. Git runs without the system configuration, prompts, filters, external diff programs or user diff settings that change the output. Elsewhere, the plugin uses GitHub's files API. It checks the PR's commits again after reading the files and refuses a changed PR.

Limits: 10,000 files from a checkout, 3,000 from GitHub's API, 1,048,576 characters per stored patch and 64 MiB of patches per review. GitHub leaves out the patch of a large or binary file and does not say which; a missing patch on a changed file has `cut: true`. Reviews remain readable without the checkout. Only the agent that opened a review can store its patches, and a ready review cannot change. When storing fails, the plugin removes the new review if the agents may.

## Open a review from the page

In a session, use **+ (Add a view) → New… → PR review**. Give the pull request (a link, `owner/repo#123`, or a number in the checkout's repository) and, optionally, a checkout folder. Empty: the session's folder on its This device. The pane opens at once and shows the progress; the server reads the PR with your Use of the machine. On failure it shows gh's or git's words with Try again. If the same PR head is open in that place already, the existing review opens instead.

The agent's `open` makes the same kind of review: the server reads it with the agents' Work on the machine, in the conversation's folder or `folder`.

## The filter

The default filter hides tests, lockfiles, generated files, binary files and assets. It reads `linguist-generated` from the head's root `.gitattributes`; invalid patterns are skipped. A Go package folder whose name ends in `test` (such as `httptest`) counts as a test helper, except common English words such as `latest` and `contest`. The filter cannot know every project's names: a project that has such a folder that is not a test helper adds a keep rule. Keep and hide rules come with the configuration file in a later version.

## Develop

Use Node 26.15.1 or later for the Pi Roam 1.11.0 development tools.

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```

The plugin is tested on Pi Roam 1.10.0, with 1.11.0 development types. Version 1.10.0 is not available on npm. To run the checks when the machine has an older Node version:

```sh
npm exec --yes --package=node@26.15.1 -- npm run check
```

The worker tools follow `pi-roam-jupyter/worker.ts`. Server tests use Pi Roam's `kindServer`. Page tests use its `pageStandIns`. Command execution follows the built-in `plugins/git/git-run.ts` pattern. The noise-filter cases come from `vcode11/pr`.

## License

MIT (`LICENSE`). Parts are adapted from Pi Roam (MIT, Earendil Inc.); see `THIRD_PARTY_NOTICES.md`.
