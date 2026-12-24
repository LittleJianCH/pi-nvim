import { Buffer } from "node:buffer";
import { setTimeout as delay } from "node:timers/promises";
import {
  contribute,
  type Context,
  type FacetHost,
  type PiRoamPrincipal,
  type Reference,
  untilAborted,
  withCancel,
} from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import {
  WorkerBusy,
  WorkerRuntime,
  withChordHost,
} from "@earendil-works/pi-roam/v1/worker";
import {
  MachineProcesses,
  type MachineProcess,
  type MachineProcessStarter,
} from "@earendil-works/pi-roam/v1/worker/environments";
import {
  HeldThings,
  SessionHarness,
  SessionSettings,
  type OpenHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  MachineLink,
  type MachineCommand,
  type MachineEvent,
} from "../machine.ts";
import { nvim } from "../plugin.ts";

type Link = Reference<typeof MachineLink>;

export function machineWorker(host: FacetHost<PiRoamPrincipal>) {
  contribute(host, nvim.id("machine-worker"), (part) => {
    const runtime = part.registry(WorkerRuntime);
    const harness = part.registry(SessionHarness);
    const settings = part.registry(SessionSettings);
    const held = part.registry(HeldThings);
    const starter = part.registry(MachineProcesses);
    const busy = part.writable(0);
    part.contribute(WorkerBusy, busy);
    part.onLive(async (ctx) => {
      const worker = runtime.value;

      let active = 0;
      // A move changes the next launch, not a process holding unsaved buffers.
      // Keep old links only while in use and while the machine still grants Work.
      const links = new Map<
        string,
        {
          open: OpenHarness;
          location: Location;
          count: number;
          stop: () => void;
        }
      >();
      const follow = async () => {
        const open = harness.value;
        const session = settings.value;
        const location =
          session?.known && !session.ended ? session.location : null;
        const key = JSON.stringify(location);
        const granted = (target: Location) =>
          Array.from(held.value?.things.values() ?? []).some((group) =>
            group.some(
              (item) =>
                item.thing === target.machine && item.granted.has("work"),
            ),
          );
        for (const [id, entry] of links) {
          if (
            entry.open === open &&
            granted(entry.location) &&
            (id === key || entry.count > 0)
          )
            continue;
          links.delete(id);
          entry.stop();
        }
        if (
          !open ||
          !location ||
          links.has(key) ||
          !granted(location) ||
          ctx.abortSignal?.aborted
        )
          return;
        const scope = withCancel(ctx);
        const entry = {
          open,
          location,
          count: 0,
          stop: () =>
            scope.cancel(new Error("Neovim session location unavailable")),
        };
        links.set(key, entry);
        void connect(
          worker,
          open,
          location,
          () => starter.value,
          (delta) => {
            active += delta;
            entry.count += delta;
            if (!ctx.abortSignal?.aborted) {
              busy.set(active);
              if (!entry.count) void follow();
            }
          },
          scope.context,
        );
      };
      const stops: Array<() => Promise<unknown>> = [];
      try {
        for (const source of [harness, settings, held]) {
          const watch = await source.watch(ctx);
          stops.push(() => watch.stop());
          watch.start(follow);
        }
        await follow();
        await untilAborted(ctx);
      } finally {
        for (const entry of links.values()) entry.stop();
        await Promise.all(stops.map((stop) => stop()));
      }
    });
  });
}

// One registration per session location, with independent input queues per process.
async function connect(
  worker: WorkerRuntime,
  open: OpenHarness,
  location: Location,
  starter: () => MachineProcessStarter,
  activity: (delta: number) => void,
  context: Context,
) {
  while (!context.abortSignal?.aborted) {
    try {
      await worker.host.root(async (call) => {
        const link = await call.get(MachineLink, {
          workspace: worker.session,
          ...location,
        });
        const connection = withCancel(withChordHost(worker.host, call));
        try {
          while (!connection.context.abortSignal?.aborted) {
            const { id, data } = await link.pull(
              { id: "" },
              connection.context,
            );
            const command = JSON.parse(data) as MachineCommand;
            if (command.type !== "start" || !id) continue;
            activity(1);
            void run(
              link,
              id,
              command,
              open,
              location,
              starter,
              connection.context,
            )
              .catch(connection.cancel)
              .finally(() => activity(-1));
          }
        } finally {
          connection.cancel(new Error("Neovim machine link closed"));
        }
      }, context);
    } catch {
      // The server facet may be reloading. Never replay starts or input.
      await delay(1000, undefined, {
        signal: context.abortSignal,
      }).catch(() => {});
    }
  }
}

async function run(
  link: Link,
  id: string,
  command: Extract<MachineCommand, { type: "start" }>,
  open: OpenHarness,
  location: Location,
  starter: () => MachineProcessStarter,
  parent: Context,
) {
  const scope = withCancel(parent);
  const ctx = scope.context;
  let child: MachineProcess | undefined;
  let pending = 0;
  const ready = Promise.withResolvers<void>();
  let output = ready.promise;
  const send = (message: MachineEvent) =>
    link.push({ id, data: JSON.stringify(message) }, ctx);
  // Preserve stdout boundaries only as byte order; split large daemon reads below the Chord packet limit.
  const emit = (type: "stdout" | "stderr", bytes: Uint8Array) => {
    if (ctx.abortSignal?.aborted) return;
    pending += bytes.length;
    if (pending > 8 * 1024 * 1024) {
      scope.cancel(new Error("Neovim output queue overflow"));
      return;
    }
    for (let offset = 0; offset < bytes.length; offset += 192 * 1024) {
      const data = Buffer.from(
        bytes.subarray(offset, offset + 192 * 1024),
      ).toString("base64");
      output = output.then(async () => {
        await send({ type, data });
      });
    }
    const length = bytes.length;
    output = output
      .then(() => {
        pending -= length;
      })
      .catch(scope.cancel);
  };
  try {
    const env = await open.env(location, ctx);
    if (!env)
      throw new Error("Session machine unavailable or Work permission missing");
    child = await starter().start(
      env,
      {
        argv: command.argv,
        ...(command.env && { env: command.env }),
        onStdout: (bytes) => emit("stdout", bytes),
        onStderr: (bytes) => emit("stderr", bytes),
      },
      ctx,
    );
    const process = child;
    // A short-lived process can emit its entire output before start() resolves.
    let finished = false;
    const exited = process.exited.finally(() => {
      finished = true;
    });
    const started = send({ type: "started" }).then(() => ready.resolve());
    const input = async () => {
      while (!finished && !ctx.abortSignal?.aborted) {
        const { data } = await link.pull({ id }, ctx);
        const message = JSON.parse(data) as MachineCommand;
        if (message.type === "close") return;
        if (message.type === "eof") process.closeStdin();
        if (message.type === "write")
          process.write(Buffer.from(message.data, "base64"));
      }
    };
    const code = await Promise.race([exited, started.then(input)]);
    await started;
    if (typeof code === "number") {
      await output;
      await send({ type: "exit", code });
    }
  } catch (error) {
    ready.resolve();
    if (!parent.abortSignal?.aborted) {
      await output;
      const message = error instanceof Error ? error.message : String(error);
      await link.push(
        {
          id,
          data: JSON.stringify({
            type: "error",
            message: message.slice(0, 4096),
          }),
        },
        parent,
      );
    }
  } finally {
    scope.cancel(new Error("Neovim process ended"));
    child?.close();
  }
}
