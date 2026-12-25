import { randomUUID } from "node:crypto";
import {
  allow,
  constant,
  deny,
  untilAborted,
  type FacetHost,
  type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { givesTo } from "@earendil-works/pi-roam/v1/server";
import type {
  MachineProcess,
  MachineProcessOptions,
} from "@earendil-works/pi-roam/v1/worker/environments";
import {
  MachineLink,
  type MachineCommand,
  type MachineEvent,
} from "../machine.ts";
import { messages } from "../contract.ts";

// One consumer per queue. Payloads are bounded so a stalled worker can't grow
// the server's memory without limit. No retry/replay of editor input.
class Queue {
  entries: string[] = [];
  size = 0;
  wake?: () => void;
  put(value: object) {
    const data = JSON.stringify(value);
    this.size += data.length;
    this.entries.push(data);
    this.wake?.();
  }
  async take(signal?: AbortSignal) {
    if (!this.entries.length && !signal?.aborted) {
      if (this.wake) throw Error("Duplicate pull");
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          this.wake = undefined;
          resolve();
        };
        const timer = setTimeout(done, 15000);
        this.wake = done;
        signal?.addEventListener("abort", done, { once: true });
      });
    }
    if (signal?.aborted) return;
    const data = this.entries.shift();
    if (data) this.size -= data.length;
    return data;
  }
}
type Job = {
  queue: Queue;
  options: MachineProcessOptions;
  started: ReturnType<typeof Promise.withResolvers<MachineProcess>>;
  exit: ReturnType<typeof Promise.withResolvers<number>>;
  process: MachineProcess;
};
export class MachineChannel {
  private jobs = new Map<string, Job>();
  private starts = new Queue();
  private closed = false;
  private finish(id: string, reason: Error | number) {
    const job = this.jobs.get(id);
    if (!job) return;
    this.jobs.delete(id);
    job.queue.wake?.();
    if (typeof reason === "number") job.exit.resolve(reason);
    else job.exit.reject(reason);
    job.started.reject(
      typeof reason === "number"
        ? Error("Process exited before startup")
        : reason,
    );
  }
  close() {
    this.closed = true;
    this.starts.wake?.();
    for (const id of [...this.jobs.keys()])
      this.finish(
        id,
        Error("Session machine disconnected; unsaved changes may be lost"),
      );
  }
  start = async (options: MachineProcessOptions) => {
    if (this.closed || this.jobs.size >= 32 || this.starts.entries.length >= 64)
      throw Error("Session worker unavailable or busy");
    const id = randomUUID(),
      queue = new Queue(),
      started = Promise.withResolvers<MachineProcess>(),
      exit = Promise.withResolvers<number>();
    void exit.promise.catch(() => {});
    const process: MachineProcess = {
      exited: exit.promise,
      close: () => this.finish(id, Error("Process closed")),
      closeStdin: () => queue.put({ type: "eof" } satisfies MachineCommand),
      write: (data) => {
        const bytes =
          typeof data === "string"
            ? Buffer.from(data)
            : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        if (!this.jobs.has(id)) return;
        if (queue.size + bytes.length * 1.5 > 32 * 1024 * 1024) {
          this.finish(id, Error("Machine input overflow"));
          return;
        }
        for (let i = 0; i < bytes.length; i += 128 * 1024)
          queue.put({
            type: "write",
            data: bytes.subarray(i, i + 128 * 1024).toString("base64"),
          } satisfies MachineCommand);
      },
    };
    this.jobs.set(id, { queue, options, started, exit, process });
    this.starts.put({ id });
    const timer = setTimeout(
      () => this.finish(id, Error("Machine process start timed out")),
      30000,
    );
    try {
      return await started.promise;
    } finally {
      clearTimeout(timer);
    }
  };
  async pull(id: string, signal?: AbortSignal) {
    if (!id) {
      const next = await this.starts.take(signal);
      if (next) {
        const { id } = JSON.parse(next);
        const job = this.jobs.get(id);
        if (job) {
          const command: MachineCommand = {
            type: "start",
            argv: job.options.argv,
            ...(job.options.env ? { env: job.options.env } : {}),
          };
          return {
            id: id as string,
            data: JSON.stringify(command),
          };
        }
      }
    } else {
      const data = await this.jobs.get(id)?.queue.take(signal);
      if (!this.jobs.has(id)) return { id, data: '{"type":"close"}' };
      if (data) return { id, data };
    }
    return { id, data: '{"type":"idle"}' };
  }
  push(id: string, data: string) {
    const job = this.jobs.get(id);
    if (!job) return;
    let msg: Partial<MachineEvent>;
    try {
      msg = JSON.parse(data);
    } catch {
      this.finish(id, Error("Malformed worker packet"));
      return;
    }
    switch (msg?.type) {
      case "started":
        job.started.resolve(job.process);
        break;
      case "stdout":
        if (typeof msg.data !== "string") {
          this.finish(id, Error("Malformed worker packet"));
          return;
        }
        job.options.onStdout(Buffer.from(msg.data, "base64"));
        break;
      case "stderr":
        if (typeof msg.data !== "string") {
          this.finish(id, Error("Malformed worker packet"));
          return;
        }
        job.options.onStderr?.(Buffer.from(msg.data, "base64"));
        break;
      case "exit":
        if (typeof msg.code !== "number") {
          this.finish(id, Error("Malformed worker packet"));
          return;
        }
        this.finish(id, msg.code);
        break;
      case "error":
        this.finish(id, Error(String(msg.message).slice(0, 512)));
        break;
      default:
        this.finish(id, Error("Unexpected worker packet"));
    }
  }
}
export function serveMachines(host: FacetHost<PiRoamPrincipal>) {
  const links = new Map<string, MachineChannel>();
  const key = (workspace: string, machine: string, folder: string) =>
    JSON.stringify([workspace, machine, folder]);
  host.serve(
    MachineLink,
    ({ workspace, machine, folder }, _principal, _admitted, self) => {
      const channel = new MachineChannel(),
        id = key(workspace, machine, folder);
      self.onLive(async (ctx) => {
        links.get(id)?.close();
        links.set(id, channel);
        try {
          await untilAborted(ctx);
        } finally {
          if (links.get(id) === channel) links.delete(id);
          channel.close();
        }
      });
      return {
        pull: ({ id }, ctx) => channel.pull(id, ctx.abortSignal),
        push: async ({ id, data }) => {
          channel.push(id, data);
          return null;
        },
      };
    },
    {
      admit: ({ workspace, machine }, principal, self) => {
        const no = deny(
          "Machine Work required",
          messages.message("machineWork"),
        );
        if (principal.kind !== "worker" || principal.session !== workspace)
          return constant(no);
        return self.derive(
          [
            givesTo(self, workspace, {
              kind: "agent",
              session: principal.session,
            }),
          ],
          ([answers]) =>
            answers[machine]?.ticks.includes("work") ? allow({}) : no,
        );
      },
    },
  );
  return (workspace: string, machine: string, folder: string) =>
    links.get(key(workspace, machine, folder));
}
