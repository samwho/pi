import { describe, expect, it } from "vitest";
import { toolFormatter } from "./formatters/index.ts";
import { resultStats, type Result } from "./render.ts";

const loki = "mcp__grafana__query_loki_logs";
const metadata = "mcp__grafana__list_prometheus_metric_metadata";
const browser = (method: string) => `mcp__chrome_devtools__${method}`;
const output = (text: string): Result => ({ content: [{ type: "text", text }] });
const heading = (name: string, args: Record<string, unknown>) =>
	toolFormatter(name)?.call?.(args, { name });

describe("recent tool renderers", () => {
	it("summarizes web searches with source counts, not source URLs", () => {
		expect(
			heading("web_search", { query: "Pi extensions", urls: ["https://example.com?token=x"] }),
		).toEqual({ label: "web search", subject: "Pi extensions · 1 supplied URL" });
		expect(
			resultStats("web_search", { ...output("Results"), details: { sources: [{ url: "hidden" }] } })
				?.summary,
		).toMatch(/^1 source · ~\d+ tokens$/);
		expect(resultStats("web_search", output("Results"))?.summary).toMatch(/^~\d+ tokens$/);
	});

	it("shows the Loki selector and controls without exposing filter terms or label values", () => {
		expect(
			heading(loki, {
				logql: ' {app="secret",env=~`prod|dev`} |= "secret line"',
				startRfc3339: "now-30m",
				endRfc3339: "now",
				format: "compact",
				limit: 50,
			}),
		).toEqual({
			label: "grafana Loki",
			subject: '{app="…",env=~`…`} · range · now-30m → now · compact · limit 50',
		});
		expect(heading(loki, { logql: "secret phrase" })?.subject).toBe("range");
	});

	it.each([
		[{ data: [{ line: "private" }, { timestamp: "1", labels: {} }] }, "2 lines"],
		[{ data: [] }, "0 lines"],
		[
			{
				data: [],
				streams: [{ lines: [{ line: "private" }] }, { lines: [{}, {}] }],
				metadata: { resultsTruncated: true },
			},
			"3 lines · 2 streams · truncated",
		],
		[{ data: [{ value: 0 }, { values: [{ value: 4 }, { value: 8 }] }] }, "2 series · 3 samples"],
	])("counts Loki payloads (%j)", (value, summary) => {
		expect(resultStats(loki, output(JSON.stringify(value)))?.summary).toBe(summary);
	});

	it("does not count unknown results or missing historical Loki payloads as empty", () => {
		expect(
			resultStats(loki, { structuredContent: { data: [], streams: [{ bad: true }] } })?.summary,
		).toMatch(/^~\d+ tokens$/);
		expect(toolFormatter(loki)?.unavailableSummary).toBe("? lines / samples");
	});

	it("counts metric metadata keys, not their records or help strings", () => {
		expect(
			resultStats(metadata, {
				structuredContent: { requests_total: [{ help: "hidden" }, { type: "counter" }] },
			})?.summary,
		).toBe("1 metric");
		expect(heading(metadata, { metric: "requests_total" })?.subject).toBe("requests_total");
	});

	it("shows browser tab context without URLs, source or result paths", () => {
		const open = browser("new_page");
		expect(
			heading(open, {
				url: "https://user:pass@example.com/private?a=secret#frag",
				background: true,
			})?.subject,
		).toBe("example.com · background");
		expect(
			resultStats(open, output("## Pages\n1: example.com\n2: about:blank [selected]"))?.summary,
		).toBe("2 tabs open");

		const evaluate = browser("evaluate_script");
		expect(
			heading(evaluate, { pageId: 0, function: "private script", args: ["private"] })?.subject,
		).toBe("tab 0 · inline function · 1 argument");
		expect(
			resultStats(evaluate, {
				...output("Script ran on page. Output saved to /private/file."),
				structuredContent: { pageId: 0 },
			})?.summary,
		).toBe("output saved");
	});

	it("uses reported trace state rather than inferring success from the arguments", () => {
		const start = browser("performance_start_trace");
		const stop = browser("performance_stop_trace");
		expect(heading(start, { pageId: 2, reload: false, autoStop: false })?.subject).toBe(
			"tab 2 · no reload · manual stop",
		);
		expect(
			resultStats(
				start,
				output("The performance trace is being recorded. Use performance_stop_trace to stop it."),
			)?.summary,
		).toBe("recording");
		expect(
			resultStats(
				stop,
				output(
					"The performance trace has been stopped.\nThe raw trace data was saved to /private/file.",
				),
			)?.summary,
		).toBe("recorded · trace saved");
		expect(
			resultStats(stop, output("Unexpected response"), { filePath: "/private/file" })?.summary,
		).toMatch(/^~\d+ tokens$/);
	});

	it("counts returned Cloud commands and Linear projects/updates but not totals", () => {
		const commands = "mcp__laravel_cloud__list-commands";
		expect(
			heading(commands, { environment_id: "abcdef1234567890abcdef1234567890", page: 2 })?.subject,
		).toBe("env #abcdef12 · page 2");
		expect(
			resultStats(commands, {
				structuredContent: {
					data: [{ command: "private" }],
					meta: { current_page: 2, last_page: 4 },
				},
			})?.summary,
		).toBe("1 command · more available");
		expect(
			resultStats("mcp__linear__list_projects", {
				structuredContent: { projects: [], hasNextPage: false },
			})?.summary,
		).toBe("0 projects");
		const updates = "mcp__linear__get_status_updates";
		expect(
			resultStats(updates, {
				structuredContent: { statusUpdates: [{ body: "private" }], hasNextPage: true },
			})?.summary,
		).toBe("1 update · more available");
		expect(
			resultStats(updates, output('{"statusUpdate":{"health":"atRisk","body":"private"}}'), {
				id: "some-id",
			})?.summary,
		).toMatch(/^at risk · ~\d+ tokens$/);
	});
});
