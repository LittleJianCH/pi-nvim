import { loadLua } from "../src/lua.ts";

export const lua = loadLua((path) => new URL(`../${path}`, import.meta.url));
