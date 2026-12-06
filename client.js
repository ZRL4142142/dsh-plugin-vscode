/**
 * Client half of the VS Code plugin: a `vscode` page type in the right sidebar.
 *
 * The body polls the Host's status route, shows installation progress and the
 * license prompt, and mounts one unsandboxed iframe once the server is ready.
 * The connection token arrives only through the index injection
 * (`__DSH_VSCODE_CONFIG__`), which the Host renders for authenticated pages.
 */
window.__ModuleLoader__.load({
	id: "dsh-plugin-vscode",
	factory(require) {
		const React = require("react");
		const h = React.createElement;
		const { useEffect, useState } = React;

		const ID = "dsh-plugin-vscode";
		const KIND = "vscode";
		const NS = "dsh-vscode";
		/** Statuses that wait for the user instead of changing on their own. */
		const WAITING = new Set(["needs-license", "missing", "unsupported", "failed", "stale"]);
		const BUSY_INTERVAL_MS = 1000;
		const IDLE_INTERVAL_MS = 1500;

		const zh = {
			"title": "VS Code",
			"guide.title": "VS Code",
			"guide.description": "在对话旁打开 VS Code 编辑器",
			"starting": "正在启动 VS Code…",
			"starting.hint": "首次启动需要一点时间",
			"downloading": "正在下载 VS Code Server…",
			"extracting": "正在解压 VS Code Server…",
			"needsLicense.title": "需要先接受许可条款",
			"needsLicense.body": "VS Code Server 由 Microsoft 提供，首次使用前需要接受它的许可条款和隐私声明。",
			"needsLicense.license": "许可条款",
			"needsLicense.privacy": "隐私声明",
			"needsLicense.accept": "同意并继续",
			"missing.title": "VS Code Server 还没有安装",
			"missing.body": "点击下载适用于本机的版本（约 250 MB）。",
			"missing.download": "下载",
			"unsupported": "Microsoft 没有提供适用于 {platform} 的 VS Code Server",
			"failed.title": "VS Code 服务没有启动",
			"failed.retry": "重试",
			"stale": "页面还没拿到 VS Code 的连接信息，请刷新页面",
			"actionFailed": "操作没成功，请再试一次",
			"langPack.mismatch": "语言包 {pack} 与 VS Code {server} 不匹配，界面文字可能错乱。可在扩展里禁用它，或等它出 {server} 版本。",
			"langPack.dismiss": "知道了",
			"progress": "{received} / {total}",
		};
		const en = {
			"title": "VS Code",
			"guide.title": "VS Code",
			"guide.description": "Open the VS Code editor beside the conversation",
			"starting": "Starting VS Code…",
			"starting.hint": "The first start takes a moment",
			"downloading": "Downloading VS Code Server…",
			"extracting": "Extracting VS Code Server…",
			"needsLicense.title": "Accept the license terms to continue",
			"needsLicense.body": "VS Code Server is provided by Microsoft. Before first use, accept its license terms and privacy statement.",
			"needsLicense.license": "License terms",
			"needsLicense.privacy": "Privacy statement",
			"needsLicense.accept": "Agree and continue",
			"missing.title": "VS Code Server is not installed",
			"missing.body": "Download the build for this machine (about 250 MB).",
			"missing.download": "Download",
			"unsupported": "Microsoft publishes no VS Code Server for {platform}",
			"failed.title": "The VS Code server is not running",
			"failed.retry": "Retry",
			"stale": "This page has no VS Code connection details yet; reload the page",
			"actionFailed": "That did not work; try again",
			"langPack.mismatch": "Language pack {pack} does not match VS Code {server}; interface text may be wrong. Disable it in Extensions or wait for its {server} version.",
			"langPack.dismiss": "Dismiss",
			"progress": "{received} / {total}",
		};

		const text = {
			color: "var(--dsw-alias-label-secondary)",
			fontSize: 13,
			lineHeight: 1.5,
		};
		const heading = {
			...text,
			color: "var(--dsw-alias-label-primary)",
			fontWeight: 500,
		};
		const link = {
			...text,
			color: "var(--dsw-alias-state-business-primary)",
			textDecoration: "none",
		};
		const button = {
			font: "inherit",
			fontSize: 13,
			color: "var(--dsw-alias-label-primary)",
			background: "var(--dsw-alias-bg-layer-2)",
			border: "1px solid var(--dsw-alias-border-l3)",
			borderRadius: 8,
			padding: "6px 14px",
			cursor: "pointer",
		};

		function Artwork({ size = 24 }) {
			return h(
				"svg",
				{
					viewBox: "0 0 64 64",
					width: size,
					height: size,
					"aria-hidden": true,
					style: { display: "block", flexShrink: 0 },
				},
				h(
					"defs",
					null,
					h(
						"linearGradient",
						{ id: "dsh-vscode-g", x1: 0, y1: 0, x2: 1, y2: 1 },
						h("stop", { offset: 0, stopColor: "#2f9be8" }),
						h("stop", { offset: 1, stopColor: "#1b6fd0" }),
					),
				),
				h("rect", { x: 4, y: 4, width: 56, height: 56, rx: 14, fill: "url(#dsh-vscode-g)" }),
				h(
					"g",
					{
						fill: "none",
						stroke: "#ffffff",
						strokeWidth: 5.5,
						strokeLinecap: "round",
						strokeLinejoin: "round",
					},
					h("path", { d: "M24 22 L13 32 L24 42" }),
					h("path", { d: "M40 22 L51 32 L40 42" }),
					h("path", { d: "M36 17 L28 47" }),
				),
			);
		}

		function formatBytes(bytes) {
			if (!Number.isFinite(bytes) || bytes < 0) return "0 MB";
			return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
		}

		/** Compose the workbench URL: token first (the server redirects to a cookie), then the folder. */
		function workbenchUrl(config, folder) {
			const browserHost = /^https?:$/.test(window.location.protocol) ? window.location.hostname : "";
			const host = browserHost !== "" ? browserHost : config.fallbackHost || "127.0.0.1";
			const url = new URL(`${config.protocol ?? "http:"}//${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${config.port}${config.basePath || "/"}`);
			url.searchParams.set("tkn", config.token);
			if (typeof folder === "string" && folder !== "") url.searchParams.set("folder", folder);
			return url.toString();
		}

		async function post(path, body) {
			try {
				const response = await fetch(path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body ?? {}),
					cache: "no-store",
				});
				return response.ok ? await response.json() : undefined;
			} catch {
				return undefined;
			}
		}

		/** Poll the status route until the status waits for the user or the server is ready. */
		function useHealth(config, enabled) {
			const [health, setHealth] = useState({ status: config ? "idle" : "stale" });
			const [epoch, setEpoch] = useState(0);
			useEffect(() => {
				if (!config || !enabled) return undefined;
				let alive = true;
				let timer;
				let lastStatus = "idle";
				const poll = async () => {
					try {
						const response = await fetch(config.healthPath, { cache: "no-store" });
						if (response.ok) {
							const next = await response.json();
							if (!alive) return;
							lastStatus = next.status;
							setHealth(next);
							if (WAITING.has(next.status) || next.status === "ready") return;
						}
					} catch {}
					timer = setTimeout(
						() => void poll(),
						lastStatus === "downloading" || lastStatus === "starting" ? BUSY_INTERVAL_MS : IDLE_INTERVAL_MS,
					);
				};
				void poll();
				return () => {
					alive = false;
					clearTimeout(timer);
				};
			}, [config, enabled, epoch]);
			return [health, () => setEpoch((value) => value + 1)];
		}

		function Card({ t, children }) {
			return h(
				"div",
				{
					style: {
						display: "flex",
						flexDirection: "column",
						alignItems: "center",
						justifyContent: "center",
						gap: 10,
						height: "100%",
						minHeight: 0,
						padding: 24,
						textAlign: "center",
						overflow: "auto",
					},
				},
				h(Artwork, { size: 40 }),
				children,
			);
		}

		function ProgressBar({ received, total }) {
			const ratio = total ? Math.min(1, received / total) : 0;
			return h(
				"div",
				{
					role: "progressbar",
					"aria-valuemin": 0,
					"aria-valuemax": total || undefined,
					"aria-valuenow": total ? Math.round(received) : undefined,
					style: { width: "min(280px, 80%)", height: 6, borderRadius: 3, overflow: "hidden", background: "var(--dsw-alias-bg-layer-2)" },
				},
				h("div", {
					style: {
						width: total ? `${ratio * 100}%` : "30%",
						height: "100%",
						borderRadius: 3,
						background: "var(--dsw-alias-state-business-primary)",
						transition: "width 300ms ease",
					},
				}),
			);
		}

		function VscodeBody({ useTabInfo, t }) {
			const { tab } = useTabInfo();
			const config = globalThis.__DSH_VSCODE_CONFIG__;
			const [health, resume] = useHealth(config, tab.visible !== false);
			const [epoch, setEpoch] = useState(0);
			const [actionError, setActionError] = useState(false);
			const [noticeDismissed, setNoticeDismissed] = useState(false);
			// Desktop serves the app from its own scheme, where the health route may
			// be unreachable; after a grace period let the editor frame try anyway.
			const [fallback, setFallback] = useState(false);
			useEffect(() => {
				if (/^https?:$/.test(window.location.protocol)) return undefined;
				const timer = setTimeout(() => setFallback(true), 5000);
				return () => clearTimeout(timer);
			}, []);
			const status = health.status === "idle" && fallback ? "ready" : health.status;
			const run = (body) => {
				setActionError(false);
				void post(config.startPath, body).then((answer) => {
					if (answer === undefined) setActionError(true);
					resume();
				});
			};

			useEffect(
				() => tab.actions.bindCommands({ refresh: () => setEpoch((value) => value + 1) }),
				[tab.actions],
			);

			const mismatched = (health.languagePacks || []).filter((pack) => !pack.matches);
			const notice = mismatched.length > 0 && !noticeDismissed
				? h(
						"div",
						{
							key: "notice",
							role: "status",
							style: {
								display: "flex",
								alignItems: "flex-start",
								gap: 8,
								padding: "8px 12px",
								fontSize: 12,
								lineHeight: 1.5,
								color: "var(--dsw-alias-label-secondary)",
								background: "var(--dsw-alias-bg-layer-2)",
								borderBottom: "1px solid var(--dsw-alias-border-l3)",
							},
						},
						h("div", { style: { flex: 1 } }, t("langPack.mismatch", { pack: mismatched[0].version, server: health.version || "" })),
						h(
							"button",
							{
								type: "button",
								style: { ...button, padding: "2px 8px", fontSize: 12 },
								onClick: () => setNoticeDismissed(true),
							},
							t("langPack.dismiss"),
						),
					)
				: null;

			if (status === "ready" && config) {
				const frame = h("iframe", {
					key: epoch,
					title: t("title"),
					src: workbenchUrl(config, tab.navigation?.params?.folder || config.folder),
					allow: "clipboard-read; clipboard-write; fullscreen; autoplay",
					referrerPolicy: "no-referrer",
					style: {
						flex: 1,
						minHeight: 0,
						width: "100%",
						border: 0,
						display: "block",
						background: "var(--dsw-alias-bg-base)",
					},
				});
				return h("div", { style: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0 } }, notice, frame);
			}

			let content;
			switch (status) {
				case "downloading":
					content = [
						h("div", { key: "text", style: heading }, t("downloading")),
						h(ProgressBar, { key: "bar", received: health.received, total: health.total }),
						h("div", {
							key: "numbers",
							style: text,
							"aria-live": "polite",
						}, t("progress", { received: formatBytes(health.received), total: health.total ? formatBytes(health.total) : "…" })),
					];
					break;
				case "extracting":
					content = h("div", { style: heading }, t("extracting"));
					break;
				case "needs-license":
					content = [
						h("div", { key: "title", style: heading }, t("needsLicense.title")),
						h("div", { key: "body", style: text }, t("needsLicense.body")),
						h(
							"div",
							{ key: "links", style: { display: "flex", gap: 16 } },
							h("a", { href: config?.licenseUrl, target: "_blank", rel: "noreferrer", style: link }, t("needsLicense.license")),
							h("a", { href: config?.privacyUrl, target: "_blank", rel: "noreferrer", style: link }, t("needsLicense.privacy")),
						),
						h(
							"button",
							{
								key: "accept",
								type: "button",
								style: button,
								onClick: () => run({ acceptLicense: true }),
							},
							t("needsLicense.accept"),
						),
					];
					break;
				case "missing":
					content = [
						h("div", { key: "title", style: heading }, t("missing.title")),
						h("div", { key: "body", style: text }, t("missing.body")),
						h(
							"button",
							{
								key: "download",
								type: "button",
								style: button,
								onClick: () => run({ download: true }),
							},
							t("missing.download"),
						),
					];
					break;
				case "unsupported":
					content = h("div", { style: heading }, t("unsupported", { platform: health.message }));
					break;
				case "failed":
					content = [
						h("div", { key: "title", style: { ...heading, color: "var(--dsw-alias-state-error-primary)" } }, t("failed.title")),
						health.message ? h("div", { key: "detail", style: { ...text, wordBreak: "break-word" } }, health.message) : null,
						h(
							"button",
							{
								key: "retry",
								type: "button",
								style: button,
								onClick: () => run({ retry: true }),
							},
							t("failed.retry"),
						),
					];
					break;
				case "stale":
					content = h("div", { style: heading }, t("stale"));
					break;
				default:
					content = [
						h("div", { key: "text", style: heading }, t("starting")),
						h("div", { key: "hint", style: text }, t("starting.hint")),
					];
			}

			return h(Card, { t }, actionError
				? [...(Array.isArray(content) ? content : [content]), h("div", { key: "action-error", style: { ...text, color: "var(--dsw-alias-state-error-primary)" } }, t("actionFailed"))]
				: content);
		}

		return {
			inject: ["slots", "locale", "sidebarRightTabs"],
			apply(ctx) {
				const t = ctx.locale.bind(NS);
				ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-vscode: dictionaries");
				ctx.effect(() => ctx.sidebarRightTabs.register({
					id: ID,
					kind: KIND,
					priority: "extension",
					keepMounted: true,
					title: () => t("title"),
					guide: [{
						id: "open",
						order: 25,
						title: () => t("guide.title"),
						description: () => t("guide.description"),
						icon: Artwork,
					}],
				}), "dsh-vscode: type");
				ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
					name: "sidebar.right.pane.tab",
					key: ID,
					locale: NS,
				}, VscodeBody)), "dsh-vscode: body");
			},
		};
	},
});
