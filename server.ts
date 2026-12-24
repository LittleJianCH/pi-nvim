import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  callerKeyOf,
  type Ctx,
  type PiRoamPrincipal,
  until,
  sessionOf,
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
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Editor, messages } from "./contract.ts";
import { nvim } from "./plugin.ts";
import { invokeShared, type Grant } from "./src/access.ts";
import { install, snapshot } from "./src/config-sync.ts";
import { serveMachines } from "./src/machine-server.ts";
import type { Options } from "./src/protocol.ts";
import { EditorSession, sendFrame, type Ticket } from "./src/session.ts";

const route = nvim.route("attach");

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

interface Watchable<T, C> {
  watch(ctx: C): Promise<{
    value: T;
    start(
      cb: (
        event: { kind: "value"; value: T } | { kind: string },
      ) => Promise<void>,
    ): void;
    stop(): Promise<unknown>;
    closed: Promise<unknown>;
  }>;
}

// Keep a reactive Pi Roam watch bound to one WebSocket's lifetime, releasing
// the underlying resource even if watch() rejects or the socket closes early.
async function watchWhileOpen<T, C, R extends { release(): void }>(
  socket: WebSocketHandle,
  ctx: C,
  resource: R,
  source: Watchable<T, C>,
  handlers: {
    check?: (value: T) => boolean;
    denyReason?: string;
    onValue?: (value: T | undefined) => void;
    onClosed: () => void;
  },
): Promise<boolean> {
  const watch = await source.watch(ctx).catch((error: unknown) => {
    resource.release();
    throw error;
  });
  const stop = () => {
    void watch.stop();
    resource.release();
  };
  if (
    socket.readyState !== socket.OPEN ||
    (handlers.check && !handlers.check(watch.value))
  ) {
    stop();
    if (handlers.denyReason) socket.close(4003, handlers.denyReason);
    return false;
  }
  socket.once("close", stop);
  handlers.onValue?.(watch.value);
  watch.start(async (event) => {
    if (event.kind === "value" && "value" in event) {
      if (handlers.check && !handlers.check(event.value)) {
        socket.close(4003, handlers.denyReason ?? "Access lost");
        return;
      }
      handlers.onValue?.(event.value);
    } else if (handlers.check) {
      socket.close(4003, handlers.denyReason ?? "Access lost");
    } else {
      handlers.onValue?.(undefined);
    }
  });
  void watch.closed.then(handlers.onClosed);
  return true;
}

export default defineFacet((host) => {
  const channel = serveMachines(host);
  const grants = new Map<string, Grant>();
  const sessions = new Map<string, EditorSession>();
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
          const who = ctx.principal as PiRoamPrincipal | undefined;
          if (
            !ticket ||
            who?.kind !== "person" ||
            who.person !== ticket.person
          ) {
            socket.close(4003, "Access denied");
            return;
          }
          tickets.delete(id);

          const personCaller = callerKeyOf({
            kind: "person",
            person: who.person,
          });
          const ownerAccess = await ctx.get(OwnerAccess, {
            callerKey: personCaller,
          });
          if (
            !(await watchWhileOpen(
              socket,
              ctx,
              ownerAccess,
              ownerAccess.owner,
              {
                check: (isOwner) => Boolean(isOwner),
                denyReason: "Owner access lost",
                onClosed: () => socket.close(4003, "Access ended"),
              },
            ))
          )
            return;

          // A signed URL outlives its connect call. Track the owner's use tick
          // on the socket itself; a session editor must also stay local.
          const { workspace, thing, direct } = ticket;
          const sessionId = key(ticket);
          const machine = ticket.options.machine;
          const ownerRights = await ctx.get(Gives, {
            workspace,
            callerKey: personCaller,
          });
          const permitted = (
            rows: Record<string, { depth: number; ticks: readonly string[] }>,
          ) => {
            const row = rows[thing];
            const usable =
              row?.ticks.includes("use") && (!direct || row.depth === 0);
            return Boolean(
              usable &&
              (!machine ||
                (direct &&
                  row?.ticks.includes("remote") &&
                  rows[machine]?.ticks.includes("use"))),
            );
          };
          if (
            !(await watchWhileOpen(
              socket,
              ctx,
              ownerRights,
              ownerRights.answers,
              {
                check: permitted,
                denyReason: "Editor access lost",
                onClosed: () => socket.close(4003, "Editor access ended"),
              },
            ))
          )
            return;

          let eligible = false;
          if (direct) {
            const agentRights = await ctx.get(Gives, {
              workspace,
              callerKey: callerKeyOf({
                kind: "agent",
                session: sessionOf(workspace),
              }),
            });
            const update = (row?: {
              depth: number;
              ticks: readonly string[];
            }) => {
              const next = Boolean(
                row?.depth === 0 && row.ticks.includes("agent"),
              );
              if (eligible === next) return;
              eligible = next;
              if (!eligible && grants.get(thing)?.workspace === workspace)
                grants.get(thing)?.revoke?.();
              sendFrame(socket, { type: "eligibility", canShare: eligible });
            };
            if (
              !(await watchWhileOpen(
                socket,
                ctx,
                agentRights,
                agentRights.answers,
                {
                  onValue: (rows) => update(rows?.[thing]),
                  onClosed: () => {
                    if (socket.readyState === socket.OPEN) update();
                  },
                },
              ))
            )
              return;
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
            session = new EditorSession(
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
