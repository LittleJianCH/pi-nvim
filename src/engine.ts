import { realpathSync } from "node:fs";
import { prepareBridge, type BridgeRequest } from "./bridge.ts";
import { bridgeLua } from "./bridge-lua.ts";
import { statusBridge } from "./status-bridge.ts";
import type { EditorStatus } from "./status.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { decodeMultiStream, encode } from "@msgpack/msgpack";
import type { Options, Request } from "./protocol.ts";

type Redraw = (events: unknown[]) => void;
type Pending = {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
};

/** One embedded editor. Only the UI comes and goes with the client. */
export class Engine {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly onExit: (reason: string) => void;
  private redraw?: Redraw;
  private onStatus?: (state: EditorStatus) => void;
  private statusEnabled = false;
  private nextId = 0;
  private started = false;
  private readonly root?: string;
  private readonly pending = new Map<number, Pending>();
  private uiPending = false;
  private stopped?: Error;

  constructor(
    { cwd, binary, clean }: Options,
    onExit: (reason: string) => void,
  ) {
    this.onExit = onExit;
    try {
      this.root = realpathSync.native(cwd);
    } catch {
      // Preserve spawn's asynchronous error handling; fail closed for bridge calls.
    }
    const args = clean ? ["--clean", "-i", "NONE", "--embed"] : ["--embed"];
    const child = spawn(binary, args, { cwd, stdio: "pipe" });
    this.child = child;
    const fail = (error: Error) => this.stop(error.message);
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stderr.on("error", fail);
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      stderr = (stderr + text).slice(-1024);
    });
    child.once("exit", (code, signal) => {
      const detail = code === 0 ? "" : stderr.trim();
      this.stop(
        `Neovim exited (${signal ?? code})${detail ? `: ${detail}` : ""}`,
      );
    });
    void this.read().catch(fail);
  }

  async attach(
    cols: number,
    rows: number,
    redraw: Redraw,
    onStatus?: (state: EditorStatus) => void,
  ): Promise<void> {
    if (this.redraw) throw new Error("Neovim UI already attached");
    // The initial grid and highlights can arrive before the RPC response.
    this.redraw = redraw;
    this.onStatus = onStatus;
    try {
      await this.uiRequest("nvim_ui_attach", [
        cols,
        rows,
        {
          rgb: true,
          ext_linegrid: true,
          ext_hlstate: true,
          ext_cmdline: true,
          ext_popupmenu: true,
        },
      ]);
      this.started = true;
    } catch (error) {
      this.redraw = undefined;
      throw error;
    }
  }

  async detach(): Promise<void> {
    if (!this.redraw) return;
    this.input({ type: "statusline", enabled: false });
    this.onStatus = undefined;
    this.redraw = undefined;
    // Await the response as a barrier before installing a new redraw sink.
    await this.uiRequest("nvim_ui_detach", []);
  }

  input(msg: Request): void {
    if (!this.redraw) return;
    switch (msg.type) {
      case "statusline":
        if (msg.enabled !== this.statusEnabled) {
          this.statusEnabled = msg.enabled;
          this.send([2, "nvim_exec_lua", [statusBridge, [msg.enabled]]]);
        }
        break;
      case "keys":
        this.send([2, "nvim_input", [msg.keys]]);
        break;
      case "paste":
        this.send([2, "nvim_paste", [msg.text, true, -1]]);
        break;
      case "mouse":
        this.send([
          2,
          "nvim_input_mouse",
          [msg.button, msg.action, msg.modifier, 0, msg.row, msg.col],
        ]);
        break;
      case "resize":
        this.send([2, "nvim_ui_try_resize", [msg.cols, msg.rows]]);
        break;
    }
  }

  dispose(): void {
    this.stop("Neovim disposed", false);
  }

  private send(message: unknown[]): void {
    this.child.stdin.write(encode(message));
  }

  // Attach/detach are serialized. Input uses notifications, never a growing
  // table of unresolved requests while the editor is busy.
  private async uiRequest(method: string, args: unknown[]): Promise<void> {
    if (this.uiPending)
      throw new Error("Neovim UI request already in progress");
    this.uiPending = true;
    try {
      await this.request(method, args);
    } finally {
      this.uiPending = false;
    }
  }

  async bridge(
    request: BridgeRequest,
    authorized: () => boolean = () => true,
  ): Promise<unknown> {
    if (this.stopped) throw this.stopped;
    if (!this.started || !this.root) throw new Error("Editor not ready");
    const prepared = await prepareBridge(this.root, request);
    if (!authorized()) throw new Error("Editor access revoked");
    if (this.pending.size >= 32) throw new Error("Editor busy");
    return this.request("nvim_exec_lua", [
      bridgeLua,
      [this.root, prepared, Date.now() + 10000],
    ]);
  }

  private request(method: string, args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.stopped) return reject(this.stopped);
      const id = ++this.nextId;
      // Omitted optional fields must not turn into truthy vim.NIL values.
      const bytes = encode([0, id, method, args], { ignoreUndefined: true });
      // Only a stalled initial launch may kill the process. Retire timed-out
      // bridge IDs independently; a late reply cannot satisfy another call.
      let timer: NodeJS.Timeout | undefined;
      if (!this.started)
        timer = setTimeout(() => this.stop(`${method} timed out`), 15_000);
      else if (method === "nvim_exec_lua")
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error("Editor bridge timed out"));
        }, 10_000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(bytes);
    });
  }

  private async read(): Promise<void> {
    for await (const message of decodeMultiStream(this.child.stdout)) {
      if (this.stopped) return;
      if (!Array.isArray(message)) continue;
      const [type, id, value] = message;
      if (type === 2 && id === "redraw" && Array.isArray(value)) {
        this.redraw?.(value);
      } else if (
        type === 2 &&
        id === "pinvim.editor.status" &&
        this.statusEnabled &&
        Array.isArray(value)
      ) {
        this.onStatus?.(value[0]);
      } else if (type === 1) {
        const pending = this.pending.get(id);
        if (!pending) continue;
        this.pending.delete(id);
        clearTimeout(pending.timer);
        if (value == null) pending.resolve(message[3]);
        else pending.reject(new Error(String(value)));
      } else if (type === 0) {
        // Don't leave a plugin blocked in rpcrequest() on the UI channel.
        this.send([1, id, "Unsupported UI request", null]);
      }
    }
  }

  private stop(reason: string, notify = true): void {
    if (this.stopped) return;
    this.stopped = new Error(reason);
    this.redraw = undefined;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(this.stopped);
    }
    this.pending.clear();
    const child = this.child;
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
      timer.unref();
      child.once("exit", () => clearTimeout(timer));
    }
    if (notify) this.onExit(reason);
  }
}
