import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import plugin from "../plugin.json" with { type: "json" };
import { Engine } from "../src/engine.ts";
import { lua } from "./lua-fixture.ts";
import { OverlayState } from "../src/overlay-state.ts";

const options = {
  binary: process.env.NVIM_BIN || "nvim",
  cwd: process.cwd(),
  clean: true,
};
const probe = process.env.NVIM_BIN
  ? undefined
  : spawnSync("nvim", ["--version"]).error;
const skip =
  probe && "code" in probe && probe.code === "ENOENT"
    ? "Set NVIM_BIN or install Neovim to run the embedded UI test"
    : false;

function screen() {
  const lines: string[] = [];
  const sizes: number[][] = [];
  const events = new Set<string>();
  const redraw = (batch: unknown[]) => {
    for (const event of batch) {
      if (!Array.isArray(event)) continue;
      const [name, ...calls] = event;
      events.add(name);
      for (const args of calls) {
        if (name === "grid_resize") sizes.push(args.slice(1));
        if (name === "grid_line" && args[1] === 0) {
          lines.push(args[3].map(([text]: [string]) => text).join(""));
        }
      }
    }
  };
  return { lines, sizes, events, redraw };
}

test(
  "Pi intro follows the grid and yields the first key to the empty buffer",
  { skip, timeout: 10000 },
  async (t) => {
    const engine = new Engine(lua, options, () => {});
    t.after(() => engine.dispose());
    const grid: string[][] = [];
    const text = () => grid.map((row) => row.join("").trimEnd()).join("\n");
    await engine.attach(72, 28, (batch) => {
      for (const event of batch) {
        if (!Array.isArray(event)) continue;
        if (event[0] === "grid_clear") grid.length = 0;
        if (event[0] !== "grid_line") continue;
        for (const [, y, start, cells] of event.slice(1)) {
          const row = (grid[y] ??= []);
          let x = start;
          for (const [char, , repeat = 1] of cells) {
            for (let i = 0; i < repeat; i++) row[x++] = char;
          }
        }
      }
    });
    const title = `Pi × NVIM v${plugin.version}`;
    await t.waitFor(() => {
      assert.ok(text().includes(title));
      assert.ok(text().includes("https://github.com/LittleJianCH/pi-nvim"));
      assert.ok(text().includes("││───╯││   ×   ││╲╲││"));
      assert.ok(text().includes(":help Kuwasha"));
    });
    engine.input({ type: "resize", cols: 40, rows: 14 });
    await t.waitFor(() => {
      assert.ok(
        text().includes(
          " ".repeat(Math.floor((40 - title.length) / 2)) + title,
        ),
      );
      assert.ok(!text().includes("github.com"));
    });
    engine.input({ type: "keys", keys: "ihello<Esc>" });
    await t.waitFor(() => {
      assert.equal(grid[0].join("").trimEnd(), "hello");
      assert.ok(!text().includes(title));
    });
  },
);

test(
  "detaching keeps the buffer alive and reattaching redraws a fresh UI",
  { skip, timeout: 15000 },
  async (t) => {
    const exits: string[] = [];
    const engine = new Engine(lua, options, (reason) => exits.push(reason));
    t.after(() => engine.dispose());
    const first = screen();
    await engine.attach(72, 14, first.redraw);
    await t.waitFor(() => assert.ok(first.events.has("flush")));
    engine.input({ type: "keys", keys: "iSomeText<Esc>" });
    await t.waitFor(() =>
      assert.ok(first.lines.some((line) => line.includes("SomeText"))),
    );
    engine.input({ type: "paste", text: "年<CR>" });
    await t.waitFor(() =>
      assert.ok(first.lines.some((line) => line.includes("年<CR>"))),
    );
    engine.input({ type: "resize", cols: 80, rows: 16 });
    await t.waitFor(() => assert.deepEqual(first.sizes.at(-1), [80, 16]));
    await engine.detach();
    const count = first.lines.length;
    assert.deepEqual(exits, []);

    const second = screen();
    await engine.attach(80, 16, second.redraw);
    await t.waitFor(() =>
      assert.ok(second.lines.some((line) => line.startsWith("SomeText年<CR>"))),
    );
    assert.deepEqual(second.sizes.at(-1), [80, 16]);
    assert.ok(second.events.has("hl_attr_define"));
    assert.equal(first.lines.length, count);
    engine.input({ type: "keys", keys: ":qa!<CR>" });
    await t.waitFor(() => assert.equal(exits.length, 1));
    await assert.rejects(engine.attach(72, 14, first.redraw), /exited/);
  },
);

test("a missing binary rejects pending attachment and reports exit once", async (t) => {
  const exits: string[] = [];
  const engine = new Engine(
    lua,
    { ...options, binary: "/nonexistent/pi-nvim-test" },
    (reason) => exits.push(reason),
  );
  t.after(() => engine.dispose());
  await assert.rejects(
    engine.attach(72, 14, () => {}),
    /ENOENT/,
  );
  assert.equal(exits.length, 1);
});

test(
  "dispose cancels a pending attach without reporting an unexpected exit",
  { skip },
  async () => {
    const exits: string[] = [];
    const engine = new Engine(lua, options, (reason) => exits.push(reason));
    const attaching = engine.attach(72, 14, () => {});
    engine.dispose();
    engine.dispose();
    await assert.rejects(attaching, /disposed/);
    await engine.detach();
    assert.deepEqual(exits, []);
  },
);

function configuredEngine(t: test.TestContext, init: string) {
  const root = mkdtempSync(join(tmpdir(), "pi-nvim-config-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "nvim");
  mkdirSync(dir);
  writeFileSync(join(dir, "init.lua"), init);
  const env = process.env;
  let engine: Engine;
  try {
    process.env = {
      ...env,
      NVIM_APPNAME: "nvim",
      XDG_CONFIG_HOME: root,
      XDG_DATA_HOME: root,
      XDG_STATE_HOME: root,
      XDG_CACHE_HOME: root,
    };
    engine = new Engine(lua, { ...options, cwd: root, clean: false }, () => {});
  } finally {
    process.env = env;
  }
  t.after(() => engine.dispose());
  return engine;
}

test(
  "existing command-line mappings win independently of the Pi command",
  { skip },
  async (t) => {
    const engine = configuredEngine(
      t,
      `vim.keymap.set('c', ':', 'ascii')
    vim.keymap.set('c', '：', function() return 'wide' end, {expr=true})`,
    );
    const overlay = new OverlayState();
    await engine.attach(80, 16, (events) => overlay.redraw(events));
    engine.input({ type: "keys", keys: "::：" });
    await t.waitFor(() =>
      assert.equal(overlay.getSnapshot().commands.at(-1)?.text, "asciiwide"),
    );
  },
);

test(
  "normal launch loads init.lua from the server environment",
  { skip, timeout: 15000 },
  async (t) => {
    const engine = configuredEngine(
      t,
      `vim.api.nvim_buf_set_lines(0,0,-1,true,{'fromInitLua'})
       vim.api.nvim_create_user_command('Pi', function() vim.api.nvim_set_current_line('customPi') end, {})
       vim.keymap.set('c', ':', 'Pi')`,
    );
    const ui = screen();
    await engine.attach(80, 18, ui.redraw);
    await t.waitFor(() =>
      assert.ok(ui.lines.some((l) => l.includes("fromInitLua"))),
    );
    engine.input({ type: "keys", keys: "::<CR>" });
    await t.waitFor(() =>
      assert.ok(ui.lines.some((l) => l.includes("customPi"))),
    );
  },
);

test(
  "native statusline follows the active window and restores Vim options",
  { skip, timeout: 15000 },
  async (t) => {
    const engine = new Engine(lua, options, () => {});
    t.after(() => engine.dispose());
    let latest: import("../src/status.ts").EditorStatus | undefined;
    const ui = screen();
    await engine.attach(88, 20, ui.redraw, (state) => {
      latest = state;
    });
    const keys = (keys: string) => engine.input({ type: "keys", keys });
    keys(
      ":set noswapfile laststatus=3 showmode ruler | call setline(1, 'ready')<CR>",
    );
    await t.waitFor(() =>
      assert.ok(ui.lines.some((line) => line.includes("ready"))),
    );
    engine.input({ type: "statusline", enabled: true });
    await t.waitFor(() => assert.equal(latest?.mode, "n"));
    keys("ihello<CR>test<Esc>ggVj");
    await t.waitFor(() => assert.equal(latest?.selected, 2));
    assert.equal(latest?.modified, true);
    assert.equal(latest?.total, 2);
    keys("<Esc>:new | set noswapfile | file other.lua<CR>");
    await t.waitFor(() => assert.equal(latest?.name, "other.lua"));
    assert.equal(latest?.modified, false);
    keys(
      ":lua vim.diagnostic.set(vim.api.nvim_create_namespace('test'),0,{{lnum=0,col=0,severity=1,message='test'}})<CR>",
    );
    await t.waitFor(() => assert.equal(latest?.errors, 1));
    engine.input({ type: "statusline", enabled: false });
    await engine.bridge({ tool: "context" });
    keys(
      ":call setline(1, printf('restored:%d-%d-%d', &laststatus, &showmode, &ruler))<CR>",
    );
    await t.waitFor(() =>
      assert.ok(
        ui.lines.some((line) => line.includes("restored:3-1-1")),
        ui.lines.slice(-8).join("|"),
      ),
    );
  },
);

test(
  "reattaching reuses the embedded Lua module instance",
  { skip, timeout: 15000 },
  async (t) => {
    const engine = new Engine(lua, options, () => {});
    t.after(() => engine.dispose());
    const first = screen();
    await engine.attach(80, 16, first.redraw);
    engine.input({
      type: "keys",
      keys: ":lua _G.saved_agent = require('pinvim.embedded').agent<CR>",
    });
    await engine.detach();
    const second = screen();
    await engine.attach(80, 16, second.redraw);
    engine.input({
      type: "keys",
      keys: ":lua vim.api.nvim_set_current_line(saved_agent == require('pinvim.embedded').agent and 'reused' or 'reloaded')<CR>",
    });
    await t.waitFor(() => assert.ok(second.lines.includes("reused")));
  },
);

test(
  ":: sends text and exact unsaved Visual selections, including after reattach",
  { skip, timeout: 15000 },
  async (t) => {
    const engine = new Engine(lua, options, () => {});
    t.after(() => engine.dispose());
    const prompts: unknown[][] = [];
    const ui = screen();
    const attach = () =>
      engine.attach(80, 16, ui.redraw, undefined, (args) => prompts.push(args));
    const keys = (keys: string) => engine.input({ type: "keys", keys });
    await attach();
    await t.waitFor(() => assert.ok(ui.events.has("flush")));
    keys('::hello: 你好 | "literal"<CR>');
    await t.waitFor(() => assert.equal(prompts.length, 1));
    assert.equal(prompts[0][0], 'hello: 你好 | "literal"');
    assert.equal(prompts[0][1], null);
    keys("iA中文B<Esc>0lvl::解释<CR>");
    await t.waitFor(() => assert.equal(prompts.length, 2));
    assert.deepEqual(prompts[1], [
      "解释",
      { file: "", start: 1, end: 1, mode: "v", text: "中文" },
    ]);
    await engine.detach();
    await attach();
    keys(":Pi again<CR>");
    await t.waitFor(() => assert.equal(prompts.length, 3));
    assert.equal(prompts[2][0], "again");
    keys("V::整行<CR>");
    await t.waitFor(() => assert.equal(prompts.length, 4));
    assert.deepEqual(prompts[3], [
      "整行",
      { file: "", start: 1, end: 1, mode: "V", text: "A中文B" },
    ]);
  },
);

test(
  "full-width colon expands only at an empty Ex prompt or default Visual range",
  { skip, timeout: 15000 },
  async (t) => {
    const engine = new Engine(lua, options, () => {});
    t.after(() => engine.dispose());
    const overlay = new OverlayState();
    await engine.attach(80, 16, (events) => overlay.redraw(events));
    const keys = (keys: string) => engine.input({ type: "keys", keys });
    const line = (expected: string) =>
      t.waitFor(() =>
        assert.equal(overlay.getSnapshot().commands.at(-1)?.text, expected),
      );
    keys("i：x<Esc>R：<Esc>0y$:<C-r>0");
    await line("：：");
    keys("<Esc>:");
    await line("");
    engine.input({ type: "paste", text: "：" });
    await line("：");
    keys("<Esc>/：搜索");
    await line("：搜索");
    await t.waitFor(() =>
      assert.equal(overlay.getSnapshot().commands.at(-1)?.prefix, "/"),
    );
    keys("<Esc>:echo '：'");
    await line("echo '：'");
    keys("<Esc>V:<Home>：");
    await line("：'<,'>");
    keys("<Esc>:");
    await line("");
    keys("：问题：内容");
    await line("Pi 问题：内容");
    keys("<Esc>V:");
    await line("'<,'>");
    keys("：");
    await line("'<,'>Pi ");
  },
);
