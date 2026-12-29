// Commands on a machine for reading a PR (`capture`): the program itself (no shell), in a folder, with a time limit and
// a bound on stdout (past it the command is stopped and its output answered cut). As Pi Roam's `plugins/git/git-run.ts`.

import { type Context, withCancel } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import type { RunOutput } from "./github.ts";

const STDERR_MAX = 4096;

/**
 * The environment of every command: nothing prompts or opens a dialog (as `git-run.ts`). The system git configuration
 * stays: a credential helper for fetches often lives there.
 */
const RUN_ENV: Record<string, string> = {
	GIT_OPTIONAL_LOCKS: "0",
	GIT_NO_LAZY_FETCH: "1",
	GIT_TERMINAL_PROMPT: "0",
	GIT_PAGER: "cat",
	GIT_ASKPASS: "",
	SSH_ASKPASS: "",
	LC_ALL: "C",
	GH_PROMPT_DISABLED: "1",
	GH_NO_UPDATE_NOTIFIER: "1",
	NO_COLOR: "1",
};

/** Runs `argv` in `cwd` on `env`, its stdout kept to `options.limit` characters. */
export async function capture(
	env: ExecutionEnv,
	cwd: string,
	argv: readonly string[],
	options: { readonly limit: number; readonly timeoutMs: number },
	context: Context,
): Promise<RunOutput> {
	const run = withCancel(context);
	let stdout = "";
	let stderr = "";
	let cut = false;
	const result = await env.exec(
		argv,
		{
			cwd,
			timeout: options.timeoutMs,
			env: RUN_ENV,
			onOutput: (text, _context, info) => {
				if (info.stream === "stderr") {
					if (stderr.length < STDERR_MAX) stderr += text;
					return;
				}
				if (cut) return;
				stdout += text;
				if (stdout.length > options.limit) {
					stdout = stdout.slice(0, options.limit);
					cut = true;
					run.cancel(new Error("output bound reached"));
				}
			},
		},
		run.context,
	);
	if (result.ok) return { exitCode: result.value.exitCode, stdout, stderr: stderr.slice(0, STDERR_MAX), cut };
	if (cut) return { exitCode: 0, stdout, stderr: "", cut };
	context.abortSignal?.throwIfAborted();
	return { exitCode: -1, stdout, stderr: `${argv[0]}: ${result.error.message}`, cut };
}
