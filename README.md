# PR review

A Pi Roam plugin for reading a GitHub pull request with an agent. It stores a snapshot of the changed files and their patches. Tests, lockfiles, generated files and assets are hidden by default. Each hidden file keeps its reason.

## Use

Install this folder as a Pi Roam plugin. The session's machine needs `git` and an authenticated `gh`.

The agent tools are in `pr__reviews__review`:

- `open({ pr })`: read a PR URL, `owner/repo#number`, or a number in the current repository. Reuse a ready review of the same PR head in the target place.
- `files({ review })`: read the stored file list and hidden reasons.
- `patch({ review, path })`: read one stored patch, including hidden files.

After `open`, call `pi__things__workspace__open({ thing: review })` to show the review beside chat. The current view shows file names and counts. The diff view, walkthrough, marks, configuration and comments are later build steps.

In a matching checkout, the plugin fetches missing commits and reads the merge-base-to-head diff. It does not check out a branch or change working files. Elsewhere, it uses GitHub's files API. It checks the PR's commits again after reading the files and refuses a changed PR.

GitHub limits its file list to 3,000 files. An unavailable or incomplete API patch has `cut: true`; this does not prove that the file is binary. Commands have time and output limits. Each stored patch is limited to 1,048,576 characters. Reviews remain readable without the checkout. Ready snapshots cannot change.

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
