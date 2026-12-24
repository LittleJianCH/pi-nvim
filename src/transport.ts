import { spawn } from "node:child_process";
import { PassThrough, type Readable } from "node:stream";
import type {
  MachineProcess,
  MachineProcessOptions,
} from "@earendil-works/pi-roam/v1/worker/environments";
import type { Options } from "./protocol.ts";

/** The caller binds the authorized machine and working directory. */
export type MachineStarter = (
  options: MachineProcessOptions,
) => Promise<MachineProcess>;
export interface Transport {
  stdout: Readable;
  write(bytes: Uint8Array): void;
  close(): void;
}

export function launch(
  { binary, clean, cwd, synced, machine }: Options,
  stop: (reason: string, cleanExit?: boolean) => void,
  start?: MachineStarter,
): Transport {
  const args = clean ? ["--clean", "-i", "NONE", "--embed"] : ["--embed"];
  const fail = (error: unknown) =>
    stop(error instanceof Error ? error.message : String(error));
  let stderr = "";
  const decoder = new TextDecoder();
  const onStderr = (data: Uint8Array) => {
    stderr = (stderr + decoder.decode(data, { stream: true })).slice(-1024);
  };
  const exited = (code: number | string) => {
    const detail = code === 0 ? "" : stderr.trim();
    stop(`Neovim exited (${code})${detail ? `: ${detail}` : ""}`, code === 0);
  };
  if (!start) {
    if (machine || synced) throw new Error("Machine starter required");
    const child = spawn(binary, args, { cwd, stdio: "pipe" });
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stderr.on("error", fail).on("data", onStderr);
    child.once("exit", (code, signal) => exited(signal ?? code ?? "unknown"));
    return {
      stdout: child.stdout,
      write: (bytes) => child.stdin.write(bytes),
      close() {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM");
          const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
          timer.unref();
          child.once("exit", () => clearTimeout(timer));
        }
      },
    };
  }

  // A machine can emit bytes before its process handle arrives. Buffer both
  // directions until then; a late handle after disposal must still be closed.
  const stdout = new PassThrough();
  const queued: Uint8Array[] = [];
  let child: MachineProcess | undefined;
  let closed = false;
  async function connect(starter: MachineStarter) {
    child = await starter({
      argv: [binary, ...args],
      env: {
        PI_NVIM: "1",
        PI_NVIM_REMOTE: "1",
        ...(synced ? { NVIM_APPNAME: "pi-nvim" } : {}),
      },
      onStdout: (bytes) => {
        if (!closed) stdout.write(bytes);
      },
      onStderr,
    });
    void child.exited.then(exited, fail);
    if (closed) return child.close();
    for (const bytes of queued) child.write(bytes);
    queued.length = 0;
  }
  void connect(start).catch(fail);
  return {
    stdout,
    write(bytes) {
      if (closed) return;
      if (!child) queued.push(bytes);
      else {
        try {
          child.write(bytes);
        } catch (error) {
          fail(error);
        }
      }
    },
    close() {
      closed = true;
      queued.length = 0;
      stdout.end();
      child?.close();
    },
  };
}
