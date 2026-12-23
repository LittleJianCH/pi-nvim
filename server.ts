import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  callerKeyOf,
  contribute,
  defineFacet,
  forbidden,
  untilAborted,
} from "@earendil-works/pi-roam/v1";
import {
  Http,
  OwnerAccess,
  thingServer,
  type WebSocketHandle,
} from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Editor, messages } from "./contract.ts";
import { nvim } from "./plugin.ts";
import { Engine } from "./src/engine.ts";
import { parse, type Frame, type Options } from "./src/protocol.ts";

const route = nvim.route("attach");
function frame(socket: WebSocketHandle, data: Frame) {
  if (socket.readyState !== socket.OPEN) return;
  if (socket.bufferedAmount > 8 * 1024 * 1024) {
    socket.close(4010, "Slow client; reconnect to refresh");
    return;
  }
  socket.send(JSON.stringify(data));
}
function expand(path: string) {
  return path === "~"
    ? homedir()
    : path.startsWith("~/")
      ? join(homedir(), path.slice(2))
      : path;
}

// One writer per editor. A newer view takes over; old close events cannot detach it.
class Session {
  private engine: Engine;
  private socket?: WebSocketHandle;
  private queue = Promise.resolve();
  private ended = false;
  readonly options: Options;
  private remove: () => void;
  constructor(options: Options, remove: () => void) {
    this.options = options;
    this.remove = remove;
    this.engine = new Engine(options, (reason) => this.end(reason));
  }
  end(reason: string) {
    if (this.ended) return;
    this.ended = true;
    this.remove();
    if (this.socket) {
      frame(this.socket, { type: "end", reason });
      this.socket.close(4000, "Editor stopped");
      this.socket = undefined;
    }
    this.engine.dispose();
  }
  show(socket: WebSocketHandle) {
    this.socket?.close(4001, "Opened in another view");
    this.socket = socket;
    let ready = false;
    const run = (work: () => Promise<void>) => {
      this.queue = this.queue
        .then(work)
        .catch((error) => this.end(String(error)));
    };
    socket.once("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      run(() => this.engine.detach());
    });
    socket.on(
      "message",
      (data: Buffer | ArrayBuffer | Buffer[], binary: boolean) => {
        if (
          !ready ||
          this.socket !== socket ||
          socket.readyState !== socket.OPEN
        )
          return;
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
        this.engine.input(msg);
      },
    );
    run(async () => {
      await this.engine.detach();
      if (this.socket !== socket) return;
      await this.engine.attach(
        90,
        28,
        (events) => {
          if (this.socket === socket) frame(socket, { type: "redraw", events });
        },
        (value) => {
          if (this.socket === socket)
            frame(socket, { type: "statusline", value });
        },
      );
      ready = true;
      frame(socket, { type: "ready", options: this.options });
    });
  }
}

type Ticket = {
  thing: string;
  person: string;
  options: Options;
  resume: boolean;
};
export default defineFacet((host) => {
  const sessions = new Map<string, Session>();
  const tickets = new Map<string, Ticket>();
  const key = ({ thing, person }: Ticket) => `${thing}:${person}`;
  thingServer(host, Editor, {
    implement: ({ thing, caller, self }) => {
      const signIns = self.get(SignIns, {});
      return {
        connect: async (options, ctx) => {
          const who = ctx.principal;
          if (
            caller.kind !== "person" ||
            who?.kind !== "person" ||
            who.person !== caller.person ||
            !who.signIn ||
            !(await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) }))
              .owner.value
          )
            throw forbidden("Local Neovim requires a Pi owner", {
              message: messages.message("owner"),
            });
          const id = randomUUID();
          const answer = await signIns.urlToken(
            { signIn: who.signIn, path: `${route}/${id}` },
            ctx,
          );
          tickets.set(id, {
            thing,
            person: who.person,
            options,
            resume: options.resume,
          });
          setTimeout(() => tickets.delete(id), 30000).unref();
          return answer;
        },
      };
    },
    deleted: async (thing) => {
      for (const [id, t] of tickets) if (t.thing === thing) tickets.delete(id);
      for (const [id, s] of sessions)
        if (id.startsWith(`${thing}:`)) s.end("Editor deleted");
    },
  });
  contribute(host, nvim.id("connections"), (self) => {
    self.onLive(async (ctx) => {
      try {
        await untilAborted(ctx);
      } finally {
        tickets.clear();
        for (const s of sessions.values()) s.end("Plugin unloaded");
      }
    });
    self.contribute(Http, {
      sockets: {
        [`${route}/:ticket`]: async (socket, req, ctx) => {
          const id = req.params.ticket;
          const ticket = tickets.get(id);
          const who = ctx.principal as
            import("@earendil-works/pi-roam/v1").PiRoamPrincipal | undefined;
          if (
            !ticket ||
            who?.kind !== "person" ||
            who.person !== ticket.person
          ) {
            socket.close(4003, "Access denied");
            return;
          }
          tickets.delete(id);
          const access = await ctx.get(OwnerAccess, {
            callerKey: callerKeyOf({ kind: "person", person: who.person }),
          });
          const watch = await access.owner
            .watch(ctx)
            .catch((error: unknown) => {
              access.release();
              throw error;
            });
          const stop = () => {
            void watch.stop();
            access.release();
          };
          if (!watch.value || socket.readyState !== socket.OPEN) {
            stop();
            socket.close(4003, "Access denied");
            return;
          }
          socket.once("close", stop);
          watch.start(async (call) => {
            if (call.kind !== "value" || !call.value)
              socket.close(4003, "Owner access lost");
          });
          void watch.closed.then(() => socket.close(4003, "Access ended"));
          const sessionId = key(ticket);
          let session = sessions.get(sessionId);
          if (!session) {
            // Reopening a tab should never silently launch a fresh process.
            if (ticket.resume) {
              socket.close(4005, "Editor no longer running");
              return;
            }
            const cwd = expand(ticket.options.cwd || "~");
            const binary = expand(ticket.options.binary || "nvim");
            if (
              !isAbsolute(cwd) ||
              (binary !== "nvim" && !isAbsolute(binary)) ||
              cwd.includes("\0") ||
              binary.includes("\0")
            ) {
              socket.close(4004, "Use absolute paths or ~/");
              return;
            }
            session = new Session(
              { cwd, binary, clean: ticket.options.clean },
              () => sessions.delete(sessionId),
            );
            sessions.set(sessionId, session);
          }
          session.show(socket);
        },
      },
    });
  });
});
