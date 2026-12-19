/**
 * Reverse proxy for the local VS Code Server.
 *
 * The browser reaches the editor through the DSH Web server's own origin, so
 * any client that can open DSH can open the editor: no extra port and no
 * mixed-content exception.
 *
 * The proxy injects the server's `vscode-tkn` cookie on every request, so a
 * page loads even before the browser holds one; the server's own `Set-Cookie`
 * stays in place because the workbench reads that cookie to build its
 * websocket auth message.
 *
 * The workbench HTML names its server in `remoteAuthority`, in absolute
 * resource URLs, and in its CSP; all three are rewritten to the origin the
 * browser used, so the editor's websocket and web-extension resources come
 * back through here.
 */
import { request as httpRequest } from "node:http";
import { connect } from "node:net";

/** Headers that must not be copied between the two hops. */
const HOP_BY_HOP = new Set([
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
]);

/**
 * The authority the browser used, without a scheme.
 * @param headers - request headers.
 * @returns the Host header, or 127.0.0.1 when the request carries none.
 */
export function requestAuthority(headers) {
	const host = headers?.host;
	if (typeof host === "string" && host !== "") return host;
	return "127.0.0.1";
}

/**
 * The origin the browser used, with the scheme it used.
 * @param headers - request headers.
 * @param secure - whether the DSH Web server serves TLS.
 * @returns an absolute origin such as `https://host:3080`.
 */
export function requestOrigin(headers, secure) {
	return `${secure ? "https" : "http"}://${requestAuthority(headers)}`;
}

/** Rewrite the workbench HTML to point at the DSH origin. */
export function rewriteWorkbench(html, { upstreamOrigin, upstreamAuthority, origin, authority }) {
	let out = html;
	if (upstreamOrigin !== "") out = out.split(upstreamOrigin).join(origin);
	if (upstreamAuthority !== "" && upstreamAuthority !== authority) {
		out = out.split(upstreamAuthority).join(authority);
	}
	return out;
}

/**
 * Build the proxy handlers for one mounted VS Code Server.
 * @param options.mountPath - path the server is served under, such as `/dsh-vscode/server`.
 * @param options.upstreamHost - host the server listens on.
 * @param options.upstreamPort - port the server listens on.
 * @param options.token - the server's connection token, injected as a cookie.
 * @param options.secure - whether the DSH Web server serves TLS.
 * @returns handlers for the HTTP route and the upgrade route.
 */
export function createProxy({ mountPath, upstreamHost, upstreamPort, token, secure }) {
	const upstreamOrigin = `http://${upstreamHost}:${upstreamPort}`;
	const upstreamAuthority = `${upstreamHost}:${upstreamPort}`;
	const cookie = `vscode-tkn=${token}`;

	/**
	 * Answer one HTTP request from the editor.
	 * @param req - the incoming request.
	 * @param res - the outgoing response.
	 */
	const handler = (req, res) => {
		const origin = requestOrigin(req.headers, secure);
		const authority = requestAuthority(req.headers);
		const headers = {};
		for (const [key, value] of Object.entries(req.headers)) {
			if (HOP_BY_HOP.has(key) || key === "host" || key === "cookie") continue;
			if (key === "accept-encoding") continue;
			if (value !== undefined) headers[key] = value;
		}
		headers.host = upstreamAuthority;
		headers.cookie = cookie;
		const upstream = httpRequest(
			{ host: upstreamHost, port: upstreamPort, path: req.url, method: req.method, headers },
			(response) => {
				const type = String(response.headers["content-type"] ?? "");
				const outHeaders = {};
				for (const [key, value] of Object.entries(response.headers)) {
					if (HOP_BY_HOP.has(key)) continue;
					// The workbench reads this cookie to build its websocket auth
					// message, so it has to reach the browser as the server set it.
					if (key === "set-cookie") {
						outHeaders[key] = value;
						continue;
					}
					if (key === "location" && typeof value === "string") {
						outHeaders[key] = value.split(upstreamOrigin).join(origin);
						continue;
					}
					if (key === "content-security-policy" && typeof value === "string") {
						outHeaders[key] = value.split(upstreamOrigin).join(origin);
						continue;
					}
					if (value !== undefined) outHeaders[key] = value;
				}
				if (!type.includes("text/html")) {
					res.writeHead(response.statusCode ?? 502, outHeaders);
					response.pipe(res);
					return;
				}
				const chunks = [];
				response.on("data", (chunk) => chunks.push(chunk));
				response.on("end", () => {
					const body = rewriteWorkbench(Buffer.concat(chunks).toString("utf8"), {
						upstreamOrigin,
						upstreamAuthority,
						origin,
						authority,
					});
					outHeaders["content-length"] = String(Buffer.byteLength(body));
					res.writeHead(response.statusCode ?? 200, outHeaders);
					res.end(body);
				});
			},
		);
		upstream.on("error", () => {
			if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
			res.end("VS Code Server is not reachable");
		});
		req.pipe(upstream);
	};

	/**
	 * Carry one websocket upgrade to the editor.
	 * @param req - the incoming request.
	 * @param socket - the raw client socket.
	 * @param head - bytes already read from the client socket.
	 */
	const upgrade = (req, socket, head) => {
		const upstream = connect(upstreamPort, upstreamHost, () => {
			upstream.write(`GET ${req.url} HTTP/1.1\r\n`);
			for (const [key, value] of Object.entries(req.headers)) {
				if (key === "host" || key === "cookie" || key === "accept-encoding") continue;
				if (value !== undefined) upstream.write(`${key}: ${value}\r\n`);
			}
			upstream.write(`host: ${upstreamAuthority}\r\n`);
			upstream.write(`cookie: ${cookie}\r\n`);
			upstream.write("\r\n");
			if (head.length > 0) upstream.write(head);
			socket.pipe(upstream).pipe(socket);
		});
		upstream.on("error", () => socket.destroy());
		socket.on("error", () => upstream.destroy());
		socket.on("close", () => upstream.destroy());
		upstream.on("close", () => socket.destroy());
	};

	return { handler, upgrade, upstreamOrigin, upstreamAuthority, mountPath };
}
