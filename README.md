# Neovim

在 Pi Roam 内直接编辑本机文件。插件启动真正的 Neovim，用 Canvas 绘制代码网格，用 React 绘制命令行和补全菜单；不经过终端，也不要求在 `init.lua` 中安装配套插件。仅 Pi 所有者可操作界面；可按会话授权 Agent 读取和导航。

## 安装

1. 在 **运行 Pi Roam 服务的机器** 上安装 Neovim（macOS 可用 `brew install neovim`）。运行 `which nvim` 记下完整路径。浏览器客户端不需要安装 Neovim。
2. 在仓库目录用 Node.js ≥ 26.15.1 运行 `npm ci`。使用 Pi Roam 的插件管理添加本地来源，选择本仓库目录，应用更改。也可以使用管理目标 Pi 的 CLI：

   ```sh
   pi-roam plugin install "$PWD"
   ```

   使用 **独立安装的 Pi Roam**，不要从本仓库的 `node_modules` 启动目标 Pi 再把本仓库装进它自己。Pi 会拒绝包含其内置插件目录的来源。仅安装你信任的源代码。
3. 在「编程」中点击「新建」旁的更多菜单 →「新建条目…」→ **Neovim**。也可以在有管理员权限的项目中添加此条目。
4. 输入项目目录（例如 `~/Developer/my-project`）和 Neovim 路径，点击「打开 Neovim」。工作目录默认为服务端用户的家目录，不会跟随聊天会话自动切换。若出现 `ENOENT`，请检查目录是否存在，尝试填写 `which nvim` 的绝对路径。GUI 启动的 Pi 不一定继承终端的 `PATH`。

## 使用

- 默认读取服务端用户的 `init.lua`。勾选「使用干净配置启动」可用 `--clean -i NONE` 排查配置问题。启动参数只在创建新进程时生效。
- 点击画布聚焦。试试 `:edit README.md`、`i`、`Esc`、`:w`。`Ctrl-V` 保留给 Vim；粘贴使用 `Cmd-V` 或浏览器支持的 `Ctrl-Shift-V`。鼠标行为由 Neovim 的 `mouse` 选项控制，可运行 `:set mouse=a`。
- 在会话分栏中切换标签时，Neovim 视图保持挂载。鼠标移到编辑器上，点击右下角齿轮打开设置，可调整等宽字体、字号和行高。默认跟随 Pi Roam 深浅色外观，保留可读的语法颜色。取消「跟随 Pi Roam 主题」即可还原 Neovim 原始网格配色，无需重启，也不写入配置文件。
- 默认启用「Pi Roam 原生状态栏」。底部显示模式、当前文件名、未保存标记、只读状态、Visual 选区行数、错误/警告数、行号与屏幕列。宽度足够时还会显示文件类型、编码、光标所在行的百分比和可用的 `gitsigns` 分支。点击右下角齿轮关闭此项可恢复 Neovim 自带的状态栏（包括 lualine）。此功能只在当前进程内注册事件，向浏览器发送元数据而非选中内容，本身不会向 Agent 共享内容。
- `:`、`/` 等命令行和标准补全列表使用网页组件绘制，操作仍由 Neovim 处理。可用 `:set wildoptions=pum wildmode=full` 后输入 `:set nu` 再按 Tab 体验补全。自绘浮窗的插件仍使用网格显示。
- Nerd Font 需安装在**浏览器所在设备**。启动选项和字体偏好保存在当前浏览器，文件内容不写入浏览器存储。
- **断开 ≠ 退出。** 每个条目为每位所有者保留一个进程，重新打开会恢复未保存的 buffer、窗口和撤销历史。同一编辑器只允许一个活动视图，新连接接管后旧视图断开。若需要两个独立实例，请创建两个条目。
- `:qa` 正常退出，`:wqa` 保存全部并退出。断开后不会主动回收进程。**更新或停用插件、重启 Pi、删除条目前请先保存**，进程结束后不保证恢复。重连不会在旧进程消失时静默启动新实例。

## 与会话 Agent 协作（v0.3）

1. **在目标会话内**新建 Neovim 条目。选择项目目录启动，避免使用范围过大的家目录。项目或上级工作区继承的编辑器不可共享。Agent 需有此条目的 `agent` 权限（默认 Editor 及以上）。
2. 点右下角 `PI` → **仅读取**。灰色表示关闭，蓝色表示已共享。**共享不只限于选区**：包括未命名缓冲区、启动目录下普通的已列出缓冲区、未保存内容、诊断和磁盘差异。请先关闭含敏感信息的缓冲区。仅按工具调用读取，返回的内容可能进入模型上下文和聊天历史。
3. 用 `v`、`V` 或 `Ctrl-V` 选中代码，保持选区，直接在同一会话问「我现在选中的代码是什么？」。无需保存或复制。没有活动选区时不会拿上次选区代替。
4. 如需跳转，选择 **读取与导航**（`PI ↗`）。这允许打开启动目录内的现有普通文件、移动光标、短暂高亮和新建当前文件的 quickfix 列表。仅 Normal 模式可用。打开文件会跳过切换时的自动命令和 modeline，因此文件类型或 LSP 可能不会自动启动。
5. `PI` 菜单显示关联会话。切换同一会话内的标签且视图仍挂载时继续共享；切到其他会话、视图卸载时暂停共享。同一页面重新打开原会话的编辑器时，只有同一登录身份、同一进程且权限仍有效才自动恢复。选择「关闭共享」或「断开」可明确撤销；其他窗口接管、网络断线或刷新页面后需重新开启。撤销不会清除已返回的结果。

工具命名空间 `pinvim__editor__editor`：`editors` 列出共享编辑器，有多个时需通过 `editor` 指定条目 ID。`context`、`selection`、`buffers`、`buffer`、`diagnostics`、`diff` 为读取工具，`open`、`jump`、`highlight`、`quickfix` 为导航工具。行号和 UTF-8 字节列从 1 开始，结束行包含在内。每次读取缓冲区最多 500 行、64 KiB；选区过大时拒绝读取。`diff` 比较当前缓冲区和磁盘文本，不是 Git diff。建议使用 Neovim 0.13。

## 权限与限制

Neovim 可以运行 shell 命令，工作目录不是沙箱。只允许已登录的 Pi 所有者并具备条目 Admin 权限的人连接。不要运行不可信的可执行文件、项目配置或插件。仅支持 Pi 服务端本机，不会自动在 SSH 项目或远端机器上启动。Agent 连接不暴露任意命令、按键、Lua 或 RPC，也不拦截其他工具写盘。

使用 `ext_linegrid`、`ext_hlstate`、`ext_cmdline` 和 `ext_popupmenu`。标准补全列表为键盘操作，尚未支持鼠标点选。浏览器保留快捷键可能无法转发；未提供终端图片协议、独立 GUI 多窗口或跨设备剪贴板同步。单次输入帧限制为 1 Mi 个 UTF-16 码元（含 JSON），超限会断开 UI。剪贴板复制依赖 Neovim 自身的 provider。已用 Chrome 自动化验证中文合成提交，原生候选窗位置和不同输入法仍需真机体验。

## 开发与验证

```sh
npm ci
npm run check       # TypeScript strict、Prettier、Pi Roam plugin check
npm test            # 渲染、输入、协议、真实 Neovim 和 Pi 会话 Agent 测试
npm run test:e2e    # 需要 Google Chrome 和 nvim
npm run test:session # 深色会话分栏、尺寸和切换标签回归测试
```

设置 `NVIM_BIN` 指定 Neovim 绝对路径。找不到 `nvim` 时部分进程测试会跳过，端到端测试不会跳过。`ROAM_CLI` 可指定另一个版本的 `dist/pi-roam.js`。端到端测试用临时 `--dir` 和随机本机端口启动隔离的 Pi，安装插件，通过真实 Coding 页面创建条目，验证启动错误、IME、调整尺寸、断开、重连、刷新和写盘，最后停止测试 Pi。不要并行复用同一用户数据目录。

| 模块 | 职责 |
| --- | --- |
| `contract.ts`、`plugin.ts` | Thing、权限、消息和视图声明 |
| `server.ts` | 单次签名连接、权限跟踪、实例和视图切换 |
| `worker.ts`、`tools.ts` | 会话工具注册与共享编辑器发现 |
| `src/access.ts`、`src/bridge.ts`、`src/bridge-lua.ts` | 授权校验、请求白名单和固定 Neovim 操作 |
| `src/engine.ts` | 子进程、Msgpack-RPC、UI attach/detach |
| `src/protocol.ts` | 浏览器消息类型、输入边界 |
| `web.tsx`、`editor.module.css` | 启动面板、重连、尺寸与偏好 |
| `src/overlays.tsx`、`src/overlay-state.ts` | 命令行、UTF-8 光标和补全列表 |
| `src/status-bridge.ts`、`src/status.ts`、`src/statusline.tsx` | 当前窗口元数据、模式和响应式状态栏 |
| `src/theme.ts` | Pi 主题令牌和网格高亮映射 |
| `src/renderer.ts`、`src/input.ts` | Canvas 增量绘制、键盘、输入法与鼠标 |

协议参考：Neovim `:help ui-linegrid`、`:help api-ui`、`:help rpc`。修改本地来源后，在 Pi 的插件管理中应用更改前先保存编辑器中的文件。
