import { count, join, object, text, tokens } from "./shared.ts";
import type { ToolFormatter } from "./types.ts";

const webSearch: ToolFormatter = {
	tools: ["web_search"],
	call: (args) => {
		const urls = Array.isArray(args.urls) ? args.urls.filter(text).length : 0;
		return {
			label: "web search",
			subject: join(args.query, urls ? count(urls, "supplied URL") : ""),
		};
	},
	result(result, context) {
		const sources = object(result.details).sources;
		return {
			summary: join(
				Array.isArray(sources) && sources.length ? count(sources.length, "source") : "",
				tokens(context.tokens),
			),
		};
	},
	unavailableSummary: "~? tokens",
};

export default webSearch;
