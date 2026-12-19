import { parseColor } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import { planWindows } from "../subscription-usage/src/data.ts";
import { modelLabel, renderSubscriptionUsage } from "./session-footer.ts";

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
