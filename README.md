# Neovim

在 Pi Roam 内编辑本机或当前会话机器上的文件。插件启动真正的 Neovim，用 Canvas 绘制代码网格，用 React 绘制命令行和补全菜单；不经过终端，也不要求在 `init.lua` 中安装配套插件。仅 Pi 所有者可操作界面；同会话中有权限的 Agent 可直接读取和导航。

## 安装

1. 在 **运行编辑器的目标机器** 上安装 Neovim（macOS 可用 `brew install neovim`）。运行 `which nvim` 记下完整路径。浏览器客户端不需要安装 Neovim。
2. 在仓库目录用 Node.js ≥ 26.15.1 运行 `npm ci`。使用 Pi Roam ≥ 1.11 的插件管理添加本地来源，选择本仓库目录，应用更改。也可以使用管理目标 Pi 的 CLI：

   ```sh
   pi-roam plugin install "$PWD"
   ```

   使用 **独立安装的 Pi Roam**，不要从本仓库的 `node_modules` 启动目标 Pi 再把本仓库装进它自己。Pi 会拒绝包含其内置插件目录的来源。仅安装你信任的源代码。
3. 在「编程」中点击「新建」旁的更多菜单 →「新建条目…」→ **Neovim**。也可以在有管理员权限的项目中添加此条目。
4. 在会话内新建时，Neovim 自动跟随会话的机器和工作目录打开，无需确认。没有会话目标时默认直接在服务端用户的家目录打开。启动失败时可展开「下次启动设置」修改参数，点击「重新连接」重试；远程开发见下节。若出现 `ENOENT`，请检查目录是否存在，尝试填写 `which nvim` 的绝对路径。GUI 启动的 Pi 不一定继承终端的 `PATH`。

### macOS：长按按键连续移动（可选）

如果在 Pi Roam 桌面应用中长按 `h`、`j`、`k`、`l` 只移动一次，但方向键能连续移动，请在**运行 Pi Roam 桌面应用的 Mac** 上执行以下命令，然后完全退出（⌘Q）并重新打开 Pi Roam。即使 Neovim 运行在远程机器上，也只需在本机设置。

```sh
defaults write com.earendil.pi-roam ApplePressAndHoldEnabled -bool false
```

这会让整个 Pi Roam 应用长按字母时重复输入，而不是弹出重音字符菜单，不影响其他应用。要恢复系统默认行为，执行以下命令后重启 Pi Roam：

```sh
defaults delete com.earendil.pi-roam ApplePressAndHoldEnabled
```

## 会话机器与配置同步（v0.4）

1. 在 Pi Roam 配置 SSH Machine，并将会话的工作位置设为该机器上的项目目录。**在该会话内新建** Neovim 条目。需要已登录的 Pi 所有者、编辑器 Admin、目标 Machine 的 Use 权限，以及会话 Worker 对机器的 Work 权限。上级项目继承的编辑器仍走本机模式。
2. 本机和远程会话均自动跟随，默认使用目标机器原有配置。在编辑器右下角齿轮 →「下次启动设置」更改启动选项；保存文件并退出后，重新打开同一条目生效。Neovim 路径是目标机器的 `nvim` 或绝对路径。Pi Roam Worker 必须已连接，目标需支持 `MachineProcesses`；失败不会自动改在本机执行。
3. 选择「目标机器原有配置」、干净配置，或「从本机同步的配置」。首次使用同步配置时，先按「同步配置」，检查文件列表和目标，确认后再打开。运行中在同步模式下按 **⌘⇧U / Ctrl+Shift+U** 或点击底栏机器名 →「同步配置」，确认后更新；不会自动重启。保存并 `:qa` 后重新启动以完整加载新配置。
4. 底栏显示实际机器，悬停或点击可查看完整工作目录。已启动的实例不会随位置切换迁移。浏览器断开可重连仍存活的进程；**Worker 退出、Work 撤销或 SSH/pi-env 连接中断可能终止进程，未保存内容可能丢失**。重启不是恢复。聚焦编辑区时，普通模式下对未修改的普通缓冲区执行 `:checktime %`，遵守 Neovim 的 `autoread` 设置。

同步为手动单向全量快照，从 **Pi 服务端** 的 `$XDG_CONFIG_HOME/nvim`（默认 `~/.config/nvim`，不是浏览器所在设备）到目标机器的 `$XDG_CONFIG_HOME/pi-nvim`。仅同步模式设置 `NVIM_APPNAME=pi-nvim`；Machine 模式同时设置 `PI_NVIM=1` 和 `PI_NVIM_REMOTE=1`。直接运行 `nvim` 的配置不变。插件、LSP、Treesitter 等需在目标端安装；路径应使用 `vim.fn.stdpath()`。硬编码路径和用户配置执行的写入不受此隔离保护。

- 目标需要 Python 3，原子更新依赖 Linux `renameat2` 或 macOS `renamex_np`。先在同一文件系统暂存；仅替换 pi-nvim 管理且内容未变的目录。已有未托管目录或远端修改（包括插件改写锁文件）会拒绝覆盖。请先自行比较、备份和移走冲突目录。更新会移除本次快照中已不存在的受管文件；没有版本历史或反向同步。
- 限 2,048 个文件、8 MiB 内容。本地 `nvim` 目录可通过符号链接指向配置仓库；同步时只解析一次根目录，不跟随目录内部的符号链接。`$XDG_CONFIG_HOME` 和远端目标目录仍不允许使用符号链接。跳过 `.git`、`.env`、常见密钥文件和 `local.lua` 等。可在配置目录创建 `.pi-nvimignore`，每行一个 glob，如 `lua/personal/**`、`*.private.lua`，`#` 开头为注释。文件名过滤**不能识别嵌入 Lua 的凭据**，请先检查内容，仅向可信机器发送。预览两分钟有效，确认发送的是预览时的快照。

## 点击文件打开 Neovim（实验性）

在 Coding 会话中，Pi 所有者点击聊天文件链接或 Files 文件树中的文本文件时，插件会复用本会话同机器的 Neovim，断开时尝试重连，没有会话内条目时自动新建。带行号的链接会定位并居中。图片、音视频和 PDF 优先由 Pi Roam 预览。其他文件（包括 HTML、无后缀文件）由目标机器上的 Neovim 读取前 8 KiB，含 NUL 或异常控制字符时回退到原生预览。仅在 Normal 模式切换普通缓冲区，不强制保存或丢弃修改。机器不匹配、启动或打开失败时回退到原生预览。

**默认开启，只在可信会话中使用。** 点击文件启动编辑器与手动连接具有相同权限：会运行目标机器上的 Neovim 配置、文件类型自动命令，并允许已有 `agent` 权限的同会话 Agent 在其中执行 Lua。可在编辑器右下角齿轮取消「使用 Neovim 打开文本文件（实验性）」，设置保存在当前浏览器中，关闭不会断开已有连接。

无需修改 Pi Roam。插件临时包装会话的 `SessionSide.open`，依赖 `pi.files` 的内部行号存储约定；Pi Roam 升级可能影响接管或行号跳转。不支持包装时保留原生入口。

## 使用

- 默认读取目标机器用户的 `init.lua`。选择「使用干净配置启动」可用 `--clean -i NONE` 排查配置问题。启动参数只在创建新进程时生效。
- 空白启动时显示 Pi × NVIM 字符首页，沿用当前配色，按键后直接进入正常操作。若要隐藏首页，在 `init.lua` 中加入 `vim.opt.shortmess:append("I")`。
- 点击画布聚焦。试试 `:edit README.md`、`i`、`Esc`、`:w`。`Ctrl-V` 保留给 Vim；粘贴使用 `Cmd-V` 或浏览器支持的 `Ctrl-Shift-V`。鼠标行为由 Neovim 的 `mouse` 选项控制，可运行 `:set mouse=a`。
- 在会话分栏中切换标签时，Neovim 视图保持挂载。鼠标移到编辑器上，点击右下角齿轮打开设置，可调整等宽字体、字号和行高。默认跟随 Pi Roam 深浅色外观，使用珊瑚红、蓝色和琥珀黄区分关键字、函数与类型、字符串与数字，由 Neovim 应用两套独立的明暗色板。取消「跟随 Pi Roam 主题」即可还原 Neovim 原始网格配色，无需重启，也不写入配置文件。
- 默认启用「Pi Roam 原生状态栏」。底部显示模式、当前文件名、未保存标记、只读状态、Visual 选区行数、错误/警告数、行号与屏幕列。宽度足够时还会显示文件类型、编码、光标所在行的百分比和可用的 `gitsigns` 分支。点击右下角齿轮关闭此项可恢复 Neovim 自带的状态栏（包括 lualine）。此功能只在当前进程内注册事件，向浏览器发送元数据而非选中内容，本身不会向 Agent 共享内容。
- `:`、`/` 等命令行和标准补全列表使用网页组件绘制，操作仍由 Neovim 处理。可用 `:set wildoptions=pum wildmode=full` 后输入 `:set nu` 再按 Tab 体验补全。自绘浮窗的插件仍使用网格显示。
- Nerd Font 需安装在**浏览器所在设备**。启动选项和字体偏好保存在当前浏览器，文件内容不写入浏览器存储。
- **断开 ≠ 退出。** 每个条目为每位所有者保留一个进程，重新打开会恢复未保存的 buffer、窗口和撤销历史。同一编辑器只允许一个活动视图，新连接接管后旧视图断开。若需要两个独立实例，请创建两个条目。
- `:q` 关闭当前 Neovim 窗口。最后一个窗口正常退出时自动关闭对应的 Pi 标签（独立页面返回工作空间），不删除条目。若未保存而 Neovim 拒绝退出，标签保持打开。`:qa` 退出全部窗口，`:wqa` 保存全部并退出。断开后不会主动回收进程。**更新或停用插件、重启 Pi、删除条目前请先保存**，进程结束后不保证恢复。重连不会在旧进程消失时静默启动新实例。

## 用 `::` 向会话发消息

在会话内创建的 Neovim 条目中，Normal 模式输入 `::帮我跑测试` 并按回车。第二个冒号会展开为 `Pi `，也可以直接输入 `:Pi 帮我跑测试`。消息以 **Neovim** 的名义发给该会话的主 Agent；忙时排队，不切换焦点，不保存文件。

- 普通命令只发送问题（最多 16 KiB）。用 `v`、`V` 或 `Ctrl-V` 选中代码后输入 `::解释这段`，会附带文件名、行号和实际选中文本（含未保存内容，最多 500 行、64 KiB）。发送前请检查是否含敏感信息。
- 需要会话发送权限。上级工作区继承的条目不能发送。
- 仅支持在内置命令行显示完整命令后按回车发送。已有 `:Pi` 命令或缩写不会被覆盖；若已有冲突的命令行映射，请直接使用 `:Pi`。

## 与会话 Agent 协作

**仅在可信会话中连接。** 已有 `agent` 权限的同会话 Agent 无需另行确认即可在编辑器内执行任意 Lua，能以 Neovim 进程的身份读写文件、执行系统命令，包括在远程机器上。下述导航工具的限制不适用于 `lua`。

1. **在目标会话内**新建 Neovim 条目。项目或上级工作区继承的编辑器不可共享。Agent 需有此条目的 `agent` 权限（默认 Editor 及以上）。
2. 编辑器连接就绪后，同会话中有权限的 Agent 即可读取和导航，无需额外授权。**读取范围不只限于选区**：包括未命名缓冲区、启动目录内外的普通已列出缓冲区、未保存内容、诊断和磁盘差异。仅按工具调用读取，返回的内容可能进入模型上下文和聊天历史。请避免在此编辑器中打开敏感信息。
3. 用 `v`、`V` 或 `Ctrl-V` 选中代码，保持选区，直接在同一会话问「我现在选中的代码是什么？」。无需保存或复制。没有活动选区时不会拿上次选区代替。
4. `open` 可以打开目标机器上 Neovim 有权读取的现有普通文件（最大 8 MiB），包括 `/tmp` 下的 worktree 文件。支持绝对路径、`..` 和符号链接；相对路径始终以启动目录为基准，不随 `:cd` 改变。Agent 还可以移动光标、短暂高亮和新建当前文件的 quickfix 列表。仅 Normal 模式可用。打开文件会跳过切换时的自动命令和 modeline，因此文件类型或 LSP 可能不会自动启动。
5. 切换标签时，连接仍在的编辑器继续可用。断开连接或卸载视图后，Agent 无法再通过插件访问该编辑器；连接恢复后自动可用。断开不会清除已返回的结果。

工具命名空间 `pinvim__editor__editor`：`lua({code})` 执行 Lua（最多 8192 字符），返回 `{value}`（JSON 最多 64 KiB，无返回值时为 `null`）。`editors` 列出已连接的编辑器，有多个时需通过 `editor` 指定条目 ID。`context`、`selection`、`buffers`、`buffer`、`diagnostics`、`diff` 为读取工具，`open`、`jump`、`highlight`、`quickfix` 为导航工具。行号和 UTF-8 字节列从 1 开始，结束行包含在内。每次读取缓冲区最多 500 行、64 KiB；选区过大时拒绝读取。`diff` 比较当前缓冲区和磁盘文本，不是 Git diff。建议使用 Neovim 0.13。

## 权限与限制

Neovim 可以运行 shell 命令，工作目录不是沙箱。只允许已登录的 Pi 所有者并具备条目 Admin 权限的人连接。不要运行不可信的可执行文件、项目配置或插件。会话 Machine 模式通过 Pi Roam Worker 运行 `nvim --embed`，不自行管理 SSH，也不复制项目文件。当前面向 POSIX 目标。`lua` 可直接调用 `vim.api`、`vim.cmd` 和系统命令。断开连接不会终止已启动的任务或撤销修改。

使用 `ext_linegrid`、`ext_cmdline` 和 `ext_popupmenu`。标准补全列表为键盘操作，尚未支持鼠标点选。浏览器保留快捷键可能无法转发；未提供终端图片协议、独立 GUI 多窗口或跨设备剪贴板同步。单次输入帧限制为 1 Mi 个 UTF-16 码元（含 JSON），超限会断开 UI。剪贴板复制依赖 Neovim 自身的 provider。已用 Chrome 自动化验证中文合成提交，原生候选窗位置和不同输入法仍需真机体验。

## 开发与验证

内嵌 Lua 源码位于 `src/lua/pi-nvim/`。服务端加载插件时用 Chord 的 `pluginFile()` 直接读取源码，无需预构建，也不要求远程机器安装这些文件。修改 Lua 后需重新加载服务端插件并新建编辑器进程。每个 Neovim 进程首次连接时由 `init.lua` 在内存中编译模块，之后只发送 `dispatch.lua` 和 Msgpack 参数。重新连接复用模块，不写入用户的 Neovim 配置。

```sh
npm ci
npm run check       # TypeScript strict、Prettier、Pi Roam plugin check
npm test            # 渲染、输入、协议、真实 Neovim 和 Pi 会话 Agent 测试
npm run test:e2e    # 需要 Google Chrome 和 nvim
npm run test:files   # 文件链接、自动创建、复用、重连、行号与原生回退
npm run test:session # 深色会话分栏、尺寸和切换标签回归测试
npm run test:machine # 此设备的真实 Machine 通道、隔离配置、同步快捷键和写盘；不代表已验证 SSH
```

设置 `NVIM_BIN` 指定 Neovim 绝对路径。找不到 `nvim` 时部分进程测试会跳过，端到端测试不会跳过。`ROAM_CLI` 可指定另一个版本的 `dist/pi-roam.js`。端到端测试用临时 `--dir` 和随机本机端口启动隔离的 Pi，安装插件，通过真实 Coding 页面创建条目，验证启动错误、IME、调整尺寸、断开、重连、刷新和写盘，最后停止测试 Pi。不要并行复用同一用户数据目录。

| 模块 | 职责 |
| --- | --- |
| `contract.ts`、`plugin.ts` | Thing、权限、消息和视图声明 |
| `server.ts` | 单次签名连接、权限跟踪、实例和视图切换 |
| `worker.ts`、`tools.ts` | 会话工具注册与已连接的编辑器发现 |
| `src/access.ts`、`src/bridge.ts`、`src/lua/pi-nvim/agent.lua`、`src/lua/pi-nvim/selection.lua`、`src/lua/pi-nvim/highlight.lua` | 授权校验、请求白名单和固定 Neovim 操作 |
| `src/engine.ts`、`src/transport.ts` | 本机 / Machine 进程、Msgpack-RPC、UI attach/detach |
| `machine.ts`、`src/machine-server.ts`、`src/machine-worker.ts` | Worker 会话权限、进程队列和二进制管道转发 |
| `src/config-sync.ts` | 本机配置快照与目标端隔离安装 |
| `src/protocol.ts` | 浏览器消息类型、输入边界 |
| `web.tsx`、`editor.module.css` | 启动面板、重连、尺寸与偏好 |
| `src/overlays.tsx`、`src/overlay-state.ts` | 命令行、UTF-8 光标和补全列表 |
| `src/lua/pi-nvim/status.lua`、`src/status.ts`、`src/statusline.tsx` | 当前窗口元数据、模式和响应式状态栏 |
| `src/theme.ts`、`src/lua/pi-nvim/theme.lua` | Pi 明暗同步和 Neovim 原生高亮色板 |
| `src/renderer.ts`、`src/input.ts` | Canvas 增量绘制、键盘、输入法与鼠标 |

协议参考：Neovim `:help ui-linegrid`、`:help api-ui`、`:help rpc`。修改本地来源后，在 Pi 的插件管理中应用更改前先保存编辑器中的文件。
