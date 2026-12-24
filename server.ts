import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  callerKeyOf,
  type Ctx,
  type PiRoamPrincipal,
  until,
  sessionOf,
  type WorkspaceId,
  contribute,
  defineFacet,
  forbidden,
  untilAborted,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
  Http,
  ServerRuntime,
  SessionAccess,
  Gives,
  WorkspaceKindOf,
  OwnerAccess,
  thingServer,
  type WebSocketHandle,
} from "@earendil-works/pi-roam/v1/server";
import {
  AgentKind,
  SessionControl,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { serveMachines } from "./src/machine-server.ts";
import { snapshot, install } from "./src/config-sync.ts";
import type { MachineStarter } from "./src/transport.ts";
import { invokeShared, type Grant } from "./src/access.ts";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Editor, messages } from "./contract.ts";
import { nvim } from "./plugin.ts";
import { Engine } from "./src/engine.ts";
import { promptText } from "./src/prompt.ts";
import {
  parse,
  type PromptResult,
  type Frame,
  type Options,
} from "./src/protocol.ts";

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

// Session send permission is independent of editor sharing. Keep watching it
// until the worker accepts the message, including while it starts up.
async function sendPrompt(
  root: Ctx<PiRoamPrincipal>,
  session: ReturnType<typeof sessionOf>,
  callerKey: ReturnType<typeof callerKeyOf>,
  text: string,
  signal: AbortSignal,
) {
  const access = await root.get(SessionAccess, {
    session,
    callerKey,
  });
  const lost = new AbortController();
  const guarded = withAbortSignal(AbortSignal.any([signal, lost.signal]), root);
  try {
    const rights = await until(access.answer, (v) => v !== undefined, guarded);
    if (!rights?.ticks.includes("send"))
      throw forbidden("Session send permission required");
    const revoke = () => lost.abort();
    void until(access.answer, (v) => !v?.ticks.includes("send"), guarded).then(
      revoke,
      revoke,
    );
    const control = await root.get(SessionControl, { session });
    await control.send(
      {
        text,
        author: {
          kind: "plugin",
          plugin: nvim.name,
          name: "Neovim",
        },
        requestId: randomUUID(),
        whenBusy: "followUp",
      },
      guarded,
    );
  } finally {
    lost.abort();
    access.release();
  }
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
  constructor(options: Options, remove: () => void, start?: MachineStarter) {
    this.options = options;
    this.remove = remove;
    this.engine = new Engine(
      options,
      (reason, cleanExit) => this.end(reason, cleanExit),
      start,
    );
  }
  end(reason: string, cleanExit = false) {
    if (this.ended) return;
    this.ended = true;
    this.remove();
    if (this.socket) {
      frame(this.socket, { type: "end", reason, cleanExit });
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
    deliver: (text: string, signal: AbortSignal) => Promise<void>,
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
    let intent: { line: string; expires: number } | undefined;
    let sending: AbortController | undefined;
    const active = () =>
      ready && this.socket === socket && socket.readyState === socket.OPEN;
    const report = (result: PromptResult) => {
      if (active()) frame(socket, { type: "promptResult", result });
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
        AbortSignal.any([sending.signal, AbortSignal.timeout(30000)]),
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
        if (msg.type === "promptEnter") {
          intent = { line: msg.line, expires: Date.now() + 5000 };
          this.engine.input({ type: "keys", keys: "<CR>" });
          return;
        }
        if (msg.type === "park") {
          sending?.abort();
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
              machine: this.options.machine,
              machineName: this.options.label,
              mode,
              revoke,
              active: () =>
                canShare() &&
                this.socket === socket &&
                socket.readyState === socket.OPEN,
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
        prompt,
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
  pinned?: Session;
};
export default defineFacet((host) => {
  const channel = serveMachines(host);
  const grants = new Map<string, Grant>();
  const sessions = new Map<string, Session>();
  const tickets = new Map<string, Ticket>();
  const key = ({ thing, person }: Ticket) => `${thing}:${person}`;
  thingServer(host, Editor, {
    accepts: { 1: {}, 2: {} },
    implement: ({ thing, caller, self, workspace }) => {
      const given = self.get(Gives, {
        workspace,
        callerKey: callerKeyOf(caller),
      }).answers;
      const place = self.get(WorkspaceKindOf, { workspace }).kind;
      const signIns = self.get(SignIns, {});
      type Call = Ctx<PiRoamPrincipal>;
      async function owner(ctx: Call) {
        const who = ctx.principal;
        if (
          caller.kind !== "person" ||
          who?.kind !== "person" ||
          who.person !== caller.person ||
          !who.signIn ||
          !(await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) }))
            .owner.value
        )
          throw forbidden("Neovim requires a Pi owner", {
            message: messages.message("owner"),
          });
        return { person: who.person, signIn: who.signIn };
      }
      const target = async (_: unknown, ctx: Call) => {
        const who = await owner(ctx);
        const empty = {
          machine: "",
          label: "",
          folder: "",
          local: false,
          pinned: false,
        };
        const answers = await until(given, () => true, ctx);
        if (
          !answers[thing]?.ticks.includes("use") ||
          answers[thing]?.depth !== 0 ||
          (await until(place, () => true, ctx)) !== SessionWorkspace.name
        )
          return empty;
        const pinned = sessions.get(`${thing}:${who.person}`)?.options;
        if (pinned?.machine) {
          const row = answers[pinned.machine];
          if (!row?.ticks.includes("use"))
            throw forbidden("Machine Use permission required");
          return {
            pinned: true,
            machine: pinned.machine,
            folder: pinned.cwd,
            label: row.name,
            local: row.kind === ThisDevice.name,
          };
        }
        const access = await ctx.get(SessionAccess, {
          session: sessionOf(workspace),
          callerKey: callerKeyOf(caller),
        });
        const answer = await until(access.answer, (v) => v !== undefined, ctx);
        if (!answer) return empty;
        const agent = await ctx.get(AgentKind.contract, {
          workspace,
          thing: answer.agentThing,
        });
        const location = await until(
          agent.location,
          (v) => v !== undefined,
          ctx,
        );
        if (!location) return empty;
        const { machine, folder } = location;
        const row = answers[machine];
        if (!row?.ticks.includes("use"))
          throw forbidden("Machine Use permission required");
        return {
          pinned: false,
          machine,
          folder,
          label: row.name,
          local: row.kind === ThisDevice.name,
        };
      };
      async function resolve(machine: string, ctx: Call) {
        const current = await target({}, ctx);
        if (!machine || machine !== current.machine)
          throw forbidden("Session machine changed");
        const link = channel(workspace, machine, current.folder);
        if (!link)
          throw forbidden(
            "Session worker not connected. Start the session and retry.",
          );
        return { ...current, start: link.start };
      }
      const connect = async (
        options: Options & { resume: boolean },
        ctx: Call,
      ) => {
        const who = await owner(ctx);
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
          pinned: sessions.get(`${thing}:${who.person}`),
        });
        setTimeout(() => tickets.delete(id), 30000).unref();
        return answer;
      };
      let preview:
        | {
            machine: string;
            token: string;
            payload: Uint8Array;
            expires: number;
            signIn: string;
          }
        | undefined;
      return {
        connect,
        target,
        connectMachine: async (options, ctx) => {
          const { folder, label } = await resolve(options.machine, ctx);
          if (options.cwd !== folder || (options.clean && options.synced))
            throw forbidden("Check session directory and configuration");
          return connect({ ...options, label }, ctx);
        },
        preview: async ({ machine }, ctx) => {
          const { signIn } = await owner(ctx);
          await resolve(machine, ctx);
          const { files, payload } = await snapshot().catch((e) => {
            throw forbidden(String(e));
          });
          const token = randomUUID();
          preview = {
            machine,
            token,
            payload,
            expires: Date.now() + 120000,
            signIn,
          };
          setTimeout(() => {
            if (preview?.token === token) preview = undefined;
          }, 120000).unref();
          return { files, token };
        },
        sync: async ({ machine, token }, ctx) => {
          const { signIn } = await owner(ctx);
          const { start } = await resolve(machine, ctx);
          if (
            !preview ||
            preview.machine !== machine ||
            preview.signIn !== signIn ||
            preview.token !== token ||
            preview.expires < Date.now()
          )
            throw forbidden("Preview expired");
          const { payload } = preview;
          preview = undefined;
          await install(start, payload).catch((e) => {
            throw forbidden(String(e));
          });
          return null;
        },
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
    const runtime = self.registry(ServerRuntime);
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
          const sessionId = key(ticket);
          const machine = ticket.options.machine;
          const ownerRights = await ctx.get(Gives, {
            workspace,
            callerKey: callerKeyOf({ kind: "person", person: who.person }),
          });
          const rights = await ownerRights.answers.watch(ctx);
          const usable = (row: (typeof rights.value)[string] | undefined) =>
            row?.ticks.includes("use") && (!direct || row.depth === 0);
          const permitted = (rows: typeof rights.value) =>
            usable(rows[thing]) &&
            (!machine ||
              (direct &&
                rows[thing]?.ticks.includes("remote") &&
                rows[machine]?.ticks.includes("use")));
          if (socket.readyState !== socket.OPEN || !permitted(rights.value)) {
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
            if (event.kind !== "value" || !permitted(event.value))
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

          let session = sessions.get(sessionId);
          if (
            (ticket.pinned && session !== ticket.pinned) ||
            (session && session.options.machine !== machine)
          ) {
            socket.close(4004, "Editor machine changed");
            return;
          }
          if (!session) {
            // Reopening a tab should never silently launch a fresh process.
            if (ticket.resume || ticket.pinned) {
              socket.close(4005, "Editor no longer running");
              return;
            }
            const cwd = machine
              ? ticket.options.cwd
              : expand(ticket.options.cwd || "~");
            const binary = machine
              ? ticket.options.binary || "nvim"
              : expand(ticket.options.binary || "nvim");
            if (
              !isAbsolute(cwd) ||
              (binary !== "nvim" && !isAbsolute(binary)) ||
              cwd.includes("\0") ||
              binary.includes("\0")
            ) {
              socket.close(4004, "Use absolute paths or ~/");
              return;
            }
            const link = machine ? channel(workspace, machine, cwd) : undefined;
            if (machine && !link) {
              socket.close(4004, "Session worker disconnected");
              return;
            }
            session = new Session(
              {
                cwd,
                binary,
                clean: ticket.options.clean,
                ...(machine
                  ? {
                      machine,
                      label: ticket.options.label,
                      synced: ticket.options.synced,
                    }
                  : {}),
              },
              () => sessions.delete(sessionId),
              link?.start,
            );
            sessions.set(sessionId, session);
          }
          session.show(
            socket,
            ticket,
            grants,
            () => eligible,
            async (text, signal) => {
              const session = sessionOf(workspace);
              const callerKey = callerKeyOf({
                kind: "person",
                person: who.person,
              });
              await runtime.value.host.root(
                (root) => sendPrompt(root, session, callerKey, text, signal),
                withAbortSignal(signal, ctx),
              );
            },
          );
        },
      },
    });
  });
});
