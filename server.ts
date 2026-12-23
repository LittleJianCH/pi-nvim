import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  callerKeyOf,
  until,
  sessionOf,
  type WorkspaceId,
  contribute,
  defineFacet,
  forbidden,
  untilAborted,
} from "@earendil-works/pi-roam/v1";
import {
  Http,
  Gives,
  WorkspaceKindOf,
  OwnerAccess,
  thingServer,
  type WebSocketHandle,
} from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { invokeShared, type Grant } from "./src/access.ts";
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
  // Only the next attachment to this process may present a one-use page token.
  // Parking revokes the live grant; this record cannot serve agent requests.
  private parked?: {
    token: string;
    workspace: WorkspaceId;
    signIn: string;
    mode: Grant["mode"];
  };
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
  show(
    socket: WebSocketHandle,
    ticket: Ticket,
    grants: Map<string, Grant>,
    canShare: () => boolean,
  ) {
    const { thing, workspace } = ticket;
    let previous =
      ticket.resume &&
      canShare() &&
      this.parked?.workspace === workspace &&
      this.parked.signIn === ticket.signIn
        ? this.parked
        : undefined;
    this.parked = undefined;
    let own: Grant | undefined;
    function revoke() {
      if (own && grants.get(thing) === own) grants.delete(thing);
      own = undefined;
    }
    this.socket?.close(4001, "Opened in another view");
    this.socket = socket;
    let ready = false;
    const run = (work: () => Promise<void>) => {
      this.queue = this.queue
        .then(work)
        .catch((error) => this.end(String(error)));
    };
    socket.once("close", () => {
      revoke();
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
        if (msg.type === "park") {
          if (own?.active())
            this.parked = {
              token: msg.token,
              mode: own.mode,
              workspace,
              signIn: ticket.signIn,
            };
          revoke();
          ready = false;
          return;
        }
        if (msg.type === "sharing" || msg.type === "restore") {
          const mode =
            msg.type === "sharing"
              ? msg.mode
              : previous?.token === msg.token
                ? previous.mode
                : "off";
          previous = undefined;
          revoke();
          if (mode !== "off" && canShare()) {
            const other = grants.get(thing);
            if (other?.active()) {
              frame(socket, { type: "sharing", mode: "off", conflict: true });
              return;
            }
            own = {
              workspace,
              mode,
              revoke,
              active: () =>
                canShare() &&
                this.socket === socket &&
                socket.readyState === socket.OPEN,
              invoke: (request, authorized) =>
                this.engine.bridge(request, authorized),
            };
            grants.set(thing, own);
          }
          frame(socket, { type: "sharing", mode: own?.mode ?? "off" });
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
      frame(socket, {
        type: "ready",
        options: this.options,
        canShare: canShare(),
      });
    });
  }
}

type Ticket = {
  signIn: string;
  workspace: WorkspaceId;
  direct: boolean;
  thing: string;
  person: string;
  options: Options;
  resume: boolean;
};
export default defineFacet((host) => {
  const grants = new Map<string, Grant>();
  const sessions = new Map<string, Session>();
  const tickets = new Map<string, Ticket>();
  const key = ({ thing, person }: Ticket) => `${thing}:${person}`;
  thingServer(host, Editor, {
    accepts: { 1: {} },
    implement: ({ thing, caller, self, workspace }) => {
      const given = self.get(Gives, {
        workspace,
        callerKey: callerKeyOf(caller),
      }).answers;
      const place = self.get(WorkspaceKindOf, { workspace }).kind;
      const signIns = self.get(SignIns, {});
      return {
        bridge: async ({ request }, ctx) => {
          const who = ctx.principal;
          if (
            caller.kind !== "agent" ||
            who?.kind !== "worker" ||
            who.session !== caller.session ||
            workspace !== caller.session
          )
            throw forbidden(
              "Only agents of the containing session may use this editor",
            );
          await until(given, () => true, ctx);
          await until(place, () => true, ctx);
          const allowed = () =>
            !ctx.abortSignal?.aborted &&
            place.value === SessionWorkspace.name &&
            given.value[thing]?.depth === 0 &&
            given.value[thing]?.ticks.includes("agent") === true;
          try {
            const data = await invokeShared(
              grants,
              thing,
              workspace,
              request,
              allowed,
            );
            return { result: JSON.stringify(data) };
          } catch (error) {
            throw forbidden(
              error instanceof Error
                ? error.message.split("\n")[0]!.slice(0, 512)
                : "Editor request failed",
            );
          }
        },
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
          const direct =
            (await until(given, () => true, ctx))[thing]?.depth === 0 &&
            (await until(place, () => true, ctx)) === SessionWorkspace.name;
          const id = randomUUID();
          const answer = await signIns.urlToken(
            { signIn: who.signIn, path: `${route}/${id}` },
            ctx,
          );
          tickets.set(id, {
            signIn: who.signIn,
            workspace,
            direct,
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
      grants.delete(thing);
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
        grants.clear();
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
          // A signed URL outlives its connect call. Track the owner's use tick
          // on the socket itself; a session editor must also stay local.
          const { workspace, thing, direct } = ticket;
          const ownerRights = await ctx.get(Gives, {
            workspace,
            callerKey: callerKeyOf({ kind: "person", person: who.person }),
          });
          const rights = await ownerRights.answers.watch(ctx);
          const usable = (row: (typeof rights.value)[string] | undefined) =>
            row?.ticks.includes("use") && (!direct || row.depth === 0);
          if (
            socket.readyState !== socket.OPEN ||
            !usable(rights.value[thing])
          ) {
            await rights.stop();
            ownerRights.release();
            socket.close(4003, "Editor access denied");
            return;
          }
          socket.once("close", () => {
            void rights.stop();
            ownerRights.release();
          });
          rights.start(async (event) => {
            if (event.kind !== "value" || !usable(event.value[thing]))
              socket.close(4003, "Editor access lost");
          });
          void rights.closed.then(() =>
            socket.close(4003, "Editor access ended"),
          );
          let eligible = false;
          if (direct) {
            const agentRights = await ctx.get(Gives, {
              workspace,
              callerKey: callerKeyOf({
                kind: "agent",
                session: sessionOf(workspace),
              }),
            });
            const access = await agentRights.answers.watch(ctx);
            if (socket.readyState !== socket.OPEN) {
              await access.stop();
              agentRights.release();
              return;
            }
            socket.once("close", () => {
              void access.stop();
              agentRights.release();
            });
            const update = (row?: (typeof access.value)[string]) => {
              const next = row?.depth === 0 && row.ticks.includes("agent");
              if (eligible === next) return;
              eligible = next;
              if (!eligible && grants.get(thing)?.workspace === workspace)
                grants.get(thing)?.revoke?.();
              frame(socket, { type: "eligibility", canShare: eligible });
            };
            update(access.value[thing]);
            access.start(async (event) =>
              update(event.kind === "value" ? event.value[thing] : undefined),
            );
            void access.closed.then(() => {
              if (socket.readyState === socket.OPEN) update();
            });
          }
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
          session.show(socket, ticket, grants, () => eligible);
        },
      },
    });
  });
});
