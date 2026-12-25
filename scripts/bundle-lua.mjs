// Pi's server bundler handles JSON, but has no .lua loader.
import { readFileSync, writeFileSync } from "node:fs";

const dir = new URL("../src/lua/pi-nvim/", import.meta.url);
const read = (name) => readFileSync(new URL(`${name}.lua`, dir), "utf8");
const modules = Object.fromEntries(
  [
    "commands",
    "agent",
    "status",
    "selection",
    "highlight",
    "theme",
    "intro",
  ].map((name) => [name, read(name)]),
);
const bundle = { init: read("init"), dispatch: read("dispatch"), modules };
writeFileSync(new URL("../bundle.json", dir), JSON.stringify(bundle) + "\n");
