import type { ExtensionAPI, ToolRendererResolver } from "@earendil-works/pi-coding-agent";

import { onTestFinished, expect, it, vi } from "vitest";
import chrome from "./index.ts";
vi.mock("./session-footer.ts", () => ({ default: vi.fn() }));
vi.mock("./welcome-header.ts", () => ({ default: vi.fn() }));
vi.mock("./bash-usage.ts", () => ({
	installBashUsage: () => () => undefined,
	usageLabels: () => [],
}));
vi.mock("./tool-layout.ts", () => ({ installToolGrouping: () => () => {}, CHROME_TOOL: Symbol() }));

function message(...parts: string[]) {
	return { content: parts.map((text) => ({ type: "text", text })) };
}
function done(...parts: string[]) {
	return { type: "done", reason: "stop", message: message(...parts) };
}
function setup(name: string) {
	const stream = vi.fn().mockReturnValue([done("Find\nfiles")]);
	const session = {
		mode: "tui",
		modelRegistry: { find: vi.fn(() => ({})), stream },
		sessionManager: {
			getBranch: () => [
				{ type: "message", message: { role: "user", content: "Locate tests" } },
				{ type: "message", message: { role: "toolResult", content: "private" } },
				{
					type: "message",
					message: {
						role: "assistant",
						content: [
							{ type: "thinking", thinking: "private" },
							{ type: "text", text: "Checking now" },
						],
					},
				},
			],
		},
	};
	let resolve!: ToolRendererResolver;
	chrome({
		registerMarkdownTransformer() {},
		on(event: string, handler: (...args: unknown[]) => void) {
			if (event === "session_start") handler({}, session);
			if (event === "session_shutdown") onTestFinished(() => handler({}, session));
		},
		registerToolRenderer(resolver: ToolRendererResolver) {
			resolve = resolver;
		},
	} as unknown as ExtensionAPI);
	const render = resolve(name, () => undefined)!.renderCall!;
	const context = {
		state: { result: { content: [] } },
		cwd: process.cwd(),
		toolCallId: "call",
		argsComplete: true,
		executionStarted: true,
		isPartial: true,
		expanded: false,
		invalidate: vi.fn(),
		keyHint: () => "expand",
	};
	const theme = {
		getBgAnsi: () => "",
		bg: (_: string, s: string) => s,
		bold: (s: string) => s,
		fg: (_: string, s: string) => s,
	};
	function show(code: string, width = 180) {
		return render(
			{ [name === "bash" ? "command" : "code"]: code },
			theme as unknown as Parameters<typeof render>[1],
			context as unknown as Parameters<typeof render>[2],
		)
			.render(width)
			.map((line) => line.trimEnd())
			.join("\n")
			.trim();
	}
	return { show, stream, context, find: session.modelRegistry.find };
}

it.each([
	["bash", "cd tests\nls"],
	["codemode", "x".repeat(121)],
])("summarizes %s once and preserves expansion", async (name, code) => {
	const { show, stream, context, find } = setup(name);
	expect(show(code)).toContain("…");
	expect(find).toHaveBeenCalledWith("openai-codex", "gpt-6-luna");
	await vi.waitFor(() => expect(context.invalidate).toHaveBeenCalled());
	context.isPartial = false;
	expect(show(code)).toContain("Find files");
	expect(show(code)).not.toContain("expand");
	context.expanded = true;
	expect(show(code).replaceAll("\n  ", "\n")).toContain(code);
	expect(stream).toHaveBeenCalledTimes(1);
	expect(stream.mock.calls[0][2]).toMatchObject({
		reasoningEffort: "low",
		serviceTier: "priority",
	});
	const input = stream.mock.calls[0][1].messages[0].content;
	expect(input).toContain("Locate tests");
	expect(input).toContain("Checking now");
	expect(input).not.toContain("private");
});

it.each(["bash", "codemode"])("keeps the entire %s description on resize", async (name) => {
	const { show, stream, context } = setup(name);
	const description =
		"List the 10 longest TypeScript files in the extensions directory by line count";
	stream.mockReturnValueOnce([done(description)]);
	const code = "cd tests\nls";
	show(code);
	await vi.waitFor(() => expect(context.invalidate).toHaveBeenCalled());
	context.isPartial = false;
	const [heading, ...rest] = show(code, 55).split("\n");
	expect(heading).not.toContain("List");
	for (const line of rest) expect(line).toMatch(/^  \S/);
	expect(rest.map((line) => line.slice(2)).join(" ")).toBe(description);
	expect(show(code, 180).split("\n")[0]).toContain(description);
	expect(stream).toHaveBeenCalledTimes(1);
});

it.each([" ", "\n", "blocks"])(
	"collapses a repeated summary separated by %j",
	async (separator) => {
		const { show, stream, context } = setup("bash");
		const phrase = "Commit and push Chrome summary rendering changes to origin/main";
		const parts = separator === "blocks" ? [phrase, phrase] : [phrase + separator + phrase];
		stream.mockReturnValueOnce([done(...parts)]);
		const code = "git commit\ngit push";
		show(code);
		await vi.waitFor(() => expect(context.invalidate).toHaveBeenCalled());
		context.isPartial = false;
		const output = show(code, 150);
		expect(output.split(phrase)).toHaveLength(2);
		expect(output.split("\n")[0]).toContain(phrase);
	},
);

it("summarizes even short bash commands", async () => {
	const { show, stream, context } = setup("bash");
	show("ls");
	await vi.waitFor(() => expect(context.invalidate).toHaveBeenCalled());
	expect(show("ls")).toContain("Find files");
	expect(stream).toHaveBeenCalledTimes(1);
});

it("renders partial text before the summary finishes even after the tool exits", async () => {
	const { show, stream, context } = setup("bash");
	let finish!: () => void;
	const gate = new Promise<void>((resolve) => {
		finish = resolve;
	});
	async function* events() {
		yield { type: "text_delta", partial: message("Find") };
		await gate;
		yield done("Find files");
	}
	stream.mockReturnValueOnce(events());
	show("ls");
	context.isPartial = false;
	await vi.waitFor(() => expect(show("ls")).toContain("Find"));
	expect(show("ls")).not.toContain("Find files");
	finish();
	await vi.waitFor(() => expect(show("ls")).toContain("Find files"));
	expect(context.invalidate).toHaveBeenCalledTimes(2);
});
it("still skips short codemode calls", () => {
	const { show, stream } = setup("codemode");
	show("return 1");
	expect(stream).not.toHaveBeenCalled();
});

it("skips empty commands, replay and incomplete input", () => {
	const { show, stream, context } = setup("bash");
	show("  ");
	context.executionStarted = false;
	show("cd tests\nls");
	context.isPartial = false;
	expect(show("cd tests\nls")).toContain("cd tests");
	expect(stream).not.toHaveBeenCalled();
});

it("restores native rendering on failure", async () => {
	const { show, stream, context } = setup("bash");
	stream.mockReturnValueOnce([{ type: "error" }]);
	show("cd tests\nls");
	await vi.waitFor(() => expect(context.invalidate).toHaveBeenCalled());
	expect(show("cd tests\nls")).toContain("cd tests");
});
