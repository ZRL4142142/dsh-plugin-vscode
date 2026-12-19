/**
 * Host half of the VS Code plugin.
 *
 * Owns one local VS Code Server (Microsoft's web build) behind a persisted
 * connection token. The server is installed on first use: downloaded for this
 * OS and architecture, unpacked under the plugin's data directory, then started
 * as the engine runs and stopped with it.
 *
 * Browsers reach the editor through the DSH Web server's own origin: a prefix
 * route and its websocket route reverse-proxy to the loopback-only server, so
 * a remote client needs no extra port. Pages learn the mount path from the
 * index injection or, when the page outlived the injection, from the
 * authenticated `/dsh-vscode/config` route. Both also carry the loopback port
 * and token that a desktop shell (on its own scheme) uses directly.
 */
import { randomBytes } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	copyFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import z from "@deepseek-ai/schemastery";
import { archiveName, detectPlatform, downloadUrl } from "./lib/platform.js";
import { download, extract } from "./lib/download.js";
import { createProxy } from "./lib/proxy.js";
import {
	forgetPid,
	killTree,
	launchServer,
	probeAdoptable,
	rememberPid,
	runningServerPid,
	scrubbedEnv,
	waitGone,
} from "./lib/server.js";

export const inject = ["webServer"];

/** Settings the plugin details page shows; every field has a default. */
export const Config = z.object({
	folder: z.string().default("").description("Folder the editor opens; empty uses the DSH default working directory."),
	host: z.string().default("auto").description("Listen address of the internal server; auto binds loopback. Browsers reach the editor through the DSH Web server."),
	port: z.natural().min(1).max(65535).default(18080).description("Internal server port; browsers never connect to it directly."),
	dataDir: z.string().default("").description("Directory for the downloaded server, token, and logs; empty uses the OS user-data directory."),
	serverDir: z.string().default("").description("Existing VS Code Server directory to use instead of downloading."),
	downloadBase: z.string().default("https://update.code.visualstudio.com").description("Download origin; may be a mirror."),
	quality: z.union([z.const("stable"), z.const("insider")]).default("stable").description("VS Code release channel."),
	serverBasePath: z.string().default("/dsh-vscode/server").description("Path on the DSH Web server the editor is mounted under; \"/\" is not supported."),
	telemetryLevel: z.union([z.const("off"), z.const("crash"), z.const("error"), z.const("all")]).default("off").description("Telemetry level passed to VS Code Server."),
	acceptLicenseTerms: z.boolean().default(false).description("Skip the in-tab license prompt by accepting the VS Code Server terms here."),
	autoStart: z.boolean().default(false).description("Start the server with the engine instead of on first use."),
	autoDownload: z.boolean().default(true).description("Download automatically on first use; otherwise ask in the tab."),
	autoRestart: z.boolean().default(true).description("Restart the server after an unexpected exit."),
	vscodeVersion: z.string().default("").description("VS Code release to pin, for example \"1.148.0\"; empty follows the latest stable."),
	font: z.boolean().default(true).description("Serve the bundled JetBrains Mono to the editor and use it unless you set a font yourself."),
});

const HEALTH_PATH = "/dsh-vscode/health";
const START_PATH = "/dsh-vscode/start";
const CONFIG_PATH = "/dsh-vscode/config";
const GLOBAL_NAME = "__DSH_VSCODE_CONFIG__";
const LICENSE_URL = "https://aka.ms/vscode-server-license";
const PRIVACY_URL = "https://privacy.microsoft.com/en-us/privacystatement";
const STATE_FILE = "state.json";
const FONT_MARKER = "/* dsh-vscode: font jetbrains-mono */";
/** Subsets copied beside the workbench stylesheet; names must stay in sync with the CSS below. */
const FONT_FILES = [
	["jetbrains-mono-latin-400.woff2", "400", "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD"],
	["jetbrains-mono-latin-ext-400.woff2", "400", "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF"],
	["jetbrains-mono-latin-700.woff2", "700", "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD"],
	["jetbrains-mono-latin-ext-700.woff2", "700", "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF"],
];
/** Settings keys the font needs, applied only when the user has not set them. */
const FONT_SETTINGS = {
	"editor.fontFamily": "'JetBrains Mono', 'Droid Sans Mono', monospace",
	"editor.fontLigatures": true,
	"terminal.integrated.fontFamily": "'JetBrains Mono', monospace",
};
const TOKEN_FILE = "connection-token";
const LOG_FILE = "dsh-vscode.log";
const MAX_RESTARTS = 5;
/** A server that has not reported its listener by then will not come up. */
const START_TIMEOUT_MS = 45000;
const RESTART_DELAY_MS = 2000;
/** Statuses a user action can resume with another boot. */
const RETRYABLE_STATUS = new Set(["failed", "missing", "needs-license"]);
const TELEMETRY_LEVELS = ["off", "crash", "error", "all"];
const QUALITIES = ["stable", "insider"];

/** "1.148.2026120321" -> "1.148"; undefined when the version is not three parts. */
function majorMinor(version) {
	if (typeof version !== "string") return undefined;
	const parts = version.split(".");
	return parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])
		? `${parts[0]}.${parts[1]}`
		: undefined;
}

/** Language packs installed for this server, with whether each matches its version. */
function readLanguagePacks(dataDir, serverVersion) {
	const packs = [];
	const wanted = majorMinor(serverVersion);
	let entries = [];
	try {
		entries = readdirSync(path.join(dataDir, "extensions"), { withFileTypes: true });
	} catch {
		return packs;
	}
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const manifest = readJson(path.join(dataDir, "extensions", entry.name, "package.json"));
		const localizations = manifest?.contributes?.localizations;
		if (!Array.isArray(localizations) || localizations.length === 0) continue;
		const version = typeof manifest.version === "string" ? manifest.version : "";
		const packMinor = majorMinor(version);
		packs.push({
			id: [manifest.publisher, manifest.name].filter(Boolean).join(".") || entry.name,
			version,
			matches: wanted !== undefined && packMinor === wanted,
		});
	}
	return packs;
}

const str = (value, fallback) =>
	typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
const int = (value, fallback) =>
	Number.isInteger(value) && value > 0 && value < 65536 ? value : fallback;

/** Plugin data directory that follows each OS convention. */
function defaultDataDir() {
	const home = homedir();
	if (process.platform === "darwin") {
		return path.join(home, "Library", "Application Support", "dsh-vscode");
	}
	if (process.platform === "win32") {
		return path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "dsh-vscode");
	}
	return path.join(process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share"), "dsh-vscode");
}

/** Normalize a base path the way the server does: leading slash, no trailing slash. */
function normalizeBasePath(value) {
	if (value === "/" || value === "") return "/";
	const withLead = value.startsWith("/") ? value : `/${value}`;
	return withLead.endsWith("/") ? withLead.slice(0, -1) : withLead;
}

function resolveConfig(raw, ctx) {
	const dataDir = str(raw.dataDir, defaultDataDir());
	const userServerDir = str(raw.serverDir, "");
	let host = str(raw.host, "auto");
	if (host === "auto") host = "127.0.0.1";
	const quality = str(raw.quality, "stable");
	const telemetryLevel = str(raw.telemetryLevel, "off");
	return {
		platform: detectPlatform(),
		dataDir,
		serverDir:
			userServerDir !== ""
				? userServerDir
				: path.join(dataDir, str(raw.vscodeVersion, "") === "" || raw.vscodeVersion === "latest" ? "server" : `server-${str(raw.vscodeVersion, "")}`),
		userServerDir: userServerDir !== "",
		serverDataDir: path.join(dataDir, "vscode-data"),
		host,
		port: int(raw.port, 18080),
		basePath: (() => {
			const value = normalizeBasePath(str(raw.serverBasePath, "/dsh-vscode/server"));
			// The mount path is a prefix route, so "/" cannot be one.
			return value === "/" ? "/dsh-vscode/server" : value;
		})(),
		folder: str(raw.folder, ""),
		downloadBase: str(raw.downloadBase, "https://update.code.visualstudio.com"),
		quality: QUALITIES.includes(quality) ? quality : "stable",
		telemetryLevel: TELEMETRY_LEVELS.includes(telemetryLevel) ? telemetryLevel : "off",
		acceptLicenseTerms: raw.acceptLicenseTerms === true,
		autoStart: raw.autoStart === true,
		autoDownload: raw.autoDownload !== false,
		autoRestart: raw.autoRestart !== false,
		font: raw.font !== false,
		vscodeVersion: raw.vscodeVersion === "latest" ? "" : str(raw.vscodeVersion, ""),
	};
}

function readJson(file) {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return {};
	}
}

function writeJson(file, value) {
	try {
		writeFileSync(file, `${JSON.stringify(value, null, "\t")}\n`);
	} catch {}
}

/** Return the persisted token, creating it on first use. */
function ensureToken(dataDir) {
	mkdirSync(dataDir, { recursive: true });
	const file = path.join(dataDir, TOKEN_FILE);
	if (existsSync(file)) {
		const existing = readFileSync(file, "utf8").trim();
		if (existing.length >= 16) return { file, token: existing };
	}
	const token = randomBytes(24).toString("hex");
	writeFileSync(file, `${token}\n`, { mode: 0o600 });
	return { file, token };
}

/** Append-only log that rolls over once it grows past 512 KiB. */
function openLog(dataDir) {
	const file = path.join(dataDir, LOG_FILE);
	try {
		if (existsSync(file) && statSync(file).size > 512 * 1024) renameSync(file, `${file}.1`);
	} catch {}
	return (line) => {
		try {
			appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
		} catch {}
	};
}

/** Read the JSON body of a small POST. */
function readJsonBody(req) {
	return new Promise((resolve) => {
		let text = "";
		req.setEncoding("utf8");
		req.on("data", (chunk) => {
			if (text.length < 8192) text += chunk;
		});
		req.on("end", () => {
			try {
				resolve(text === "" ? {} : JSON.parse(text));
			} catch {
				resolve({});
			}
		});
		req.on("error", () => resolve({}));
	});
}

/**
 * Register the status and start routes, the page injection, and the server
 * lifecycle. Nothing is downloaded or started until a page asks for it
 * (or `autoStart` is set).
 * @param ctx - Host context carrying the Web GUI's HTTP carrier.
 * @param rawConfig - Row config; see README.md for every field.
 */
export function apply(ctx, rawConfig) {
	const config = resolveConfig(rawConfig || {}, ctx);
	config.pluginDir = path.dirname(fileURLToPath(import.meta.url));
	mkdirSync(config.dataDir, { recursive: true });
	const token = ensureToken(config.dataDir);
	const log = openLog(config.dataDir);
	log(`plugin activated; server ${config.userServerDir ? "from" : "in"} ${config.serverDir}, platform ${config.platform.label}${config.platform.supported ? "" : " (unsupported)"}`);
	const stateFile = path.join(config.dataDir, STATE_FILE);
	const server = {
		serverDir: config.serverDir,
		nodeBin: config.platform.nodeBin,
		host: config.host,
		port: config.port,
		basePath: config.basePath,
		tokenFile: token.file,
		dataDir: config.serverDataDir,
		telemetryLevel: config.telemetryLevel,
		acceptLicenseTerms: config.acceptLicenseTerms,
		basePath: config.basePath,
	};
	const state = {
		status: "idle",
		message: "",
		received: 0,
		total: undefined,
		version: undefined,
		restarts: 0,
		lastError: "",
		noRestart: false,
		languagePacks: [],
		commits: readJson(stateFile).commits ?? {},
		productSegment: undefined,
	};
	let child;
	let ownedPid;
	let startTimer;
	/** The folder a tab opens, resolved when it is asked for. */
	const currentFolder = () =>
		config.folder || ctx.get?.("workingDirectory")?.defaultDirectory || homedir();

	let timer;
	let disposed = false;
	let booting;
	let downloadAllowed = false;
	const downloads = new AbortController();

	const setStatus = (status, message = "") => {
		state.status = status;
		state.message = message;
		if (message !== "") log(`${status}: ${message}`);
		else log(`status: ${status}`);
	};

	/** Stop retrying and report a failure the child is still holding us to. */
	const failNow = (message) => {
		state.noRestart = true;
		setStatus("failed", message);
		clearTimeout(startTimer);
		startTimer = undefined;
		const running = child;
		child = undefined;
		if (running?.pid !== undefined) killTree(running.pid, "SIGTERM");
	};

	// Assigned once the websocket route table exists; readVersion may run before that.
	let syncSocketRoute = () => {};

	const readVersion = () => {
		const product = readJson(path.join(config.serverDir, "product.json"));
		state.version = typeof product.version === "string" ? product.version : undefined;
		// The workbench derives its socket path from this segment.
		state.productSegment =
			typeof product.quality === "string" && typeof product.commit === "string"
				? `${product.quality}-${product.commit}`
				: undefined;
		state.languagePacks = readLanguagePacks(config.serverDataDir, state.version);
		syncSocketRoute();
		for (const pack of state.languagePacks) {
			if (!pack.matches) {
				log(`language pack ${pack.id} ${pack.version} does not match VS Code ${state.version}; interface text may be wrong`);
			}
		}
		return typeof product.commit === "string" ? product.commit : undefined;
	};

	/**
	 * Ship the bundled JetBrains Mono into the served workbench and, unless the
	 * user already chose a font, point the editor and terminal at it.
	 */
	const applyFont = () => {
		if (!config.font) return;
		const cssDir = path.join(config.serverDir, "out", "vs", "code", "browser", "workbench");
		const cssFile = path.join(cssDir, "workbench.css");
		if (!existsSync(cssFile)) {
			log(`font: no workbench stylesheet under ${cssDir}`);
			return;
		}
		const rules = FONT_FILES.map(([source, weight, range]) => {
			const target = `dsh-vscode-${source}`;
			try {
				copyFileSync(path.join(config.pluginDir, "fonts", source), path.join(cssDir, target));
			} catch (error) {
				log(`font: cannot copy ${source}: ${error?.message ?? error}`);
				return "";
			}
			return `@font-face{font-family:'JetBrains Mono';font-style:normal;font-display:swap;font-weight:${weight};src:url('./${target}') format('woff2');unicode-range:${range};}`;
		}).join("\n");
		if (rules === "" || existsSync(cssFile) === false) return;
		const css = readFileSync(cssFile, "utf8");
		if (!css.includes(FONT_MARKER)) {
			appendFileSync(cssFile, `\n${FONT_MARKER}\n${rules}\n`);
			log("font: JetBrains Mono installed into the workbench");
		}
		const settingsFile = path.join(config.serverDataDir, "data", "User", "settings.json");
		let settings = {};
		if (existsSync(settingsFile)) {
			try {
				settings = JSON.parse(readFileSync(settingsFile, "utf8"));
			} catch {
				log(`font: ${settingsFile} is not plain JSON; leaving it alone`);
				return;
			}
		}
		let changed = false;
		for (const [key, value] of Object.entries(FONT_SETTINGS)) {
			if (settings[key] === undefined) {
				settings[key] = value;
				changed = true;
			}
		}
		if (!changed) return;
		try {
			mkdirSync(path.dirname(settingsFile), { recursive: true });
			writeFileSync(settingsFile, `${JSON.stringify(settings, null, "\t")}\n`);
			log("font: editor.fontFamily and terminal.integrated.fontFamily defaulted to JetBrains Mono");
		} catch (error) {
			log(`font: cannot write ${settingsFile}: ${error?.message ?? error}`);
		}
	};

	const serverMain = (dir) => path.join(dir, "out", "server-main.js");

	/**
	 * The directory holding `out/server-main.js`: the configured one, or the
	 * single extracted folder inside it when a caller passed the parent.
	 */
	const locateServer = () => {
		if (existsSync(serverMain(config.serverDir))) return config.serverDir;
		try {
			for (const entry of readdirSync(config.serverDir, { withFileTypes: true })) {
				if (!entry.isDirectory()) continue;
				const nested = path.join(config.serverDir, entry.name);
				if (existsSync(serverMain(nested))) return nested;
			}
		} catch {}
		return undefined;
	};

	/** Download and unpack the server unless an installation already exists. */
	const ensureInstalled = async () => {
		const installed = locateServer();
		if (installed !== undefined) {
			if (installed !== config.serverDir) {
				log(`using server found in ${installed}`);
				config.serverDir = installed;
				server.serverDir = installed;
			}
			readVersion();
			return true;
		}
		if (config.userServerDir) {
			setStatus("failed", `VS Code Server not found at ${config.serverDir}`);
			return false;
		}
		if (!config.autoDownload && !downloadAllowed) {
			setStatus("missing");
			return false;
		}
		const { platform } = config;
		let pinnedCommit;
		if (config.vscodeVersion !== "") {
			try {
				pinnedCommit = await resolveCommit(config.vscodeVersion, state.commits, () => writeJson(stateFile, { ...readJson(stateFile), commits: state.commits }));
			} catch (error) {
				setStatus("failed", error?.message ?? String(error));
				return false;
			}
		}
		const archivePath = path.join(
			config.dataDir,
			"download",
			archiveName(platform.build, platform.archive),
		);
		try {
			setStatus("downloading");
			log(`downloading ${source}`);
			state.received = 0;
			state.total = undefined;
			const source = pinnedCommit
				? `${config.downloadBase.replace(/\/+$/, "")}/commit:${pinnedCommit}/${platform.build}/${config.quality}`
				: downloadUrl(config.downloadBase, platform.build, config.quality);
			await download(source, archivePath, {
				signal: downloads.signal,
				onProgress: ({ received, total }) => {
					state.received = received;
					state.total = total;
				},
			});
			if (disposed) return false;
			setStatus("extracting");
			await extract(archivePath, platform.archive, config.serverDir);
			rmSync(archivePath, { force: true });
		} catch (error) {
			if (disposed) return false;
			setStatus("failed", error?.message ?? String(error));
			return false;
		}
		const commit = readVersion();
		writeJson(stateFile, { ...readJson(stateFile), version: state.version, commit });
		return true;
	};

	const spawnServer = () => {
		child = launchServer(server, scrubbedEnv());
		ownedPid = child.pid;
		rememberPid(config.dataDir, child.pid);
		log(`starting pid ${child.pid} on ${config.host}:${config.port}`);
		clearTimeout(startTimer);
		startTimer = setTimeout(() => {
			startTimer = undefined;
			if (disposed || state.status === "ready") return;
			failNow(`VS Code Server did not report its listener within ${START_TIMEOUT_MS / 1000}s; see ${path.join(config.dataDir, LOG_FILE)}`);
		}, START_TIMEOUT_MS);
		for (const stream of [child.stdout, child.stderr]) {
			stream.setEncoding("utf8");
			let pending = "";
			stream.on("data", (chunk) => {
				pending += chunk;
				let index;
				while ((index = pending.indexOf("\n")) >= 0) {
					recordLine(pending.slice(0, index));
					pending = pending.slice(index + 1);
				}
			});
			stream.on("end", () => recordLine(pending));
		}
		child.on("error", (error) => setStatus("failed", `cannot start VS Code Server: ${error.message}`));
		child.on("exit", (code, signal) => {
			log(`exited: code=${code} signal=${signal}`);
			child = undefined;
			clearTimeout(startTimer);
			startTimer = undefined;
			if (disposed || state.noRestart) return;
			if (!config.autoRestart || state.restarts >= MAX_RESTARTS) {
				setStatus("failed", [
					`VS Code Server exited (code ${code ?? "none"}, signal ${signal ?? "none"})`,
					state.lastError,
					`see ${path.join(config.dataDir, LOG_FILE)}`,
				].filter(Boolean).join("; "));
				return;
			}
			state.restarts += 1;
			timer = setTimeout(() => {
				timer = undefined;
				if (!disposed) spawnServer();
			}, RESTART_DELAY_MS);
		});
	};

	const recordLine = (line) => {
		const text = line.trimEnd();
		if (text === "") return;
		log(text);
		if (text.includes("Extension host agent listening on")) {
			state.restarts = 0;
			clearTimeout(startTimer);
			startTimer = undefined;
			state.lastError = "";
			state.message = "";
			setStatus("ready");
			return;
		}
		if (/EADDRINUSE|address already in use/i.test(text)) {
			state.lastError = text.slice(0, 300);
			failNow(`port ${config.port} is already in use; set another port in the plugin settings`);
			return;
		}
		if (state.status !== "ready" && /error/i.test(text)) {
			state.lastError = text.slice(0, 300);
		}
	};

	/** Start the server, or adopt a healthy one a previous engine left behind. */
	const startOrAdopt = async () => {
		if (disposed) return;
		setStatus("starting");
		if (await probeAdoptable(server, token.token)) {
			ownedPid = runningServerPid(config.dataDir, config.serverDir);
			log(`adopting server already listening on ${config.port}${ownedPid ? ` (pid ${ownedPid})` : ""}`);
			setStatus("ready");
			return;
		}
		const stale = runningServerPid(config.dataDir, config.serverDir);
		if (stale !== undefined) {
			log(`stopping stale server pid ${stale}`);
			killTree(stale, "SIGTERM");
			if (!(await waitGone(stale, 5000))) killTree(stale, "SIGKILL");
		}
		if (disposed) return;
		spawnServer();
	};

	const boot = async () => {
		const { platform } = config;
		if (!config.userServerDir && !platform.supported) {
			setStatus("unsupported", platform.label);
			return;
		}
		const accepted = config.acceptLicenseTerms || readJson(stateFile).licenseAccepted === true;
		if (!accepted) {
			setStatus("needs-license");
			return;
		}
		// The server itself must be told the terms are accepted; the tab's
		// confirmation and `acceptLicenseTerms` are the two ways to have done so.
		server.acceptLicenseTerms = true;
		if (disposed || !(await ensureInstalled())) return;
		applyFont();
		await startOrAdopt();
	};

	/** Run the boot sequence once; `retry` re-runs it from a status that waits for the user. */
	const ensureStarted = (retry = false) => {
		if (retry && RETRYABLE_STATUS.has(state.status)) {
			booting = undefined;
			state.status = "idle";
			state.noRestart = false;
			state.lastError = "";
		}
		booting ??= boot().catch((error) => setStatus("failed", error?.message ?? String(error)));
		return booting;
	};

	const respond = (req, res, status, body) => {
		const payload = JSON.stringify(body);
		res.writeHead(status, {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			"content-length": String(Buffer.byteLength(payload)),
		});
		res.end(req.method === "HEAD" ? undefined : payload);
	};

	const snapshot = () => ({
		status: state.status,
		message: state.message,
		received: state.received,
		total: state.total,
		version: state.version,
		languagePacks: state.languagePacks,
	});

	/**
	 * Facts the browser needs: where the editor is mounted on the DSH origin,
	 * plus the loopback address and token a desktop shell uses when its own
	 * scheme cannot reach that mount path.
	 */
	const pageConfig = () => ({
		healthPath: HEALTH_PATH,
		startPath: START_PATH,
		configPath: CONFIG_PATH,
		basePath: config.basePath,
		folder: currentFolder(),
		port: config.port,
		token: token.token,
		directHost: "127.0.0.1",
		licenseUrl: LICENSE_URL,
		privacyUrl: PRIVACY_URL,
	});

	ctx.on("webserver/index-inject", (table) => {
		table.push({ kind: "global", name: GLOBAL_NAME, value: pageConfig() });
	});

	const proxy = createProxy({
		mountPath: config.basePath,
		upstreamHost: "127.0.0.1",
		upstreamPort: config.port,
		token: token.token,
		secure: ctx.webServer.protocol === "https:",
	});

	// The editor is served from the DSH Web server's own origin, so any client
	// that can open DSH can open the editor without reaching the loopback port.
	ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: config.basePath,
		auth: "required",
		handler: (req, res) => proxy.handler(req, res),
	}), "dsh-vscode: editor route");

	ctx.effect(() => ctx.webServer.registerUpgrade({
		path: config.basePath,
		auth: "required",
		handler: (req, socket, head) => proxy.upgrade(req, socket, head),
	}), "dsh-vscode: editor websocket");

	// The workbench opens its socket under <basePath>/<quality>-<commit>, which
	// is only known once the server is unpacked, so the route follows it.
	let socketRouteDispose;
	let socketRoutePath;
	const registerSocketRoute = () => {
		const segment = state.productSegment;
		if (segment === undefined) return;
		const path = `${config.basePath}/${segment}`;
		if (socketRoutePath === path) return;
		socketRouteDispose?.();
		socketRoutePath = path;
		socketRouteDispose = ctx.webServer.registerUpgrade({
			path,
			auth: "required",
			handler: (req, socket, head) => proxy.upgrade(req, socket, head),
		});
		log(`editor socket route: ${path}`);
	};
	ctx.effect(() => () => {
		socketRouteDispose?.();
		socketRouteDispose = undefined;
		socketRoutePath = undefined;
	}, "dsh-vscode: editor socket route");
	syncSocketRoute = registerSocketRoute;
	registerSocketRoute();

	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: CONFIG_PATH,
		handler: (req, res) => {
			if (req.method !== "GET" && req.method !== "HEAD") {
				res.writeHead(405, { allow: "GET, HEAD" });
				res.end();
				return;
			}
			respond(req, res, 200, pageConfig());
		},
	}), "dsh-vscode: config route");

	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: HEALTH_PATH,
		handler: (req, res) => {
			if (req.method !== "GET" && req.method !== "HEAD") {
				res.writeHead(405, { allow: "GET, HEAD" });
				res.end();
				return;
			}
			void ensureStarted();
			respond(req, res, 200, snapshot());
		},
	}), "dsh-vscode: health route");

	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: START_PATH,
		handler: async (req, res) => {
			if (req.method !== "POST") {
				res.writeHead(405, { allow: "POST" });
				res.end();
				return;
			}
			const body = await readJsonBody(req);
			if (body.acceptLicense === true) {
				writeJson(stateFile, { ...readJson(stateFile), licenseAccepted: true });
			}
			if (body.download === true) downloadAllowed = true;
			// Boot runs in the background; the response carries the status reached so far
			// and the page keeps polling, so a long download never holds the request.
			void ensureStarted(body.retry === true || body.acceptLicense === true || body.download === true);
			respond(req, res, 200, snapshot());
		},
	}), "dsh-vscode: start route");

	ctx.effect(() => {
		if (config.autoStart) void ensureStarted();
		return () => {
			disposed = true;
			downloads.abort();
			if (timer !== undefined) clearTimeout(timer);
			clearTimeout(startTimer);
			state.status = "idle";
			forgetPid(config.dataDir);
			const pid = child?.pid ?? ownedPid;
			child = undefined;
			if (pid === undefined) return;
			log(`stopping pid ${pid}`);
			killTree(pid, "SIGTERM");
			const hard = setTimeout(() => killTree(pid, "SIGKILL"), 5000);
			hard.unref?.();
		};
	}, "dsh-vscode: server lifecycle");
}
