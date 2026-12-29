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

The default filter hides tests, lockfiles, generated files, binary files and assets. It reads `linguist-generated` from the root `.gitattributes` at the PR's merge base; invalid patterns are skipped. A Go package folder whose name ends in `test` (such as `httptest`) counts as a test helper, except common English words such as `latest` and `contest`. The filter cannot know every project's names: a project that has such a folder that is not a test helper adds a keep rule (see Configuration).

## Configuration

Three levels. The nearest level wins:

1. The plugin's defaults: the default review guide (`guide.ts`), the default filter, 5 to 7 stops, a check question at some stops, and a reviewer subagent above 300 changed lines.
2. Your file `pr.reviews.json` in the Pi's config folder (`~/.config/pi/server/default/` for the default Pi). Pi reads it live, with comments and trailing commas. Each field is checked alone: a bad or unknown field is skipped and reported (`pi-roam config check`, and the review's notes), and the other fields apply.
3. The repository, read at the PR's merge base (never the PR's head, so a PR's author can't choose the guide or rules its own review follows): `.pi/review.md` is added after your guide, and `.pi/review.json` adds filter rules (`{ "filter": { "hide": [], "keep": [], "tests": "show" } }`; other fields are ignored there). Files under `.pi/` and `.gitattributes` are never hidden, and a PR that changes them says so in the review's notes.

| Field | Value |
| --- | --- |
| `guide` | A Markdown file that replaces the default guide: a full path or `~/…`, read on the Pi's machine at each review. |
| `filter.hide`, `filter.keep` | Glob patterns (gitignore rules). Keep wins over hide and over the default filter. The repository's patterns are added to yours. |
| `filter.tests` | `"hide"` (default) or `"show"`. |
| `walkthrough.stops` | `[min, max]` stops. |
| `walkthrough.questions` | `"off"`: the agent only answers. `"some"` (default): a check question at a few stops; the person asks most. `"every"`: one question per stop. |
| `walkthrough.subagentLines` | Above this many changed lines in the shown files, a reviewer subagent reads the diff and writes the stops; the main agent walks. Default 300. |

A review keeps the settings it was opened with. The agent gets them in `open`'s answer (`settings`: the effective guide, which ends with the review's settings, the rules, the changed lines, where each part came from, and problems), and again from `guide({ review })`. Every guide ends with a settings section that the plugin writes from your values, so the stop count, the questions and the subagent rule hold with any guide.

An example, for a monorepo with Bazel and a personal guide:

```jsonc
// ~/.config/pi/server/default/pr.reviews.json
{
	"guide": "~/code/pr/agent/pr-review.md",
	"filter": {
		"hide": ["**/BUILD.bazel"],
		"keep": ["**/pentest/**", "**/devtest/**", "**/loadtest/**"],
		"tests": "hide"
	},
	"walkthrough": { "stops": [5, 7], "questions": "some", "subagentLines": 300 }
}
```

The keep rules show folders that the test filter would hide (a Go folder whose name ends in `test` counts as a test helper).

## The walkthrough skill

`skill/pr-walkthrough/SKILL.md` tells an agent how to run a walkthrough with these tools. To use it, link or copy the folder into a skills folder Pi reads, such as `~/.config/pi/skills/`.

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
