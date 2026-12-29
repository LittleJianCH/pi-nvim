import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Engine } from "../src/engine.ts";
import { lua } from "./lua-fixture.ts";

const binary = process.env.NVIM_BIN || "nvim";
const config = {
  skip: !process.env.NVIM_BIN && !!spawnSync(binary, ["--version"]).error,
  timeout: 15000,
};
async function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "pinvim-bridge-")));
  const cwd = join(base, "root");
  mkdirSync(cwd);
  const engine = new Engine(lua, { cwd, binary, clean: true }, () => {});
  t.after(() => {
    engine.dispose();
    rmSync(base, { recursive: true, force: true });
  });
  await engine.attach(80, 24, () => {});
  const keys = (keys: string) => engine.input({ type: "keys", keys });
  const bridge = engine.bridge.bind(engine);
  return { cwd, base, engine, keys, bridge };
}

test(
  "bridge reads live text, active visual region, diagnostics and disk diff without saving",
  config,
  async (t) => {
    const { cwd, bridge, keys } = await setup(t);
    const path = join(cwd, "test | quit.txt");
    writeFileSync(path, "one\ntwo\nthree\n");
    const opened = (await bridge({
      tool: "open",
      path,
      line: 2,
      column: 2,
    })) as { path: string; line: number; column: number; buffer: number };
    assert.equal(opened.path, path);
    assert.equal(opened.line, 2);
    assert.equal(opened.column, 2);
    keys(
      "A!<Esc>:lua vim.diagnostic.set(vim.api.nvim_create_namespace('test'),0,{{lnum=1,col=1,severity=1,message='oops'}})<CR>0vl",
    );
    await t.waitFor(async () =>
      assert.partialDeepStrictEqual(await bridge({ tool: "context" }), {
        mode: "v",
        selection: { start: 2, end: 2 },
        modified: true,
      }),
    );
    assert.partialDeepStrictEqual(await bridge({ tool: "selection" }), {
      text: "tw",
    });
    await assert.rejects(bridge({ tool: "jump", line: 1 }), /normal mode/);
    keys("<Esc>");
    await t.waitFor(async () =>
      assert.partialDeepStrictEqual(await bridge({ tool: "context" }), {
        mode: "n",
      }),
    );
    const [lines, diff, diagnostics] = await Promise.all([
      bridge({ tool: "buffer", start: 2, end: 2, buffer: undefined }),
      bridge({ tool: "diff" }),
      bridge({ tool: "diagnostics" }),
    ]);
    assert.partialDeepStrictEqual(lines, { lines: ["two!"] });
    assert.match((diff as { diff: string }).diff, /-two\n\+two!/);
    assert.deepEqual(diagnostics, {
      diagnostics: [{ line: 2, column: 2, severity: 1, message: "oops" }],
      truncated: false,
    });
    assert.partialDeepStrictEqual(
      await bridge({ tool: "highlight", line: 2, end: 3 }),
      { line: 2 },
    );
    assert.partialDeepStrictEqual(await bridge({ tool: "jump", line: 3 }), {
      line: 3,
    });
    assert.deepEqual(
      await bridge({
        tool: "quickfix",
        items: [{ line: 2, text: "error | quit" }],
      }),
      { count: 1 },
    );
    keys(":set autowriteall autowrite<CR>");
    writeFileSync(join(cwd, "second"), "x\n".repeat(510));
    await bridge({ tool: "open", path: "second" });
    assert.partialDeepStrictEqual(await bridge({ tool: "buffer" }), {
      end: 500,
      truncated: true,
    });
    assert.partialDeepStrictEqual(
      await bridge({ tool: "buffer", buffer: opened.buffer }),
      { lines: ["one", "two!", "three"] },
    );
    assert.equal(readFileSync(path, "utf8"), "one\ntwo\nthree\n");
    assert.deepEqual(await bridge({ tool: "diagnostics" }), {
      diagnostics: [],
      truncated: false,
    });
  },
);

test(
  "bridge allows external files but requires normal buffers and safe modes",
  config,
  async (t) => {
    const { cwd, base, bridge, keys } = await setup(t);
    const outside = join(base, "outside");
    writeFileSync(outside, "secret");
    symlinkSync(outside, join(cwd, "link"));
    for (const path of [".", "missing", "a\nquit"])
      await assert.rejects(bridge({ tool: "open", path }));
    keys(":file new.txt<CR>ihello");
    await t.waitFor(async () =>
      assert.partialDeepStrictEqual(await bridge({ tool: "context" }), {
        mode: "i",
        path: join(cwd, "new.txt"),
      }),
    );
    await assert.rejects(
      bridge({ tool: "quickfix", items: [] }),
      /normal mode/,
    );
    keys("<Esc>:set buftype=nofile<CR>");
    await t.waitFor(async () =>
      assert.rejects(bridge({ tool: "buffer" }), /normal listed/),
    );
    keys(":set buftype= | cd .. | edit! outside<CR>");
    await t.waitFor(async () =>
      assert.partialDeepStrictEqual(await bridge({ tool: "buffers" }), {
        buffers: [{ path: join(cwd, "new.txt") }, { path: outside }],
      }),
    );
    keys("A!<Esc>");
    await t.waitFor(async () =>
      assert.partialDeepStrictEqual(await bridge({ tool: "buffer" }), {
        lines: ["secret!"],
      }),
    );
    for (const path of [outside, "../outside", "link"])
      assert.partialDeepStrictEqual(await bridge({ tool: "open", path }), {
        path: outside,
        modified: true,
      });
  },
);

test("disposal settles outstanding bridge RPCs", config, async (t) => {
  const { engine, bridge } = await setup(t);
  const pending = Array.from({ length: 8 }, () =>
    assert.rejects(bridge({ tool: "context" }), /disposed/),
  );
  await Promise.resolve();
  engine.dispose();
  await Promise.all(pending);
  await assert.rejects(bridge({ tool: "buffers" }), /disposed/);
});

test(
  "reads line and block Visual selections without leaving Visual mode",
  config,
  async (t) => {
    const { keys, bridge } = await setup(t);
    keys("iabc<CR>def<Esc>gg0Vj");
    await t.waitFor(async () =>
      assert.partialDeepStrictEqual(await bridge({ tool: "context" }), {
        mode: "V",
      }),
    );
    assert.deepEqual(await bridge({ tool: "selection" }), {
      start: 1,
      end: 2,
      text: "abc\ndef",
      mode: "V",
    });
    keys("<Esc>gg0<C-v>jl");
    await t.waitFor(async () =>
      assert.partialDeepStrictEqual(await bridge({ tool: "context" }), {
        mode: "\x16",
      }),
    );
    assert.deepEqual(await bridge({ tool: "selection" }), {
      start: 1,
      end: 2,
      text: "ab\nde",
      mode: "\x16",
    });
    assert.partialDeepStrictEqual(await bridge({ tool: "context" }), {
      mode: "\x16",
    });
    keys("<Esc>");
    await t.waitFor(async () =>
      assert.rejects(bridge({ tool: "selection" }), /No active visual/),
    );
  },
);

test("agent Lua edits and splits the connected Neovim", config, async (t) => {
  const { cwd, bridge } = await setup(t);
  const lua = (code: string) => bridge({ tool: "lua", code });
  writeFileSync(join(cwd, "main.go"), "package main\n");
  writeFileSync(join(cwd, "go.mod"), "module test\n");
  await bridge({ tool: "open", path: "main.go" });
  assert.deepEqual(await lua("vim.api.nvim_set_current_line('changed')"), {
    value: null,
  });
  assert.deepEqual(
    await lua(`
      vim.cmd.vsplit({args={'go.mod'}, mods={split='rightbelow'}})
      return {layout=vim.fn.winlayout()[1], right=vim.fn.expand('%:t'), left=vim.fn.getbufline('main.go', 1)[1]}
    `),
    { value: { layout: "row", right: "go.mod", left: "changed" } },
  );
  await assert.rejects(lua("error('test failure')"), /test failure/);
  await assert.rejects(lua("return string.rep('x', 65537)"), /too large/);
  assert.deepEqual(await lua("return false"), { value: false });
});

test(
  "file pane samples contents before changing buffers",
  config,
  async (t) => {
    const { cwd, bridge } = await setup(t);
    const open = (path: string) =>
      bridge({ tool: "open", path }, undefined, "file-pane");
    for (const [name, text] of [
      [".gitconfig", ""],
      ["Cargo.lock", "version = 4"],
      ["script", "#!/bin/sh\necho 你好\n"],
    ] as const) {
      const path = join(cwd, name);
      writeFileSync(path, text);
      assert.partialDeepStrictEqual(await open(path), { path });
    }
    for (const bytes of ["abc\0def", "\x01\x02"]) {
      const path = join(cwd, "binary.txt");
      writeFileSync(path, bytes);
      await assert.rejects(open(path), /Expected a text file/);
      assert.partialDeepStrictEqual(await bridge({ tool: "context" }), {
        path: join(cwd, "script"),
      });
    }
  },
);
