import { realpathSync } from "node:fs";
import { prepareBridge, type BridgeRequest } from "./bridge.ts";
import type { Lua } from "./lua.ts";
import type { EditorStatus } from "./status.ts";
import { launch, type MachineStarter, type Transport } from "./transport.ts";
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
  private readonly lua: Lua;
  private readonly transport: Transport;
  private readonly remote: boolean;
  private clockOffset = 0;
  private readonly onExit: (reason: string, cleanExit: boolean) => void;
  private redraw?: Redraw;
  private onStatus?: (state: EditorStatus) => void;
  private onPrompt?: (args: unknown[]) => void;
  private statusEnabled = false;
  private nextId = 0;
  private started = false;
  private root?: string;
  private readonly pending = new Map<number, Pending>();
  private uiPending = false;
  private stopped?: Error;

  constructor(
    lua: Lua,
    options: Options,
    onExit: (reason: string, cleanExit: boolean) => void,
    start?: MachineStarter,
  ) {
    this.lua = lua;
    this.onExit = onExit;
    this.remote = !!start;
    this.transport = launch(
      options,
      (reason, cleanExit) => this.stop(reason, true, cleanExit),
      start,
    );
    if (!start) {
      try {
        this.root = realpathSync.native(options.cwd);
      } catch {
        // Preserve spawn's asynchronous error handling; fail closed for bridge calls.
      }
    }
    void this.read().catch((error: Error) => this.stop(error.message));
  }

  async attach(
    cols: number,
    rows: number,
    redraw: Redraw,
    onStatus?: (state: EditorStatus) => void,
    onPrompt?: (args: unknown[]) => void,
  ): Promise<void> {
    if (this.redraw) throw new Error("Neovim UI already attached");
    // The initial grid and highlights can arrive before the RPC response.
    this.redraw = redraw;
    this.onStatus = onStatus;
    this.onPrompt = onPrompt;
    try {
      // --embed waits for UI attach before running init.lua. Capture the
      // machine's actual launch folder before any user configuration can :cd.
      if (!this.started) {
        const result = await this.request(
          "nvim_exec_lua",
          this.lua.install(this.remote),
        );
        if (this.remote) {
          if (
            !Array.isArray(result) ||
            typeof result[0] !== "string" ||
            !result[0].startsWith("/") ||
            !Number.isFinite(result[1])
          )
            throw new Error("Invalid machine root");
          this.root = result[0];
          this.clockOffset = result[1] - Date.now();
        }
      }
      await this.uiRequest("nvim_ui_attach", [
        cols,
        rows,
        {
          rgb: true,
          ext_linegrid: true,
          ext_cmdline: true,
          ext_popupmenu: true,
        },
      ]);
      this.started = true;
    } catch (error) {
      this.redraw = undefined;
      this.onStatus = undefined;
      this.onPrompt = undefined;
      throw error;
    }
  }

  async detach(): Promise<void> {
    if (!this.redraw) return;
    this.input({ type: "statusline", enabled: false });
    this.onStatus = undefined;
    this.onPrompt = undefined;
    this.redraw = undefined;
    // Await the response as a barrier before installing a new redraw sink.
    await this.uiRequest("nvim_ui_detach", []);
  }

  input(msg: Request): void {
    if (!this.redraw) return;
    switch (msg.type) {
      case "focus":
        // Let Neovim apply its autoread policy, never discard unsaved changes.
        this.send([
          2,
          "nvim_exec_lua",
          [
            "if vim.fn.mode() == 'n' and not vim.bo.modified and vim.bo.buftype == '' then vim.cmd('checktime %') end",
            [],
          ],
        ]);
        break;
      case "theme":
        this.send([2, "nvim_exec_lua", this.lua.call("theme", msg.mode)]);
        break;
      case "statusline":
        if (msg.enabled !== this.statusEnabled) {
          this.statusEnabled = msg.enabled;
          this.send([2, "nvim_exec_lua", this.lua.call("status", msg.enabled)]);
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
      default: {
        const exhaustive: never = msg;
        throw new Error(`Unexpected input: ${String(exhaustive)}`);
      }
    }
  }

  dispose(): void {
    this.stop("Neovim disposed", false);
  }

  private send(message: unknown[]): void {
    this.transport.write(encode(message));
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
    origin: "agent" | "file-pane" = "agent",
  ): Promise<unknown> {
    if (this.stopped) throw this.stopped;
    if (!this.started || !this.root) throw new Error("Editor not ready");
    const prepared = await prepareBridge(this.root, request, this.remote);
    if (!authorized()) throw new Error("Editor access revoked");
    if (this.pending.size >= 32) throw new Error("Editor busy");
    const result = await this.request(
      "nvim_exec_lua",
      this.lua.call(
        "agent",
        prepared,
        Date.now() + this.clockOffset + 10000,
        this.remote,
        origin === "file-pane",
      ),
    );
    if (request.tool !== "lua") return result;
    return JSON.parse((result as { json: string }).json);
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
        timer = setTimeout(
          () => this.stop(`${method} timed out`),
          this.remote && !this.root ? 45_000 : 15_000,
        );
      else if (method === "nvim_exec_lua")
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error("Editor bridge timed out"));
        }, 10_000);
      this.pending.set(id, { resolve, reject, timer });
      this.transport.write(bytes);
    });
  }

  private async read(): Promise<void> {
    for await (const message of decodeMultiStream(this.transport.stdout)) {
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
      } else if (
        type === 2 &&
        id === "pinvim.editor.prompt" &&
        Array.isArray(value)
      ) {
        this.onPrompt?.(value);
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

  private stop(reason: string, notify = true, cleanExit = false): void {
    if (this.stopped) return;
    this.stopped = new Error(reason);
    this.redraw = undefined;
    this.onStatus = undefined;
    this.onPrompt = undefined;
    this.statusEnabled = false;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(this.stopped);
    }
    this.pending.clear();
    this.transport.close();
    if (notify) this.onExit(reason, cleanExit);
  }
}
