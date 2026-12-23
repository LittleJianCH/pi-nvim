import {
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
    use: "Use local editor",
    owner: "Only a signed-in Pi owner can use the local editor.",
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
    connecting: "Connecting…",
    retry: "Reconnecting…",
    denied: "Neovim requires Admin access and a Pi owner sign-in.",
  },
  "zh-Hans": {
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
    use: "使用本地编辑器",
    owner: "只有已登录的 Pi 所有者才能使用本地编辑器。",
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

export const Editor = EditorV1.evolve(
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
