# PR review

A Pi Roam plugin for reading a GitHub pull request with an agent. It stores a snapshot of the changed files and their patches. Tests, lockfiles, generated files and assets are hidden by default. Each hidden file keeps its reason.

## Use

Install this folder as a Pi Roam plugin. The machine that reads a PR needs `git` and an authenticated `gh`.

The flow: the diff shows at once, then the agent adds an overview and findings, then asks whether you want the tour.

1. Open a review: the agent's `open`, or **+ (Add a view) → New… → PR review** in a session (a PR link, `owner/repo#123`, or a number in the checkout's repository; optionally a checkout folder). The review opens beside the chat at once and comes to the front. Its header and file list show as soon as `gh` answers; each diff shows as its patch is stored.
2. The agent writes a short overview (shown above the diff) and puts its findings on their lines (tone risk, info or focus; the header lists them).
3. The agent asks whether you want the tour. On yes, or when you press **Start tour**, it writes the stops and walks them one per turn. The stop bar appears once a tour exists.
4. Select code for **Ask** (the selection as a mention in the chat), **Mark** (your highlight; the agent sees it) or **Comment** (drafts, sent to the agent as one message with **Send**; threads show under their lines).

The agent tools are in `pr__reviews__review`:

| Tool | Does |
| --- | --- |
| `open({ pr, folder?, workspace? })` | Makes the review (or answers the one of the same PR head in that place) and shows it. |
| `files`, `patch` | The files with hidden reasons; one file's stored patch. |
| `guide` | The review's settings and effective guide. |
| `overview` | The overview above the diff (Markdown, Mermaid). |
| `note` | A finding under lines, with a tone; or removes one. |
| `tour`, `go`, `highlight`, `where` | The stops (`append`, `more`), moving your view, highlights, and where you are. |
| `comments`, `reply`, `resolve` | Comment threads; `reply` and `resolve` take any comment id of a thread. |

Only who made a review loads it, with their own right to the machine (a person's Use, the agents' Work). A checkout matches when any of its remotes is the PR's repository on GitHub (for a fork, usually `upstream`): missing commits are fetched by commit or full ref, the merge-base-to-head diff is read, and no branch or working file changes. Git keeps your system configuration (credential helpers live there) and runs without prompts, filters, external diff programs or user diff settings that change the output. Elsewhere, the GitHub files API is used, and the PR's commits are checked again after reading.

Limits: 10,000 files from a checkout, 3,000 from GitHub's API, 1,048,576 characters per stored patch and 64 MiB per review. GitHub leaves out the patch of a large or binary file; a missing patch on a changed file shows as cut. A review stuck loading offers Remove.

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
	"guide": "~/notes/review-guide.md",
	"filter": {
		"hide": ["**/BUILD.bazel"],
		"keep": ["**/loadtest/**"],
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
