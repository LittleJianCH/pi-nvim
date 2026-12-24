import bundle from "./lua/bundle.json" with { type: "json" };

export function installLua(remote: boolean) {
  return [bundle.init, [bundle.modules, remote]];
}

export function callLua(
  method: "agent" | "status" | "theme",
  ...args: unknown[]
) {
  return [bundle.dispatch, [method, ...args]];
}
