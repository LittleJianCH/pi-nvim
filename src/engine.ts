import { statusBridge } from "./status-bridge.ts";
import type { EditorStatus } from "./status.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { decodeMultiStream, encode } from "@msgpack/msgpack";
import type { Options, Request } from "./protocol.ts";

type Redraw = (events: unknown[]) => void;
type Pending = {
  id: number;
  resolve: () => void;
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
  private pending?: Pending;
  private stopped?: Error;

  constructor(
    { cwd, binary, clean }: Options,
    onExit: (reason: string) => void,
  ) {
    this.onExit = onExit;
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
      await this.request("nvim_ui_attach", [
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
    await this.request("nvim_ui_detach", []);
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
  private request(method: string, args: unknown[]): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.stopped) return reject(this.stopped);
      if (this.pending)
        return reject(new Error("Neovim UI request already in progress"));
      const id = ++this.nextId;
      // A busy editor may block RPC (e.g. :! or a long-running plugin).
      // Only bound initial launch; never kill an existing buffer on a slow reconnect.
      const timer = this.started
        ? undefined
        : setTimeout(() => this.stop(`${method} timed out`), 15_000);
      this.pending = { id, resolve, reject, timer };
      this.send([0, id, method, args]);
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
      } else if (type === 1 && this.pending && id === this.pending.id) {
        const pending = this.pending;
        this.pending = undefined;
        clearTimeout(pending.timer);
        if (value == null) pending.resolve();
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
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(this.stopped);
      this.pending = undefined;
    }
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
