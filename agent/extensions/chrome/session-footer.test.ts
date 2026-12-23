import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { parseColor, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { planWindows } from "../subscription-usage/src/data.ts";
import registerSessionFooter, { modelLabel, renderSubscriptionUsage } from "./session-footer.ts";

async function setup(cwd: string, root?: string) {
	const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => void>();
	const events = new Map<string, (data: unknown) => void>();
	const statuses = new Map<string, string>();
	const requestRender = vi.fn();
	let render: (width: number) => readonly string[] = () => [];
	const pi = {
		on: handlers.set.bind(handlers),
		events: { on: events.set.bind(events) },
		exec: vi.fn(async (_command: string, args: string[]) =>
			root && args.includes("--show-toplevel")
				? { code: 0, stdout: `${root}\n${root}/.git\n${root}/.git\n` }
				: { code: 1, stdout: "" },
		),
	};
	const ctx = {
		mode: "tui",
		cwd,
		model: {
			id: "gpt-5.4",
			provider: "openai-codex",
			reasoning: true,
			cost: { input: 2.5, output: 15 },
		},
		thinkingLevel: "high",
		getContextUsage: () => ({ percent: 12.3 }),
		sessionManager: { getEntries: () => [], getLeafId: () => null },
		ui: {
			setFooter(factory: Parameters<ExtensionContext["ui"]["setFooter"]>[0]) {
				if (!factory) return;
				({ render } = factory(
					{ requestRender } as unknown as Parameters<typeof factory>[0],
					{
						fg: (_color: string, text: string) => text,
						style: (text: string) => text,
					} as unknown as Parameters<typeof factory>[1],
					{
						getGitBranch: () => null,
						getAvailableProviderCount: () => 1,
						getExtensionStatuses: () => statuses,
						onBranchChange: () => () => {},
					},
				));
			},
		},
	} as unknown as ExtensionContext;
	registerSessionFooter(pi as unknown as ExtensionAPI);
	handlers.get("session_start")?.({}, ctx);
	events.get("subscription-usage/status/v1")?.({
		status: "ready",
		windows: [{ kind: "weekly", usedPercent: 42 }],
	});
	await Promise.resolve();
	return { line: (width: number) => render(width)[0], statuses };
}

const root = join(homedir(), "projects", "sample-footer-repo");
const cwd = join(root, "a-long-subdirectory");

describe("responsive session footer", () => {
	it("drops rates and session cost before shortening the working directory", async () => {
		const { line } = await setup(cwd, root);
		expect(line(100)).toMatch(
			/^~\/pr\/sample-footer-repo\/a-long-subdirectory \| 12\.3% \| \$0\.00 +gpt-5\.4 high \$2\.50\/\$15 42%$/,
		);
		expect(line(80)).toMatch(
			/^~\/pr\/sample-footer-repo\/a-long-subdirectory \| 12\.3% \| \$0\.00 +gpt-5\.4 high 42%$/,
		);
		expect(line(70)).toMatch(
			/^~\/pr\/sample-footer-repo\/a-long-subdirectory \| 12\.3% +gpt-5\.4 high 42%$/,
		);
		expect(line(50)).toMatch(/^sample-footer-repo \| 12\.3% +gpt-5\.4 high 42%$/);
	});

	it("reduces each path component to one grapheme outside Git", async () => {
		const { line } = await setup("/projects/界面/e\u0301quipe/a-long-subdirectory");
		expect(line(42)).toMatch(/^\/p\/界\/e\u0301\/a \| 12\.3% +gpt-5\.4 high 42%$/);
		for (let width = 1; width <= 100; width++) {
			expect(visibleWidth(line(width))).toBeLessThanOrEqual(width);
		}
	});

	it("appends a plus to the model name only while fast mode is active", async () => {
		const { line, statuses } = await setup(cwd, root);
		statuses.set("pi-gpt-fast-mode", "fast");
		expect(line(100)).toContain("gpt-5.4+ high");
		expect(line(100)).not.toContain(" fast ");
		expect(line(50)).toContain("gpt-5.4+ high 42%");
		statuses.delete("pi-gpt-fast-mode");
		expect(line(50)).toContain("gpt-5.4 high 42%");
	});
});

it("includes the version after a named GPT variant", () => {
	expect(modelLabel("openai-codex", "gpt-6.2-sol")).toBe("sol 6.2");
	expect(modelLabel("openai", "gpt-6.2-astra")).toBe("astra 6.2");
	expect(modelLabel("openai", "gpt-5.4")).toBe("gpt-5.4");
	expect(modelLabel("anthropic", "claude-sonnet-4-5")).toBe("claude-sonnet-4-5");
});

const now = Date.UTC(2026, 0, 5, 12);
const weekly = { used_percent: 17, limit_window_seconds: 604800 };
const fiveHour = {
	used_percent: 29,
	limit_window_seconds: 18000,
	reset_at: now / 1000 + 1800,
};

function render(primary: typeof weekly, secondary?: typeof weekly) {
	const windows = planWindows({
		rate_limit: { primary_window: primary, secondary_window: secondary },
	});
	const theme = {
		fg: vi.fn((_color, text) => text),
		style: vi.fn((text, _style) => text),
	};
	const text = renderSubscriptionUsage(
		{ v: 1, status: "ready", windows, availableResets: 1 },
		false,
		theme,
		now,
	);
	return { text, theme };
}

it("shows the five-hour window in purple to the left of the blue weekly window", () => {
	const { text, theme } = render(weekly, fiveHour);
	expect(text).toBe("29% 30m 17% [1]");
	expect(theme.style).toHaveBeenNthCalledWith(1, "29% 30m", { fg: parseColor("#c084fc") });
	expect(theme.style).toHaveBeenNthCalledWith(2, "17%", { fg: parseColor("#60a5fa") });
});

it("preserves weekly-only display and ignores windows of other lengths", () => {
	expect(render(weekly).text).toBe("17% [1]");
	expect(render({ ...fiveHour, limit_window_seconds: 3600 }, weekly).text).toBe("17% [1]");
});

it("shows the five-hour window even when there is no weekly window", () => {
	expect(render(fiveHour).text).toBe("29% 30m");
});
