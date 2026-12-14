import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { OPENAI_FAST_PRICES } from "./shared/openai-fast-prices.ts";
import { isOpenAIProvider } from "./shared/openai.ts";

const CONFIG_FIELD = "pi-gpt-fast-mode";
type FastTier = "fast" | "priority";
// Both values select Fast on the OpenAI API. Codex normally advertises "priority".
const DEFAULT_FAST_TIER: FastTier = "priority";

export function fastPrices(modelId: string | undefined) {
	return modelId ? OPENAI_FAST_PRICES.get(modelId) : undefined;
}

type JsonObject = Record<string, unknown>;

type PiFileOptions = {
	env?: Record<string, string | undefined>;
	home?: string;
};

function expandHome(input: string, home: string): string {
	if (input === "~") return home;
	if (input.startsWith("~/")) return join(home, input.slice(2));
	return input;
}

function resolvePiFilePath(fileName: string, options: PiFileOptions = {}): string {
	const env = options.env ?? process.env;
	const home = options.home ?? homedir();
	const piDir = env.PI_CODING_AGENT_DIR?.trim();
	if (piDir) return join(resolve(expandHome(piDir, home)), fileName);

	const xdgHome = env.XDG_CONFIG_HOME?.trim()
		? resolve(expandHome(env.XDG_CONFIG_HOME, home))
		: join(home, ".config");
	const xdgCandidates = [join(xdgHome, "pi", "agent", fileName), join(xdgHome, "pi", fileName)];
	for (const candidate of xdgCandidates) {
		if (existsSync(candidate)) return candidate;
	}
	return join(home, ".pi", "agent", fileName);
}

function isJsonObject(value: unknown): value is JsonObject {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(path: string): JsonObject | undefined {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		return isJsonObject(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function loadDefaultEnabled(): boolean {
	const config = readJson(resolvePiFilePath("settings.json"))?.[CONFIG_FIELD];
	return Boolean(
		config &&
		typeof config === "object" &&
		!Array.isArray(config) &&
		(config as JsonObject).enabled === true,
	);
}

function saveEnabled(enabled: boolean): void {
	const path = resolvePiFilePath("settings.json");
	const settings = readJson(path) ?? {};
	const current = settings[CONFIG_FIELD];
	settings[CONFIG_FIELD] = {
		...(current && typeof current === "object" && !Array.isArray(current) ? current : {}),
		enabled,
	};

	mkdirSync(dirname(path), { recursive: true });
	const temporaryPath = `${path}.tmp-${process.pid}`;
	const serialized = `${JSON.stringify(settings, null, 2)}\n`;
	writeFileSync(temporaryPath, serialized, "utf8");
	try {
		renameSync(temporaryPath, path);
	} catch (error) {
		// A settings file projected into the VM as an individual bind mount cannot
		// be replaced with rename(2). Fall back to updating that mounted file in
		// place; normal filesystems retain the safer atomic replacement above.
		if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
		writeFileSync(path, serialized, "utf8");
	} finally {
		rmSync(temporaryPath, { force: true });
	}
}

function modelKey(model: { provider?: string; id?: string } | undefined): string {
	return `${model?.provider}/${model?.id}`;
}

function loadCodexFastTiers(): Map<string, FastTier | null> {
	const home = homedir();
	const codexHome = process.env.CODEX_HOME?.trim() || join(home, ".codex");
	const models = readJson(join(expandHome(codexHome, home), "models_cache.json"))?.models;
	const tiers = new Map<string, FastTier | null>();
	if (!Array.isArray(models)) return tiers;
	for (const model of models as unknown[]) {
		if (!isJsonObject(model) || typeof model.slug !== "string") continue;
		if (Array.isArray(model.service_tiers)) {
			const tier = (model.service_tiers as unknown[])
				.map((tier) => (isJsonObject(tier) ? tier.id : undefined))
				.find((id) => id === "fast" || id === "priority");
			tiers.set(model.slug, tier ?? null);
		} else if (Array.isArray(model.additional_speed_tiers)) {
			tiers.set(
				model.slug,
				model.additional_speed_tiers.includes("fast") ? DEFAULT_FAST_TIER : null,
			);
		}
	}
	return tiers;
}

export default function (pi: ExtensionAPI): void {
	let enabled = loadDefaultEnabled();
	let codexTiers = loadCodexFastTiers();

	function fastTier(model: ExtensionContext["model"]): FastTier | undefined {
		if (!model || !isOpenAIProvider(model.provider)) return undefined;
		if (model.provider === "openai-codex") {
			const advertised = codexTiers.get(model.id);
			// null means Codex explicitly reports no Fast tier; undefined means no metadata.
			if (advertised !== undefined) return advertised ?? undefined;
		}
		return fastPrices(model.id) ? DEFAULT_FAST_TIER : undefined;
	}

	function setFastStatus(ctx: ExtensionContext, state: boolean): void {
		ctx.ui.setStatus(CONFIG_FIELD, state && fastTier(ctx.model) ? "fast" : undefined);
	}

	const announceState = (ctx: ExtensionContext, state: boolean): void => {
		const tier = fastTier(ctx.model);
		if (!state) {
			ctx.ui.notify("GPT Fast mode disabled.", "info");
		} else if (tier) {
			ctx.ui.notify(`GPT Fast mode enabled (service_tier: ${tier}).`, "info");
		} else {
			ctx.ui.notify(
				`GPT Fast mode enabled, but Fast support is not advertised for ${modelKey(ctx.model)}.`,
				"warning",
			);
		}
	};

	const setEnabled = (next: boolean, ctx: ExtensionContext): void => {
		codexTiers = loadCodexFastTiers();
		enabled = next;
		saveEnabled(enabled);
		setFastStatus(ctx, enabled);
	};

	const toggle = async (ctx: ExtensionContext): Promise<void> => {
		setEnabled(!enabled, ctx);
		announceState(ctx, enabled);
	};

	pi.registerCommand("fast", {
		description: "Toggle GPT Fast mode for supported models",
		handler: async (_args, ctx) => toggle(ctx),
	});

	pi.events.on("fast-mode/set-enabled", (data) => {
		const { enabled: next, ctx } = data as { enabled: boolean; ctx: ExtensionContext };
		setEnabled(next, ctx);
	});

	pi.on("session_start", (_event, ctx) => {
		enabled = loadDefaultEnabled();
		codexTiers = loadCodexFastTiers();
		setFastStatus(ctx, enabled);
	});

	pi.on("before_provider_request", (event, ctx) => {
		const model = ctx.model;
		if (!enabled || !model || !event.payload || typeof event.payload !== "object") return;

		const payload = event.payload as Record<string, unknown>;
		if (payload.model !== model.id) return;
		const tier = fastTier(model);
		if (tier) return { ...payload, service_tier: tier };
	});

	pi.on("model_select", (_event, ctx) => {
		codexTiers = loadCodexFastTiers();
		setFastStatus(ctx, enabled);
	});
}
