import { promptIntent } from "./prompt.ts";
import {
  PROTOCOL_LIMITS,
  type Frame,
  type OpenFile,
  type Options,
  type PromptResult,
  type Request,
} from "./protocol.ts";
import type { EditorStatus } from "./status.ts";

export interface ClientSocket {
  readonly readyState: number;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  send(data: string): void;
  close(): void;
}

const SOCKET_OPEN = 1;
const MAX_RETRIES = 3;

export interface EditorClientCallbacks {
  connectUrl(
    resume: boolean,
  ): Promise<{ ok: true; url: string } | { ok: false; error: string }>;
  onConnected(): void;
  getCommandLine(): { prefix: string; text: string } | undefined;
  onAttempt(retrying: boolean): void;
  onFileResult?(id: number, ok: boolean): void;
  onReady(options: Options): void;
  onRedraw(events: unknown[]): void;
  onStatusline(value: EditorStatus): void;
  onPromptResult(result: PromptResult): void;
  onEnd(reason: string, cleanExit: boolean, wasReady: boolean): void;
  createSocket?: (url: string) => ClientSocket;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelSchedule?: (id: ReturnType<typeof setTimeout>) => void;
}

type ConnectionState = "connecting" | "ready" | "reconnecting" | "closed";

/**
 * React-free WebSocket lifecycle controller for one Neovim view.
 * Owns connection attempts, exponential reconnect backoff, stale-socket guards,
 * and promptEnter interception.
 */
export class EditorClient {
  private state: ConnectionState = "connecting";
  private socket?: ClientSocket;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private resume: boolean;
  private readonly cb: EditorClientCallbacks;
  private readonly createSocket: (url: string) => ClientSocket;
  private readonly schedule: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly cancelSchedule: (id: ReturnType<typeof setTimeout>) => void;

  constructor(initial: { resume: boolean }, callbacks: EditorClientCallbacks) {
    this.resume = initial.resume;
    this.cb = callbacks;
    this.createSocket =
      callbacks.createSocket ??
      ((url) => new WebSocket(url) as unknown as ClientSocket);
    this.schedule = callbacks.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancelSchedule =
      callbacks.cancelSchedule ?? ((id) => clearTimeout(id));
  }

  get isReady(): boolean {
    return this.state === "ready";
  }

  start(): void {
    if (this.state === "closed") return;
    this.open();
  }

  send(msg: Request | OpenFile): void {
    if (this.state !== "ready" || this.socket?.readyState !== SOCKET_OPEN)
      return;
    if (msg.type === "keys" && msg.keys === "<CR>") {
      const line = this.cb.getCommandLine();
      if (
        line?.prefix === ":" &&
        line.text.length <= PROTOCOL_LIMITS.maxPromptLineChars &&
        promptIntent(line.text)
      ) {
        this.socket.send(
          JSON.stringify({ type: "promptEnter", line: line.text }),
        );
        return;
      }
    }
    this.socket.send(JSON.stringify(msg));
  }

  dispose(): void {
    if (this.state === "closed") return;
    this.state = "closed";
    if (this.retryTimer !== undefined) {
      this.cancelSchedule(this.retryTimer);
      this.retryTimer = undefined;
    }
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
    }
  }

  private finish(reason: string, cleanExit = false): void {
    if (this.state === "closed") return;
    const wasReady = this.state === "ready";
    this.dispose();
    this.cb.onEnd(reason, cleanExit, wasReady);
  }

  private open(): void {
    void this.connect().catch((err) => this.finish(String(err)));
  }

  private isClosed(): boolean {
    return this.state === "closed";
  }

  private async connect(): Promise<void> {
    if (this.isClosed()) return;
    this.state = this.retries > 0 ? "reconnecting" : "connecting";
    this.cb.onAttempt(this.retries > 0);
    const result = await this.cb.connectUrl(this.resume);
    if (this.isClosed()) return;
    if (!result.ok) {
      this.finish(result.error);
      return;
    }
    const socket = this.createSocket(result.url);
    this.socket = socket;
    this.cb.onConnected();
    socket.onmessage = (event) => {
      if (this.state === "closed" || this.socket !== socket) return;
      const msg = JSON.parse(String(event.data)) as Frame;
      this.handleFrame(msg);
    };
    socket.onclose = (event) => {
      if (this.state === "closed" || this.socket !== socket) return;
      this.socket = undefined;
      if (
        (event.code < 4000 || event.code === 4010) &&
        this.retries++ < MAX_RETRIES
      ) {
        this.state = "reconnecting";
        this.cb.onAttempt(true);
        this.retryTimer = this.schedule(
          () => {
            this.retryTimer = undefined;
            this.open();
          },
          500 * 2 ** this.retries,
        );
        return;
      }
      this.finish(event.reason || "Connection closed");
    };
  }

  private handleFrame(msg: Frame): void {
    switch (msg.type) {
      case "fileResult":
        this.cb.onFileResult?.(msg.id, msg.ok);
        return;
      case "promptResult":
        this.cb.onPromptResult(msg.result);
        return;
      case "redraw":
        this.cb.onRedraw(msg.events);
        return;
      case "statusline":
        this.cb.onStatusline(msg.value);
        return;
      case "end":
        this.finish(msg.reason, msg.cleanExit);
        return;
      case "ready": {
        this.state = "ready";
        this.resume = true;
        this.retries = 0;
        this.cb.onReady(msg.options);
        return;
      }
      default: {
        const exhaustive: never = msg;
        throw new Error(`Unexpected frame: ${String(exhaustive)}`);
      }
    }
  }
}
