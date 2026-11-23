import { body, count, items, join, text, tokens } from "./shared.ts";
import type { ToolFormatter } from "./types.ts";

function pageLabel(value: unknown): string {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? `tab ${value}`
		: "";
}

/** A path can contain credentials too; only display the host, never the full URL. */
function site(value: unknown): string {
	const url = text(value);
	if (!url) return "project URL";
	if (url === "about:blank") return url;
	try {
		const parsed = new URL(url);
		if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.host;
	} catch {
		// An incomplete URL can arrive while the arguments are still streaming.
	}
	return "custom URL";
}

// Some versions return both structured fields and a human-readable status.
function responseText(result: Parameters<typeof body>[0]): string {
	return body({ content: result.content }) || body(result);
}

const traceTools = ["start", "stop"].map((action): ToolFormatter => ({
	tools: [`mcp__chrome_devtools__performance_${action}_trace`],
	call: (args) => ({
		label: `browser ${action} trace`,
		subject: join(
			pageLabel(args.pageId),
			action === "start" && args.reload === false ? "no reload" : "",
			action === "start" && args.autoStop === false ? "manual stop" : "",
			action === "start" && args.ignoreCache === true && args.reload !== false ? "cold reload" : "",
		),
	}),
	result(result, context) {
		const output = responseText(result);
		const state = /^The performance trace is being recorded\./m.test(output)
			? "recording"
			: /^The performance trace has been stopped\.$/m.test(output)
				? "recorded"
				: "";
		const saved = /^The raw trace data was saved to /m.test(output);
		return {
			summary: join(
				state,
				saved ? "trace saved" : "",
				state || saved ? "" : tokens(context.tokens),
			),
		};
	},
}));

const browser: ToolFormatter[] = [
	{
		tools: ["mcp__chrome_devtools__new_page"],
		call: (args) => ({
			label: "browser open tab",
			subject: join(site(args.url), args.background === true ? "background" : ""),
		}),
		result(result, context) {
			const pages = items(result, ["pages"]);
			const list = responseText(result).match(/^## Pages\s*\n((?:\d+: [^\n]+(?:\n|$))+)/m);
			const total = pages?.length ?? list?.[1].trimEnd().split("\n").length;
			return {
				summary: total === undefined ? tokens(context.tokens) : `${count(total, "tab")} open`,
			};
		},
	},
	{
		tools: ["mcp__chrome_devtools__evaluate_script"],
		call: (args) => ({
			label: "browser evaluate",
			subject: join(
				pageLabel(args.pageId),
				text(args.sourcePath)
					? "from file"
					: args.format === "script"
						? "inline script"
						: "inline function",
				Array.isArray(args.args) && args.args.length ? count(args.args.length, "argument") : "",
			),
		}),
		result(result, context) {
			return {
				summary: /^Script ran on page\. Output saved to /m.test(responseText(result))
					? "output saved"
					: tokens(context.tokens),
			};
		},
		unavailableSummary: "~? tokens",
	},
	...traceTools,
];

export default browser;
