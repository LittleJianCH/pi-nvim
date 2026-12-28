import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import type { Grant } from "./access.ts";
import { Engine } from "./engine.ts";
import { promptText } from "./prompt.ts";
import {
  parse,
  type Frame,
  type Options,
  type PromptResult,
} from "./protocol.ts";
import type { MachineStarter } from "./transport.ts";

export type SessionEngine = Pick<
  Engine,
  "attach" | "detach" | "input" | "bridge" | "dispose"
>;

export type Ticket = {
  signIn: string;
  workspace: WorkspaceId;
  direct: boolean;
  thing: string;
  person: string;
  options: Options;
  resume: boolean;
  pinned?: EditorSession;
};

const MAX_SOCKET_BUFFER = 8 * 1024 * 1024;
const PROMPT_INTENT_TTL_MS = 5000;
const PROMPT_SEND_TIMEOUT_MS = 30000;

export function sendFrame(socket: WebSocketHandle, data: Frame): void {
  if (socket.readyState !== socket.OPEN) return;
  if (socket.bufferedAmount > MAX_SOCKET_BUFFER) {
    socket.close(4010, "Slow client; reconnect to refresh");
    return;
  }
  socket.send(JSON.stringify(data));
}

// One writer per editor. A newer view takes over; old close events cannot detach it.
export class EditorSession {
  private readonly engine: SessionEngine;
  private socket?: WebSocketHandle;
  private queue = Promise.resolve();
  private ended = false;
  readonly options: Options;
  private readonly remove: () => void;

  constructor(
    options: Options,
    remove: () => void,
    start?: MachineStarter,
    createEngine: (
      options: Options,
      onExit: (reason: string, cleanExit: boolean) => void,
      start?: MachineStarter,
    ) => SessionEngine = (opts, onExit, starter) =>
      new Engine(opts, onExit, starter),
  ) {
    this.options = options;
    this.remove = remove;
    this.engine = createEngine(
      options,
      (reason, cleanExit) => this.end(reason, cleanExit),
      start,
    );
  }

  end(reason: string, cleanExit = false): void {
    if (this.ended) return;
    this.ended = true;
    this.remove();
    if (this.socket) {
      sendFrame(this.socket, { type: "end", reason, cleanExit });
      this.socket.close(4000, "Editor stopped");
      this.socket = undefined;
    }
    this.engine.dispose();
  }

  show(
    socket: WebSocketHandle,
    ticket: Ticket,
    grants: Map<string, Grant>,
    deliver: (text: string, signal: AbortSignal) => Promise<void>,
  ): void {
    const { thing, workspace } = ticket;
    let own: Grant | undefined;
    this.socket?.close(4001, "Opened in another view");
    this.socket = socket;
    let ready = false;
    let latestFile = 0;
    let intent: { line: string; expires: number } | undefined;
    let sending: AbortController | undefined;
    const active = () =>
      ready && this.socket === socket && socket.readyState === socket.OPEN;
    const report = (result: PromptResult) => {
      if (active()) sendFrame(socket, { type: "promptResult", result });
    };
    const prompt = (args: unknown[]) => {
      if (!active()) return;
      const current = intent;
      intent = undefined;
      const text =
        current &&
        Date.now() < current.expires &&
        promptText(current.line, args);
      if (!text) return report("promptMismatch");
      if (!ticket.direct) return report("promptOutside");
      if (sending) return report("promptBusy");
      sending = new AbortController();
      void deliver(
        text,
        AbortSignal.any([
          sending.signal,
          AbortSignal.timeout(PROMPT_SEND_TIMEOUT_MS),
        ]),
      )
        .then(
          () => report("promptSent"),
          () => report("promptFailed"),
        )
        .finally(() => {
          sending = undefined;
        });
    };
    const run = (work: () => Promise<void>) => {
      this.queue = this.queue
        .then(work)
        .catch((error) => this.end(String(error)));
    };
    socket.once("close", () => {
      sending?.abort();
      if (own && grants.get(thing) === own) grants.delete(thing);
      if (this.socket !== socket) return;
      this.socket = undefined;
      run(() => this.engine.detach());
    });
    socket.on(
      "message",
      (data: Buffer | ArrayBuffer | Buffer[], binary: boolean) => {
        if (!active()) return;
        const msg = binary
          ? null
          : parse(
              Buffer.from(
                Array.isArray(data)
                  ? Buffer.concat(data)
                  : new Uint8Array(data),
              ).toString(),
            );
        if (!msg) {
          socket.close(4002, "Invalid or oversized input");
          return;
        }
        switch (msg.type) {
          case "openFile": {
            const reply = (ok: boolean) => {
              if (active())
                sendFrame(socket, { type: "fileResult", id: msg.id, ok });
            };
            if (!ticket.direct || msg.machine !== this.options.machine)
              return reply(false);
            latestFile = msg.id;
            void this.engine
              .bridge(
                {
                  tool: "open",
                  path: msg.path,
                  ...(msg.line !== undefined && { line: msg.line }),
                },
                () => active() && latestFile === msg.id,
                "file-pane",
              )
              .then(
                () => reply(true),
                () => reply(false),
              );
            return;
          }
          case "promptEnter":
            intent = {
              line: msg.line,
              expires: Date.now() + PROMPT_INTENT_TTL_MS,
            };
            this.engine.input({ type: "keys", keys: "<CR>" });
            return;
          default:
            this.engine.input(msg);
        }
      },
    );
    run(async () => {
      await this.engine.detach();
      if (this.socket !== socket || this.ended) return;
      await this.engine.attach(
        90,
        28,
        (events) => {
          if (this.socket === socket)
            sendFrame(socket, { type: "redraw", events });
        },
        (value) => {
          if (this.socket === socket)
            sendFrame(socket, { type: "statusline", value });
        },
        prompt,
      );
      if (this.socket !== socket || this.ended) return;
      ready = true;
      // Agent permissions are checked by the server on every bridge request.
      if (ticket.direct && active()) {
        own = {
          workspace,
          machine: this.options.machine,
          machineName: this.options.label,
          active,
          invoke: (request, authorized) =>
            this.engine.bridge(request, authorized).then((result) =>
              this.options.machine && result && typeof result === "object"
                ? {
                    ...result,
                    machine: this.options.machine,
                    machineName: this.options.label,
                  }
                : result,
            ),
        };
        grants.set(thing, own);
      }
      sendFrame(socket, {
        type: "ready",
        options: this.options,
      });
    });
  }
}
