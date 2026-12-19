# dsh-plugin-vscode

**中文** | [English](#english)

在 DSH 网页版的右侧栏里加一个 **VS Code** 页签，由插件负责安装和运行本机的 VS Code Server（Microsoft 官方 web 构建），默认打开 DSH 的工作目录。

## 使用场景

- **AI 改代码，你当场把关**：AI 在对话里写文件，右侧 VS Code 自动刷新；用源码管理面板看 diff、回滚或直接改，不用切应用。
- **手机上的完整 IDE**：微软市场全量扩展都能装（中文语言包、GitLens、Jupyter、Markdown 预览等），调试面板和内置终端都在。
- **和 AI 共用一套环境**：内置终端就是同一个 shell，AI 装的依赖、配的变量，你敲命令立刻生效。
- **Git 全流程在手机上完成**：暂存、提交、切分支、看历史，提交信息可以让 AI 写。
- **临时起个服务自己看**：终端里 `python -m http.server`，再用 Simple Browser 打开 `localhost:8000`。
- **每个对话独立页签**：切换会话不重载，打开的文件夹、未保存的编辑和终端都保留。

## 特性

- 支持 Linux（x64 / arm64 / armhf / Alpine arm64）、macOS（Apple Silicon、Intel）和 Windows（x64 / arm64）：首次使用时自动下载对应平台的 VS Code Server，之后随引擎启动、随引擎停止。
- 首次使用前在页签里展示 Microsoft 的许可条款，由用户点击确认后才下载。
- 编辑器经 DSH 网页服务器的同源反向代理访问（默认挂在 `/dsh-vscode/server`），服务本身只监听本机回环地址：不用额外开放 18080 端口，远程电脑上的网页版和 HTTPS 部署也能直接用。
- 下载和解压进度、失败原因和重试都在页签里显示。

## 使用

1. 安装插件后打开任意对话，展开右侧栏，在引导页点 **VS Code**。
2. 首次会提示接受许可条款，点「同意并继续」后开始下载（约 250 MB）。
3. 下载完成后自动启动并打开编辑器；第一次会询问是否信任文件夹。

## 锁定 VS Code 版本

语言包通常比 VS Code 慢一版，跨版本会串行错位。想在中文界面下稳定使用，把 `vscodeVersion` 设成语言包对应的版本（如 `1.148.0`）：插件通过 GitHub 的发布 tag 解析出 commit，从微软的 `commit:<commit>` 地址下载，并装到 `server-<版本>` 目录，之后可以随时切回最新版。

## 字体

插件内置 **JetBrains Mono**（latin 与 latin-ext 子集，400/700 两档）。启动时把字体复制到 VS Code 的静态目录，在 `workbench.css` 末尾加 `@font-face`；如果你还没自己设置字体，还会把这几项写进用户设置（已有的值不会被覆盖）：

```json
"editor.fontFamily": "'JetBrains Mono', 'Droid Sans Mono', monospace",
"editor.fontLigatures": true,
"terminal.integrated.fontFamily": "'JetBrains Mono', monospace"
```

配置 `font: false` 可以完全关掉。字体按 SIL Open Font License 1.1 分发，全文见 `fonts/OFL.txt`。

## 语言包与版本

插件会读取 VS Code 的扩展目录，检查已安装语言包的版本（如 `1.148.x`）是否与当前 VS Code（如 `1.149.0`）匹配。不匹配时编辑器上方会出现一条提示，日志里也会记录一条警告：语言包比 VS Code 慢一个版本时，界面文字会错位成别的词、`{0}` 占位符也不会被替换。处理方式是等官方发布对应版本的语言包并在扩展里更新，或先禁用它。

## 配置

插件声明了配置结构，可以在 App 的插件详情里直接修改（开关、选项和输入框），也可以写进 `cordis.patch.yml` 里该行的 `config`。下面字段都有默认值：

| 字段 | 默认 | 说明 |
|---|---|---|
| `folder` | DSH 默认工作目录 | 编辑器打开的目录 |
| `host` | `auto` | 内部服务的监听地址；`auto` 绑定回环地址，浏览器经 DSH 网页服务器访问 |
| `port` | `18080` | 内部服务监听端口 |
| `serverBasePath` | `/dsh-vscode/server` | 编辑器在 DSH 网页服务器上的挂载路径，不能为 `/` |
| `dataDir` | 系统用户数据目录下的 `dsh-vscode` | 下载的服务、令牌、日志所在目录 |
| `serverDir` | 自动 | 指定已有的 VS Code Server 目录，则不再下载 |
| `downloadBase` | `https://update.code.visualstudio.com` | 下载源，可换成镜像 |
| `quality` | `stable` | `stable` 或 `insider` |
| `telemetryLevel` | `off` | 传给 VS Code Server 的遥测级别 |
| `acceptLicenseTerms` | `false` | 设为 `true` 则跳过页签里的许可确认 |
| `autoStart` | `false` | 设为 `true` 则随引擎启动服务，而不是等打开页签 |
| `autoDownload` | `true` | 设为 `false` 则只提示，由用户点击下载 |
| `autoRestart` | `true` | 服务异常退出后自动重启（最多 5 次） |
| `font` | `true` | 内置 JetBrains Mono：装进 workbench 并作为默认字体 |
| `vscodeVersion` | 空（最新稳定版） | 锁定 VS Code 版本，例如 `1.148.0`；装到 `server-<版本>` 目录 |

## 远程访问

编辑器不单独暴露端口。浏览器打开 DSH 网页版的地址经过反向代理和 WebSocket 升级，编辑器页面里的服务器地址（`remoteAuthority`）、资源地址和 CSP 都按当前访问 DSH 的地址改写，所以手机、局域网里的电脑、SSH 端口转发后的浏览器看到的都是同一个可用的编辑器。

## 已知限制

- 编辑器主题由 VS Code 自己决定，不跟随 DSH 的明暗切换。
- 日志在 `<dataDir>/dsh-vscode.log`。

## 许可

插件代码以 MIT 许可发布（见 `LICENSE`）。VS Code Server 不包含在插件里，由插件在首次使用时从 Microsoft 下载，适用 [VS Code Server 许可条款](https://aka.ms/vscode-server-license)（见 `NOTICE`）。

---

<a id="english"></a>

# English

Adds a **VS Code** tab to the DSH Web right sidebar. The plugin installs and runs a local VS Code Server (Microsoft's web build) and opens the DSH working directory in it.

## Use cases

- **Review what the AI writes, live**: files the agent edits refresh in the editor beside the conversation; use the Source Control panel to inspect diffs, revert, or fix by hand.
- **A full IDE on the phone**: install any extension from the Microsoft marketplace (language packs, GitLens, Jupyter, Markdown preview) and use the debug panel and integrated terminal.
- **One environment with the agent**: the integrated terminal is the same shell, so dependencies and variables the agent installs are immediately available.
- **Git end to end on the phone**: stage, commit, branch, and browse history; let the agent write the commit message.
- **Spin up a local service to look at**: run `python -m http.server` in the terminal and open `localhost:8000` in Simple Browser.
- **One tab per conversation**: switching sessions keeps the open folder, unsaved edits, and terminals.

## Features

- Linux (x64 / arm64 / armhf / Alpine arm64), macOS (Apple Silicon and Intel), and Windows (x64 / arm64): the matching VS Code Server is downloaded on first use, then started and stopped with the engine.
- The tab shows Microsoft's license terms before the first download; nothing is downloaded until the user agrees.
- The editor is reached through a same-origin reverse proxy on the DSH Web server (mounted at `/dsh-vscode/server`), while the server itself binds loopback only: no extra port to open, and remote machines or HTTPS deployments work as they are.
- Download and extraction progress, failure reasons, and retry are shown in the tab.

## Use

1. Open a conversation, expand the right sidebar, and choose **VS Code** on the guide page.
2. Accept the license terms when prompted; the download (about 250 MB) starts.
3. The editor opens once the server is up; VS Code asks whether to trust the folder on first open.

## Pinning a VS Code release

Language packs usually trail VS Code by one release, and a mismatch garbles labels. To keep a translated UI stable, set `vscodeVersion` to the release your language pack targets (for example `1.148.0`): the plugin resolves the release tag to a commit through GitHub, downloads `commit:<commit>` from Microsoft, and installs it under `server-<version>`, so switching back to latest later is a config change.

## Font

The plugin bundles **JetBrains Mono** (latin and latin-ext subsets, weights 400 and 700). On start it copies the files into VS Code's static directory and appends `@font-face` rules to `workbench.css`; when you have not chosen a font yourself it also writes these defaults into your user settings (existing values are never overwritten):

```json
"editor.fontFamily": "'JetBrains Mono', 'Droid Sans Mono', monospace",
"editor.fontLigatures": true,
"terminal.integrated.fontFamily": "'JetBrains Mono', monospace"
```

Set `font: false` to turn it off. The font is distributed under the SIL Open Font License 1.1; the full text is in `fonts/OFL.txt`.

## Language packs and versions

The plugin reads VS Code's extension directory and checks whether each installed language pack (for example `1.148.x`) matches the running VS Code (for example `1.149.0`). On a mismatch it shows a notice above the editor and writes one warning to the log: a language pack one release behind VS Code produces wrong labels and unresolved `{0}` placeholders. Wait for the matching language pack release and update it in Extensions, or disable it for now.

## Configuration

The plugin declares its config schema, so every field can be edited in the app's plugin details page or written to the plugin row's `config`. All fields have defaults:

| Field | Default | Meaning |
|---|---|---|
| `folder` | DSH default working directory | Folder the editor opens |
| `host` | `auto` | Listen address of the internal server; `auto` binds loopback, browsers go through the DSH Web server |
| `port` | `18080` | Internal server port |
| `serverBasePath` | `/dsh-vscode/server` | Path the editor is mounted under on the DSH Web server; `/` is not supported |
| `dataDir` | `dsh-vscode` under the OS user-data directory | Server download, token, and logs |
| `serverDir` | automatic | Use an existing VS Code Server instead of downloading |
| `downloadBase` | `https://update.code.visualstudio.com` | Download origin; may be a mirror |
| `quality` | `stable` | `stable` or `insider` |
| `telemetryLevel` | `off` | Telemetry level passed to the server |
| `acceptLicenseTerms` | `false` | `true` skips the in-tab license prompt |
| `autoStart` | `false` | `true` starts the server with the engine instead of on first use |
| `autoDownload` | `true` | `false` asks before downloading |
| `autoRestart` | `true` | Restart the server after an unexpected exit (up to 5 times) |
| `font` | `true` | Bundle JetBrains Mono into the workbench and use it by default |
| `vscodeVersion` | empty (latest stable) | Pin a VS Code release, e.g. `1.148.0`; installed under `server-<version>` |

## Remote access

The editor opens no separate port. A browser uses the address it already reaches DSH at: the reverse proxy forwards HTTP and WebSocket upgrades, and the editor page's server address (`remoteAuthority`), resource URLs, and CSP are rewritten to the address the browser used. Phones, other machines on the LAN, and browsers behind an SSH port forward all reach the same working editor.

## Known limitations

- The editor theme follows VS Code, not the DSH theme.
- Logs: `<dataDir>/dsh-vscode.log`.

## License

The plugin code is MIT (`LICENSE`). VS Code Server is not bundled; the plugin downloads it from Microsoft on first use under the [VS Code Server license terms](https://aka.ms/vscode-server-license) (see `NOTICE`).
