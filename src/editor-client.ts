import { promptIntent } from "./prompt.ts";
import {
  PROTOCOL_LIMITS,
  type Frame,
  type Options,
  type PromptResult,
  type Request,
  type Sharing,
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
  onReady(options: Options, canShare: boolean): void;
  onRedraw(events: unknown[]): void;
  onStatusline(value: EditorStatus): void;
  onSharing(mode: Sharing, conflict: boolean): void;
  onEligibility(canShare: boolean): void;
  onPromptResult(result: PromptResult): void;
  onEnd(reason: string, cleanExit: boolean, wasReady: boolean): void;
  onDisconnected(): void;
  createSocket?: (url: string) => ClientSocket;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelSchedule?: (id: ReturnType<typeof setTimeout>) => void;
  randomToken?: () => string;
}

type ConnectionState = "connecting" | "ready" | "reconnecting" | "closed";

function defaultToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * React-free WebSocket lifecycle controller for one Neovim view.
 * Owns connection attempts, exponential reconnect backoff, stale-socket guards,
 * promptEnter interception, and one-use park/restore sharing tokens.
 */
export class EditorClient {
  private state: ConnectionState = "connecting";
  private socket?: ClientSocket;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private resume: boolean;
  private restoreToken?: string;
  private confirmedSharing: Sharing = "off";
  private readonly cb: EditorClientCallbacks;
  private readonly createSocket: (url: string) => ClientSocket;
  private readonly schedule: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly cancelSchedule: (id: ReturnType<typeof setTimeout>) => void;
  private readonly randomToken: () => string;

  constructor(
    initial: { resume: boolean; restoreToken?: string },
    callbacks: EditorClientCallbacks,
  ) {
    this.resume = initial.resume;
    this.restoreToken = initial.restoreToken;
    this.cb = callbacks;
    this.createSocket =
      callbacks.createSocket ??
      ((url) => new WebSocket(url) as unknown as ClientSocket);
    this.schedule = callbacks.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancelSchedule =
      callbacks.cancelSchedule ?? ((id) => clearTimeout(id));
    this.randomToken = callbacks.randomToken ?? defaultToken;
  }

  get isReady(): boolean {
    return this.state === "ready";
  }

  start(): void {
    if (this.state === "closed") return;
    this.open();
  }

  send(msg: Request): void {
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

  setSharing(mode: Sharing): void {
    if (this.state !== "ready" || this.socket?.readyState !== SOCKET_OPEN)
      return;
    this.socket.send(JSON.stringify({ type: "sharing", mode }));
  }

  /**
   * Disposes the client idempotently. When `park` is true and sharing was
   * active on a ready socket, sends a one-use park token and returns it.
   */
  dispose(park = false): string | undefined {
    if (this.state === "closed") return undefined;
    const wasReady = this.state === "ready";
    this.state = "closed";
    if (this.retryTimer !== undefined) {
      this.cancelSchedule(this.retryTimer);
      this.retryTimer = undefined;
    }
    let parkedToken: string | undefined;
    if (
      park &&
      wasReady &&
      this.confirmedSharing !== "off" &&
      this.socket?.readyState === SOCKET_OPEN
    ) {
      parkedToken = this.randomToken();
      this.socket.send(JSON.stringify({ type: "park", token: parkedToken }));
    }
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
    }
    return parkedToken;
  }

  private finish(reason: string, cleanExit = false): void {
    if (this.state === "closed") return;
    const wasReady = this.state === "ready";
    this.dispose(false);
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
      this.handleFrame(socket, msg);
    };
    socket.onclose = (event) => {
      if (this.state === "closed" || this.socket !== socket) return;
      this.socket = undefined;
      this.confirmedSharing = "off";
      this.restoreToken = undefined;
      this.cb.onDisconnected();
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

  private handleFrame(socket: ClientSocket, msg: Frame): void {
    switch (msg.type) {
      case "promptResult":
        this.cb.onPromptResult(msg.result);
        return;
      case "eligibility":
        if (!msg.canShare) this.confirmedSharing = "off";
        this.cb.onEligibility(msg.canShare);
        return;
      case "sharing":
        this.confirmedSharing = msg.mode;
        this.cb.onSharing(msg.mode, !!msg.conflict);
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
        const restore = this.restoreToken;
        this.restoreToken = undefined;
        if (restore && msg.canShare && socket.readyState === SOCKET_OPEN) {
          socket.send(JSON.stringify({ type: "restore", token: restore }));
        }
        this.cb.onReady(msg.options, msg.canShare);
        return;
      }
      default: {
        const exhaustive: never = msg;
        throw new Error(`Unexpected frame: ${String(exhaustive)}`);
      }
    }
  }
}
