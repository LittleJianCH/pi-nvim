import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { Engine } from "../src/engine.ts";
import { lua } from "./lua-fixture.ts";
import { parse } from "../src/protocol.ts";

const binary = process.env.NVIM_BIN || "nvim";
const skip = !process.env.NVIM_BIN && !!spawnSync(binary, ["--version"]).error;

test("theme frames accept modes, not arbitrary colorscheme commands", () => {
  for (const mode of ["light", "dark", "native", "colorscheme foo", null]) {
    const frame = { type: "theme", mode };
    assert.deepEqual(
      parse(JSON.stringify(frame)),
      mode && mode !== "colorscheme foo" ? frame : null,
    );
  }
});

test(
  "embedded grid switches palettes and restores native colors",
  { skip, timeout: 10000 },
  async (t) => {
    const engine = new Engine(
      lua,
      { binary, cwd: process.cwd(), clean: true },
      () => {},
    );
    t.after(() => engine.dispose());
    let colors: number[] | undefined;
    await engine.attach(60, 10, (batch) => {
      for (const event of batch) {
        if (Array.isArray(event) && event[0] === "default_colors_set")
          colors = event.at(-1).slice(0, 2);
      }
    });
    engine.input({
      type: "keys",
      keys: ":hi Normal guifg=#123456 guibg=#101112<CR>",
    });
    for (const [mode, fg, bg] of [
      ["native", 0x123456, 0x101112],
      ["light", 0x242424, 0xfcfcfc],
      ["dark", 0xe6e6e6, 0x16191d],
      ["native", 0x123456, 0x101112],
    ] as const) {
      engine.input({ type: "theme", mode });
      await t.waitFor(() => assert.deepEqual(colors, [fg, bg]));
    }
  },
);

test(
  "Lua palettes distinguish syntax, preserve native links and follow colorscheme changes",
  { skip },
  () => {
    const result = spawnSync(binary, ["--clean", "--headless", "-l", "-"], {
      encoding: "utf8",
      input: `
local api = vim.api
local theme = dofile('src/lua/pi-nvim/theme.lua')
local function hl(name) return api.nvim_get_hl(0, {name=name}) end
api.nvim_set_hl(0, 'Keyword', {link='Number'})
theme('light')
assert(hl('Keyword').fg == 0xdf7062)
assert(hl('Function').fg == 0x2983a8)
assert(hl('Directory').fg == 0x2983a8)
assert(hl('@lsp.type.class').fg == 0x2983a8)
assert(hl('@string').fg == 0xc58a26)
theme('dark')
assert(hl('Keyword').fg == 0xf48475)
theme('native')
assert(hl('Keyword').link == 'Number')
theme('light')
vim.cmd('colorscheme default')
local native = hl('Normal')
assert(vim.wait(500, function() return hl('Normal').bg == 0xfcfcfc end))
theme('native')
assert(vim.deep_equal(hl('Normal'), native))
`,
    });
    assert.equal(result.status, 0, result.stderr);
  },
);
