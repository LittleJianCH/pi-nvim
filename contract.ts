import {
  nul,
  arr,
  editor,
  admin,
  method,
  obj,
  str,
  bool,
} from "@earendil-works/pi-roam/v1";
import { nvim } from "./plugin.ts";
export const messages = nvim.messages({
  en: {
    pinned: "Reconnect to running Neovim",
    follow: "Follow session machine and folder",
    local: "Use this device instead",
    checking: "Checking session machine…",
    failed: "Could not resolve the session machine.",
    config: "Configuration",
    native: "Machine’s own configuration",
    synced: "Synced local configuration (pi-nvim)",
    sync: "Sync configuration",
    preview: "Review configuration files",
    loading: "Scanning local configuration…",
    sending: "Syncing configuration…",
    warning:
      "Check these local files for secrets before sending. Sync replaces the managed pi-nvim configuration, not the machine’s regular Neovim configuration.",
    destination: "Destination",
    confirm: "Confirm sync",
    cancel: "Cancel",
    success: "Configuration synced. Changes apply on the next Neovim start.",
    title: "Neovim",
    agent: "Agent access",
    session: "Session",
    conflict: "Another owner is already sharing this editor.",
    off: "Sharing off",
    read: "Read only",
    navigate: "Read and navigate",
    notice:
      "Session agents can read unnamed buffers and ordinary buffers under the starting folder, including unsaved text, selections, diagnostics and diffs. Navigation also allows opening files. Results may appear in chat. Switching sessions pauses access until you return. Detach to revoke it.",
    outside: "Sharing requires a session-local editor and agent permission.",
    remote: "Use session machine and sync configuration",
    use: "Use local editor",
    owner: "Only a signed-in Pi owner can use Neovim.",
    device: "Local editor · This device",
    cwd: "Working directory",
    binary: "Neovim executable",
    clean: "Start clean (skip init.lua)",
    note: "Reconnect resumes an existing editor. Quit with :qa before changing launch options.",
    open: "Open Neovim",
    settings: "Editor settings",
    nativeBar: "Pi Roam statusline",
    untitled: "Untitled",
    modified: "Unsaved changes",
    readonly: "Read only",
    errors: "Errors",
    warnings: "Warnings",
    adaptive: "Match Pi Roam",
    done: "Done",
    family: "Family",
    size: "Size",
    height: "Line height",
    detach: "Detach",
    detached: "Detached · buffer kept in memory",
    promptSent: "Sent to Pi",
    promptFailed:
      "Could not confirm delivery. Check the session before retrying.",
    promptOutside: "Open Neovim inside a session to send to Pi.",
    promptMismatch:
      "Not sent. Check the :Pi command and selection, then try again.",
    promptBusy: "Still sending the previous message. Try again shortly.",
    connecting: "Connecting…",
    retry: "Reconnecting…",
    denied: "Neovim requires Admin access and a Pi owner sign-in.",
  },
  "zh-Hans": {
    pinned: "重新连接运行中的 Neovim",
    follow: "跟随会话的机器和工作目录",
    local: "改用此设备",
    checking: "正在获取会话机器…",
    failed: "无法获取会话机器。",
    config: "配置",
    native: "目标机器原有配置",
    synced: "从本机同步的配置（pi-nvim）",
    sync: "同步配置",
    preview: "检查待同步的配置文件",
    loading: "正在扫描本机配置…",
    sending: "正在同步配置…",
    warning:
      "发送前请检查以下本机文件是否含有敏感信息。同步将替换受管理的 pi-nvim 配置，不会覆盖目标机器原有的 Neovim 配置。",
    destination: "目标机器",
    confirm: "确认同步",
    cancel: "取消",
    success: "配置已同步，下次启动 Neovim 时生效。",
    title: "Neovim",
    agent: "Agent 访问权限",
    session: "关联会话",
    conflict: "另一位所有者正在共享此编辑器。",
    off: "关闭共享",
    read: "仅读取",
    navigate: "读取与导航",
    notice:
      "可读取未命名及启动目录内的普通缓冲区，包括未保存内容、选区、诊断和差异。允许导航后还能打开目录内的文件。结果可能出现在聊天中。切换会话时暂停共享，返回时恢复。手动断开可撤销。",
    outside: "仅限会话内的 Neovim 条目，且 Agent 需有相应权限。",
    remote: "使用会话机器及同步配置",
    use: "使用本地编辑器",
    owner: "只有已登录的 Pi 所有者才能使用 Neovim。",
    device: "本地编辑器 · 此设备",
    cwd: "工作目录",
    binary: "Neovim 可执行文件",
    clean: "使用干净配置启动（跳过 init.lua）",
    note: "重新连接时会恢复已有的编辑器。要更换启动配置，请先在 Neovim 中执行 :qa。",
    open: "打开 Neovim",
    settings: "编辑器设置",
    nativeBar: "Pi Roam 原生状态栏",
    untitled: "未命名",
    modified: "未保存",
    readonly: "只读",
    errors: "错误",
    warnings: "警告",
    adaptive: "跟随 Pi Roam 主题",
    done: "完成",
    family: "字体名称",
    size: "字号",
    height: "行高",
    detach: "断开",
    detached: "已断开，未保存的内容仍保留在内存中。",
    promptSent: "已发送给 Pi",
    promptFailed: "无法确认是否送达，请先查看会话再重试。",
    promptOutside: "请在会话内创建 Neovim 条目再发送消息。",
    promptMismatch: "未发送，请检查 :Pi 命令和选区后重试。",
    promptBusy: "上一条消息仍在发送，请稍后重试。",
    connecting: "正在连接…",
    retry: "正在重新连接…",
    denied: "需要管理员权限，并以 Pi 所有者身份登录。",
  },
});
export const view = nvim.view("editor");
const EditorV1 = nvim.thing("editor", {
  version: 1,
  make: { atLeast: admin },
  methods: {
    connect: method(
      obj({
        cwd: str({ max: 4096 }),
        binary: str({ max: 4096 }),
        clean: bool(),
        resume: bool(),
      }),
      obj({ url: str() }),
    ),
  },
  ticks: {
    use: { label: messages.message("use"), gives: ["connect"], atLeast: admin },
  },
});

const EditorV2 = EditorV1.evolve(
  (e) =>
    e
      .addMethod(
        "bridge",
        obj({ request: str({ max: 65536 }) }),
        obj({ result: str() }),
      )
      .addTick("agent", {
        label: messages.message("agent"),
        gives: ["bridge"],
      }),
  { atLeast: { agent: editor }, for: { agent: "agents" } },
);

export const Editor = EditorV2.evolve(
  (e) =>
    e
      .addMethod(
        "target",
        obj({}),
        obj({
          machine: str(),
          folder: str(),
          label: str(),
          local: bool(),
          pinned: bool(),
        }),
      )
      .addMethod(
        "preview",
        obj({ machine: str({ max: 200 }) }),
        obj({ files: arr(str()), token: str() }),
      )
      .addMethod(
        "sync",
        obj({ machine: str({ max: 200 }), token: str({ max: 64 }) }),
        nul(),
      )
      .addMethod(
        "connectMachine",
        obj({
          machine: str({ max: 200 }),
          cwd: str({ max: 4096 }),
          binary: str({ max: 4096 }),
          clean: bool(),
          synced: bool(),
          resume: bool(),
        }),
        obj({ url: str() }),
      )
      .addTick("remote", {
        label: messages.message("remote"),
        gives: ["target", "preview", "sync", "connectMachine"],
      }),
  { atLeast: { remote: admin }, for: { remote: "people" } },
);
