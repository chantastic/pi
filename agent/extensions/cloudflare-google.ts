// Gemini through Cloudflare AI Gateway's native Google AI Studio route.
//
// Why not models.json: pi's google-generative-ai client requires an API key and
// ignores the cloudflare-ai-gateway credential, and custom providers don't fill
// {CLOUDFLARE_ACCOUNT_ID}/{CLOUDFLARE_GATEWAY_ID}. The gateway's OpenAI-compatible
// /compat route works but drops Gemini thought signatures, breaking tool calls.
//
// Reuses the cloudflare-ai-gateway credential in auth.json. Google access comes
// from the gateway (unified billing or a stored key), so x-goog-api-key is a dummy.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	let cred: { key?: string; env?: Record<string, string> } | undefined;
	try {
		cred = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"))["cloudflare-ai-gateway"];
	} catch {
		return;
	}
	const key = cred?.key;
	const account = cred?.env?.CLOUDFLARE_ACCOUNT_ID ?? process.env.CLOUDFLARE_ACCOUNT_ID;
	const gateway = cred?.env?.CLOUDFLARE_GATEWAY_ID ?? process.env.CLOUDFLARE_GATEWAY_ID;
	if (!key || !account || !gateway) return;

	pi.registerProvider("cloudflare-google", {
		name: "Cloudflare AI Gateway (Google)",
		api: "google-generative-ai",
		baseUrl: `https://gateway.ai.cloudflare.com/v1/${account}/${gateway}/google-ai-studio/v1beta`,
		apiKey: "unused",
		headers: { "cf-aig-authorization": `Bearer ${key}` },
		models: [
			{
				id: "gemini-4-carbon",
				name: "gemini 4 carbon",
				reasoning: true,
				input: ["text", "image"],
				cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 },
				contextWindow: 1048576,
				maxTokens: 32768,
				thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
				inputLimits: {
					maxRequestBytes: 20971520,
					images: { maxPerRequest: 3600, resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 } },
				},
			},
			{
				id: "gemini-4-neon",
				name: "gemini 4 neon",
				reasoning: true,
				input: ["text", "image"],
				cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
				contextWindow: 1048576,
				maxTokens: 65536,
				thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null },
				inputLimits: {
					maxRequestBytes: 20971520,
					images: { maxPerRequest: 3600, resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 } },
				},
			},
		],
	});
}
