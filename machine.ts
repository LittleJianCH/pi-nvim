import {
  method,
  obj,
  Server,
  str,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { nvim } from "./plugin.ts";
export type MachineCommand =
  | { type: "start"; argv: readonly string[]; env?: Record<string, string> }
  | { type: "write"; data: string }
  | { type: "idle" | "eof" | "close" };

export type MachineEvent =
  | { type: "started" }
  | { type: "stdout" | "stderr"; data: string }
  | { type: "exit"; code: number }
  | { type: "error"; message: string };

const packet = obj({ id: str({ max: 64 }), data: str({ max: 524288 }) });
// Only the worker belonging to this workspace may consume its process queue.
export const MachineLink = nvim.remote("machine-link", {
  version: 1,
  params: {
    workspace: WorkspaceId,
    machine: MachineId,
    folder: str({ max: 4096 }),
  },
  hostAddress: () => Server(),
  admission: obj({}),
  methods: {
    pull: method(obj({ id: str({ max: 64 }) }), packet),
    push: method(packet),
  },
});
