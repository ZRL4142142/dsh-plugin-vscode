# 更新记录

## 1.4.0

- 修复：远程电脑打开 DSH 网页版的 VS Code 页签时一直显示「页面还没拿到 VS Code 的连接信息」。编辑器改走 DSH 网页服务器的同源反向代理（默认 `/dsh-vscode/server`），浏览器不再需要访问机器的 18080 端口。
- 新增：代理会按当前访问地址改写 VS Code 返回页面里的 `remoteAuthority`、资源地址和 CSP，WebSocket 升级也走同一路径，所以远程电脑和 HTTPS 部署都能用。
- 新增：已认证的 `/dsh-vscode/config` 接口。页面在插件加载之前就已打开时也能拿到挂载路径并自动重试，不再要求刷新。
- 新增：`serverBasePath` 配置项；`host` 默认只绑定回环地址，`port` 变为内部端口。
- 修复：桌面端（`dsh-app://`）仍直接连本机回环端口，行为不变。

## 1.3.0

- 新增：`vscodeVersion` 锁定 VS Code 版本（如 `1.148.0`）。通过 GitHub 的发布 tag 解析 commit，从 `commit:<commit>` 地址下载，装在 `server-<版本>` 目录，方便让语言包与编辑器版本保持一致。

## 1.2.0

- 新增：内置 JetBrains Mono（latin / latin-ext，400/700），启动时装进 workbench 的 CSS，并在用户没自定义字体时把编辑器、终端字体默认成它；`font: false` 可关闭。

## 1.1.0

- 新增：检查已安装语言包的版本与 VS Code 是否匹配，不匹配时在编辑器上方提示并写日志（语言包落后一个版本会让界面文字错位、`{0}` 不被替换）。

## 1.0.2

- 修复：端口被占用时页签一直停在「正在启动」。现在 VS Code Server 的 `EADDRINUSE` 会直接报「端口已被占用」，不再重试，也不会留下僵留进程。
- 修复：重启计数在每次启动时被清零，导致持续失败会无限重启。现在只有服务真正开始监听才清零。
- 新增：启动看门狗——45 秒内没有报出监听端口就判定失败，并附上日志里的最后一条错误。
- 新增：`serverDir` 指向解压出来的父目录时，自动往下找一层 `out/server-main.js`。
- 修复：打开目录在插件激活时就解析，可能拿到 `~` 而不是 DSH 工作目录；现在改为打开页签时解析。
- 修复：解压失败时不再删掉已下载的压缩包，重试只重新解压。
- 修复：桌面端（`dsh-app://` 来源）拿不到健康状态时一直显示「正在启动」；现在 5 秒后直接挂载编辑器。

## 1.0.1

- README 增加使用场景；市场简介改为场景化文案（8 种语言）。

## 1.0.0

- 首个版本：右侧栏 VS Code 页签、跨平台自动下载、许可确认、断点续传、连接令牌、进程守护。

---

# Changelog

## 1.4.0

- Fix: the VS Code tab on a remote machine's DSH Web showed "No VS Code connection details yet". The editor now goes through a same-origin reverse proxy on the DSH Web server (default `/dsh-vscode/server`), so the browser no longer needs to reach port 18080.
- New: the proxy rewrites the `remoteAuthority`, resource URLs, and CSP in the page VS Code returns to the address the browser used, and forwards WebSocket upgrades on the same path, so remote machines and HTTPS deployments work.
- New: an authenticated `/dsh-vscode/config` route. A page opened before the plugin loaded still learns the mount path and retries on its own, with no reload.
- New: `serverBasePath` config; `host` now defaults to loopback only and `port` is an internal port.
- Fix: desktop shells (`dsh-app://`) still connect to the loopback port directly, unchanged.

## 1.3.0

- New: `vscodeVersion` pins a VS Code release (for example `1.148.0`): the tag is resolved to a commit through GitHub, downloaded from `commit:<commit>`, and installed under `server-<version>` so a language pack can match the editor.

## 1.2.0

- New: bundled JetBrains Mono (latin / latin-ext, 400 and 700) installed into the workbench stylesheet, defaulting the editor and terminal font when the user has not chosen one; `font: false` turns it off.

## 1.1.0

- New: compares installed language pack versions with VS Code and shows a notice above the editor (plus one log warning) when they differ; a language pack one release behind garbles labels and leaves `{0}` placeholders.

## 1.0.2

- Fix: a busy port left the tab at "Starting" forever. `EADDRINUSE` from the server now reports the port conflict, stops retrying, and leaves no stray process.
- Fix: the restart counter reset on every spawn, so a persistent failure restarted forever. It now resets only once the server reports its listener.
- New: a 45-second startup watchdog fails the start and quotes the last error log line.
- New: `serverDir` may point at the extracted parent directory; the server is found one level down.
- Fix: the open folder was resolved at activation, which could yield `~` instead of the DSH working directory; it is resolved when a tab opens.
- Fix: a failed extraction no longer deletes the downloaded archive, so a retry only re-extracts.
- Fix: on Desktop (`dsh-app://` origin) with no health data the tab stayed at "Starting"; it now mounts the editor after five seconds.

## 1.0.1

- README use cases; scenario-driven marketplace summaries in eight locales.

## 1.0.0

- First release: right-sidebar VS Code tab, cross-platform download, license confirmation, resumable download, connection token, process supervision.
