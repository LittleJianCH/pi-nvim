import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Engine } from "../src/engine.ts";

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
  "detaching keeps the buffer alive and reattaching redraws a fresh UI",
  { skip, timeout: 15000 },
  async (t) => {
    const exits: string[] = [];
    const engine = new Engine(options, (reason) => exits.push(reason));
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
    const engine = new Engine(options, (reason) => exits.push(reason));
    const attaching = engine.attach(72, 14, () => {});
    engine.dispose();
    engine.dispose();
    await assert.rejects(attaching, /disposed/);
    await engine.detach();
    assert.deepEqual(exits, []);
  },
);

test(
  "normal launch loads init.lua from the server environment",
  { skip, timeout: 15000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "pi-nvim-config-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = join(root, "nvim");
    mkdirSync(dir);
    writeFileSync(
      join(dir, "init.lua"),
      `vim.api.nvim_buf_set_lines(0,0,-1,true,{'fromInitLua'})`,
    );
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
      engine = new Engine({ ...options, cwd: root, clean: false }, () => {});
    } finally {
      process.env = env;
    }
    t.after(() => engine.dispose());
    const ui = screen();
    await engine.attach(80, 18, ui.redraw);
    await t.waitFor(() =>
      assert.ok(ui.lines.some((l) => l.includes("fromInitLua"))),
    );
  },
);
