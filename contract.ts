import { admin, method, obj, str, bool } from "@earendil-works/pi-roam/v1";
import { nvim } from "./plugin.ts";
export const messages = nvim.messages({
  en: {
    title: "Neovim",
    use: "Use local editor",
    owner: "Only a signed-in Pi owner can use the local editor.",
    device: "Local editor · This device",
    cwd: "Working directory",
    binary: "Neovim executable",
    clean: "Start clean (skip init.lua)",
    note: "Reconnect resumes an existing editor. Quit with :qa before changing launch options.",
    open: "Open Neovim",
    settings: "Editor settings",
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
    use: "使用本地编辑器",
    owner: "只有已登录的 Pi 所有者才能使用本地编辑器。",
    device: "本地编辑器 · 此设备",
    cwd: "工作目录",
    binary: "Neovim 可执行文件",
    clean: "使用干净配置启动（跳过 init.lua）",
    note: "重新连接时会恢复已有的编辑器。要更换启动配置，请先在 Neovim 中执行 :qa。",
    open: "打开 Neovim",
    settings: "编辑器设置",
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
export const Editor = nvim.thing("editor", {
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
