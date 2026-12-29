import { readFileSync } from "node:fs";
import plugin from "../plugin.json" with { type: "json" };

// Only the server resolves files. Remote editors receive the same sources over RPC.
export function loadLua(resolve: (path: string) => string | URL) {
  const read = (name: string) =>
    readFileSync(resolve(`src/lua/pi-nvim/${name}.lua`), "utf8");
  const init = read("init");
  const dispatch = read("dispatch");
  const modules = {
    commands: read("commands"),
    agent: read("agent"),
    status: read("status"),
    selection: read("selection"),
    highlight: read("highlight"),
    theme: read("theme"),
    intro: read("intro"),
  };
  return {
    install(remote: boolean) {
      return [init, [modules, remote, plugin.version]];
    },
    call(method: "agent" | "status" | "theme", ...args: unknown[]) {
      return [dispatch, [method, ...args]];
    },
  };
}

export type Lua = ReturnType<typeof loadLua>;
