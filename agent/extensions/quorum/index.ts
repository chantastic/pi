import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Box, Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { loadConfig, QUORUM_CONFIG_PATH, type QuorumConfig } from "./config.ts";
import {
	type QuorumDetails,
	type QuorumPhase,
	type QuorumProgress,
	type QuorumRun,
	resolvePanelModels,
	runQuorum,
} from "./quorum.ts";
import {
	buildSessionSource,
	displayPath,
	findLatestProducedDocument,
	loadDocumentSource,
	type QuorumSource,
	resolveExistingFile,
} from "./source.ts";

const DEFAULT_FOCUS =
	"Infer the artifact's primary objective. Evaluate correctness, coherence, quality, material risks, blind spots, and the highest-leverage next actions.";
const JOB_STATUS_KEY = "quorum-job";

interface ParsedCommand {
	action: "run" | "status" | "cancel" | "help";
	sourceMode: "auto" | "session" | "latest" | "document";
	path?: string;
	focus?: string;
}

interface QuorumJob {
	controller: AbortController;
	ctx: ExtensionCommandContext;
	source: QuorumSource;
	focus: string;
	startedAt: number;
	state: "running" | "cancelling" | "waiting";
	progress?: QuorumProgress;
	run?: QuorumRun;
	timer?: ReturnType<typeof setInterval>;
}

function splitFocus(args: string): { sourcePart: string; focus?: string } {
	const match = args.match(/^(.*?)\s+--\s+([\s\S]+)$/);
	if (!match) return { sourcePart: args.trim() };
	return { sourcePart: match[1].trim(), focus: match[2].trim() || undefined };
}

function parseCommand(args: string, cwd: string): ParsedCommand {
	const trimmed = args.trim();
	if (!trimmed) return { action: "run", sourceMode: "auto" };
	if (trimmed === "status") return { action: "status", sourceMode: "auto" };
	if (trimmed === "cancel" || trimmed === "stop") return { action: "cancel", sourceMode: "auto" };
	if (trimmed === "help" || trimmed === "--help" || trimmed === "-h") {
		return { action: "help", sourceMode: "auto" };
	}

	const { sourcePart, focus: explicitFocus } = splitFocus(trimmed);
	const firstSpace = sourcePart.search(/\s/);
	const first = (firstSpace === -1 ? sourcePart : sourcePart.slice(0, firstSpace)).toLowerCase();
	const rest = firstSpace === -1 ? "" : sourcePart.slice(firstSpace).trim();

	if (first === "session" || first === "current") {
		return { action: "run", sourceMode: "session", focus: (explicitFocus ?? rest) || undefined };
	}
	if (first === "latest") {
		return { action: "run", sourceMode: "latest", focus: (explicitFocus ?? rest) || undefined };
	}
	if (first === "document" || first === "doc" || first === "file") {
		return { action: "run", sourceMode: "document", path: rest || undefined, focus: explicitFocus };
	}

	const existingPath = resolveExistingFile(sourcePart, cwd);
	if (existingPath) {
		return { action: "run", sourceMode: "document", path: existingPath, focus: explicitFocus };
	}

	return { action: "run", sourceMode: "auto", focus: explicitFocus ?? trimmed };
}

function helpText(): string {
	return `# Quorum

Start a background frontier-model review, continue working, and receive unified guidance when it finishes.

- \`/quorum\` — choose latest edited file or current session
- \`/quorum session [focus]\`
- \`/quorum latest [-- focus]\`
- \`/quorum document <path> [-- focus]\`
- \`/quorum <path> [-- focus]\`
- \`/quorum <focus>\` — choose a source, then apply the focus
- \`/quorum status\` — show the active job, model resolution, and inferred latest file
- \`/quorum cancel\` — cancel the active background job

Interactive runs continue in the background. Non-interactive runs wait for completion.

Configuration: \`${QUORUM_CONFIG_PATH}\``;
}

function sendPlainMessage(pi: ExtensionAPI, customType: string, content: string, details?: unknown): void {
	pi.sendMessage({ customType, content, display: true, details });
}

async function selectSourceMode(
	ctx: ExtensionCommandContext,
	latestPath: string | undefined,
): Promise<"session" | "latest" | undefined> {
	if (!latestPath || ctx.mode !== "tui") return "session";
	const latestLabel = `Latest edited file: ${displayPath(latestPath, ctx.cwd)}`;
	const currentLabel = "Current session";
	const selected = await ctx.ui.select("What should quorum review?", [latestLabel, currentLabel]);
	if (selected === latestLabel) return "latest";
	if (selected === currentLabel) return "session";
	return undefined;
}

async function resolveSource(
	parsed: ParsedCommand,
	ctx: ExtensionCommandContext,
	config: QuorumConfig,
): Promise<QuorumSource | undefined> {
	const branch = ctx.sessionManager.getBranch();
	const latestPath = findLatestProducedDocument(branch, ctx.cwd);
	let mode = parsed.sourceMode;

	if (mode === "auto") {
		const selected = await selectSourceMode(ctx, latestPath);
		if (!selected) return undefined;
		mode = selected;
	}

	if (mode === "session") {
		return buildSessionSource(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId(), config.maxSourceChars);
	}

	if (mode === "latest") {
		if (!latestPath) throw new Error("No successful write/edit target was found in the current session");
		return loadDocumentSource(latestPath, ctx.cwd, config.maxSourceChars);
	}

	let path = parsed.path;
	if (!path && ctx.mode === "tui") {
		path = await ctx.ui.input("Document path", latestPath ? displayPath(latestPath, ctx.cwd) : "path/to/document.md");
	}
	if (!path && latestPath) path = latestPath;
	if (!path) throw new Error("Usage: /quorum document <path> [-- focus]");
	return loadDocumentSource(path, ctx.cwd, config.maxSourceChars);
}

function elapsedText(startedAt: number): string {
	const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1_000));
	const minutes = Math.floor(seconds / 60);
	const remainder = seconds % 60;
	return minutes > 0 ? `${minutes}m ${remainder}s` : `${seconds}s`;
}

function phaseLabel(phase: QuorumPhase): string {
	switch (phase) {
		case "independent":
			return "Independent reviews";
		case "deliberation":
			return "Cross-review";
		case "synthesis":
			return "Synthesis";
	}
}

function jobProgressText(job: QuorumJob): string {
	if (job.state === "cancelling") return "Cancelling in-flight model calls…";
	if (job.state === "waiting") return "Complete · waiting for the current agent run to settle";
	if (!job.progress) return "Starting model calls…";
	const { completed, total, succeeded, current } = job.progress;
	const success = completed > 0 ? ` · ${succeeded} succeeded` : "";
	const active = job.progress.phase === "synthesis" && current ? ` · chair: ${current}` : "";
	return `${phaseLabel(job.progress.phase)}: ${completed}/${total}${success}${active}`;
}

function jobStatusText(job: QuorumJob): string {
	if (job.state === "waiting") return `quorum: complete · ${elapsedText(job.startedAt)}`;
	if (job.state === "cancelling") return "quorum: cancelling";
	if (!job.progress) return `quorum: starting · ${elapsedText(job.startedAt)}`;
	return `quorum: ${job.progress.phase} ${job.progress.completed}/${job.progress.total} · ${elapsedText(job.startedAt)}`;
}

function updateJobUi(job: QuorumJob): void {
	job.ctx.ui.setStatus(JOB_STATUS_KEY, jobStatusText(job));
	job.ctx.ui.setWidget(
		JOB_STATUS_KEY,
		[
			`QUORUM · ${job.source.label} · ${elapsedText(job.startedAt)}`,
			jobProgressText(job),
			job.state === "waiting" ? "Guidance will appear as soon as Pi is idle." : "Continue working · /quorum cancel to stop",
		],
		{ placement: "belowEditor" },
	);
}

function clearJobUi(ctx: ExtensionContext): void {
	ctx.ui.setStatus(JOB_STATUS_KEY, undefined);
	ctx.ui.setWidget(JOB_STATUS_KEY, undefined);
}

function stopJobTimer(job: QuorumJob): void {
	if (job.timer) clearInterval(job.timer);
	job.timer = undefined;
}

function activeJobMarkdown(job: QuorumJob): string {
	return [
		"## Active job",
		`- Source: \`${job.source.label}\``,
		`- State: ${job.state}`,
		`- Progress: ${jobProgressText(job)}`,
		`- Elapsed: ${elapsedText(job.startedAt)}`,
	].join("\n");
}

function statusText(config: QuorumConfig, ctx: ExtensionCommandContext, activeJob?: QuorumJob): string {
	const resolved = resolvePanelModels(ctx, config);
	const latest = findLatestProducedDocument(ctx.sessionManager.getBranch(), ctx.cwd);
	const lines = [
		"# Quorum status",
		"",
		activeJob ? activeJobMarkdown(activeJob) : "No active background job.",
		"",
		`Config: \`${QUORUM_CONFIG_PATH}\``,
		`Reasoning: \`${config.reasoningEffort}\``,
		`Minimum panelists: ${config.minimumPanelists}`,
		`Source limit: ${config.maxSourceChars.toLocaleString()} characters`,
		`Latest edited file: ${latest ? `\`${displayPath(latest, ctx.cwd)}\`` : "none inferred"}`,
		"",
		"## Resolved panel",
		...resolved.panels.map(
			(panel) =>
				`- **${panel.label}**: \`${panel.model.provider}/${panel.model.id}\` (requested \`${panel.requested}\`)`,
		),
	];
	if (resolved.missing.length > 0) {
		lines.push("", "## Unavailable", ...resolved.missing.map((item) => `- ${item}`));
	}
	return lines.join("\n");
}

function isAbort(error: unknown): boolean {
	return error instanceof DOMException
		? error.name === "AbortError"
		: error instanceof Error && (error.name === "AbortError" || /cancelled|aborted/i.test(error.message));
}

function contentString(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block: any) => block?.type === "text" && typeof block.text === "string")
		.map((block: any) => block.text)
		.join("\n");
}

function formatTokens(value: number): string {
	if (value < 1_000) return String(value);
	if (value < 1_000_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}k`;
	return `${(value / 1_000_000).toFixed(1)}M`;
}

export default function quorumExtension(pi: ExtensionAPI) {
	let activeJob: QuorumJob | undefined;
	let disposed = false;

	function publishRun(job: QuorumJob, ctx: ExtensionContext): void {
		if (disposed || activeJob !== job || !job.run) return;
		stopJobTimer(job);
		pi.sendMessage({
			customType: "quorum",
			content: job.run.guidance,
			display: true,
			details: job.run.details,
		});
		clearJobUi(ctx);
		activeJob = undefined;
		ctx.ui.notify(
			`Quorum complete: ${job.run.details.panel.filter((panel) => panel.initial).length} panelists, $${
				job.run.details.usage.cost.toFixed(4)
			}`,
			"info",
		);
	}

	function launchBackgroundJob(
		ctx: ExtensionCommandContext,
		config: QuorumConfig,
		source: QuorumSource,
		focus: string,
	): void {
		const job: QuorumJob = {
			controller: new AbortController(),
			ctx,
			source,
			focus,
			startedAt: Date.now(),
			state: "running",
		};
		activeJob = job;
		updateJobUi(job);
		job.timer = setInterval(() => {
			if (!disposed && activeJob === job) updateJobUi(job);
		}, 1_000);
		job.timer.unref?.();

		void runQuorum(ctx, config, source, focus, job.controller.signal, (progress) => {
			if (disposed || activeJob !== job) return;
			job.progress = progress;
			updateJobUi(job);
		})
			.then((run) => {
				if (disposed || activeJob !== job) return;
				job.run = run;
				stopJobTimer(job);
				if (ctx.isIdle()) {
					publishRun(job, ctx);
					return;
				}
				job.state = "waiting";
				updateJobUi(job);
				ctx.ui.notify("Quorum complete; guidance will appear when the current agent run settles", "info");
			})
			.catch((error) => {
				if (disposed || activeJob !== job) return;
				stopJobTimer(job);
				clearJobUi(ctx);
				activeJob = undefined;
				if (isAbort(error)) ctx.ui.notify("Quorum cancelled", "info");
				else ctx.ui.notify(`Quorum failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			});

		ctx.ui.notify(`Quorum started in the background for ${source.label}`, "info");
	}

	pi.registerMessageRenderer("quorum", (message, { expanded, outputPad }, theme) => {
		const details = message.details as QuorumDetails | undefined;
		const box = new Box(outputPad, 1, (text) => theme.bg("customMessageBg", text));
		const container = new Container();
		const successful = details?.panel.filter((panel) => panel.initial).length ?? 0;
		const total = details?.panel.length ?? 0;
		const cost = details ? ` • $${details.usage.cost.toFixed(4)}` : "";
		const source = details ? ` • ${details.source.label}` : "";
		container.addChild(
			new Text(
				theme.fg("accent", theme.bold("QUORUM")) +
					theme.fg(
						"muted",
						details ? ` • ${successful}/${total} panelists • chair: ${details.chair}${cost}${source}` : "",
					),
				0,
				0,
			),
		);
		container.addChild(new Spacer(1));
		container.addChild(new Markdown(contentString(message.content), 0, 0, getMarkdownTheme()));

		if (expanded && details) {
			container.addChild(new Spacer(1));
			container.addChild(
				new Text(
					theme.fg(
						"dim",
						`Usage: ↑${formatTokens(details.usage.input)} ↓${formatTokens(details.usage.output)} R${
							formatTokens(details.usage.cacheRead)
						} W${formatTokens(details.usage.cacheWrite)}${
							details.usage.reasoning ? ` reasoning:${formatTokens(details.usage.reasoning)}` : ""
						}`,
					),
					0,
					0,
				),
			);
			for (const panel of details.panel) {
				const sections = [
					`## ${panel.label} · \`${panel.model}\``,
					panel.error
						? `**Independent review failed:** ${panel.error}`
						: `### Independent review\n${panel.initial ?? "Unavailable"}`,
					panel.deliberationError
						? `### Cross-review failed\n${panel.deliberationError}`
						: `### Reconsidered position\n${panel.deliberation ?? "Unavailable"}`,
				];
				container.addChild(new Spacer(1));
				container.addChild(new Markdown(sections.join("\n\n"), 0, 0, getMarkdownTheme()));
			}
		}

		box.addChild(container);
		return box;
	});

	pi.on("agent_settled", (_event, ctx) => {
		if (activeJob?.state === "waiting" && activeJob.run && ctx.isIdle()) publishRun(activeJob, ctx);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		disposed = true;
		if (activeJob) {
			activeJob.controller.abort();
			stopJobTimer(activeJob);
			activeJob = undefined;
		}
		ctx.ui.setStatus(JOB_STATUS_KEY, undefined);
		ctx.ui.setWidget(JOB_STATUS_KEY, undefined);
	});

	pi.registerCommand("quorum", {
		description: "Start a background review with a deliberating frontier-model panel",
		getArgumentCompletions: (prefix) => {
			const items = ["session", "latest", "document", "status", "cancel", "help"]
				.filter((value) => value.startsWith(prefix))
				.map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const parsed = parseCommand(args, ctx.cwd);
			if (parsed.action === "help") {
				sendPlainMessage(pi, "quorum-help", helpText());
				return;
			}
			if (parsed.action === "cancel") {
				if (!activeJob) {
					ctx.ui.notify("No active Quorum job", "info");
					return;
				}
				if (activeJob.run) {
					const job = activeJob;
					activeJob = undefined;
					stopJobTimer(job);
					clearJobUi(ctx);
					ctx.ui.notify("Completed Quorum guidance discarded", "info");
					return;
				}
				activeJob.state = "cancelling";
				activeJob.controller.abort();
				updateJobUi(activeJob);
				return;
			}

			let config: QuorumConfig;
			try {
				config = loadConfig();
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
				return;
			}

			if (parsed.action === "status") {
				sendPlainMessage(pi, "quorum-status", statusText(config, ctx, activeJob));
				return;
			}
			if (activeJob) {
				ctx.ui.notify(`Quorum is already running for ${activeJob.source.label}; use /quorum cancel first`, "warning");
				return;
			}

			await ctx.waitForIdle();
			if (activeJob) {
				ctx.ui.notify(`Quorum is already running for ${activeJob.source.label}`, "warning");
				return;
			}

			let source: QuorumSource | undefined;
			try {
				source = await resolveSource(parsed, ctx, config);
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
				return;
			}
			if (!source) {
				ctx.ui.notify("Quorum cancelled", "info");
				return;
			}

			const focus = parsed.focus?.trim() || DEFAULT_FOCUS;
			if (ctx.mode === "tui") {
				launchBackgroundJob(ctx, config, source, focus);
				return;
			}

			try {
				const run = await runQuorum(ctx, config, source, focus, new AbortController().signal);
				pi.sendMessage({ customType: "quorum", content: run.guidance, display: true, details: run.details });
				ctx.ui.notify(
					`Quorum complete: ${run.details.panel.filter((panel) => panel.initial).length} panelists, $${
						run.details.usage.cost.toFixed(4)
					}`,
					"info",
				);
			} catch (error) {
				ctx.ui.notify(`Quorum failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			}
		},
	});
}
