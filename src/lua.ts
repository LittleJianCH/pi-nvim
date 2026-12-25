import plugin from "../plugin.json" with { type: "json" };
import bundle from "./lua/bundle.json" with { type: "json" };

export function installLua(remote: boolean) {
  return [bundle.init, [bundle.modules, remote, plugin.version]];
}

export function callLua(
  method: "agent" | "status" | "theme",
  ...args: unknown[]
) {
  return [bundle.dispatch, [method, ...args]];
}
