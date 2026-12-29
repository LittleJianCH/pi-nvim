import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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
import test from "node:test";
import { Engine } from "../src/engine.ts";
import { lua } from "./lua-fixture.ts";
import type { MachineStarter } from "../src/transport.ts";

const binary = process.env.NVIM_BIN || "nvim";
const options = {
  machine: "devbox",
  cwd: "/not/a/local/path",
  binary,
  clean: true,
};

test(
  "machine pipes: isolated config, startup root, remote open/edit/save and disconnect",
  {
    skip: !process.env.NVIM_BIN && !!spawnSync(binary, ["--version"]).error,
    timeout: 15000,
  },
  async (t) => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "pi-nvim-machine-")));
    const cwd = join(base, "work");
    mkdirSync(cwd);
    mkdirSync(join(base, "pi-nvim"));
    writeFileSync(
      join(base, "pi-nvim/init.lua"),
      `vim.cmd('cd ..')
vim.fn.writefile({vim.env.NVIM_APPNAME}, 'loaded')`,
    );
    const path = join(cwd, "file.txt");
    writeFileSync(path, "hello\n");
    writeFileSync(join(base, "outside"), "secret");
    symlinkSync("../outside", join(cwd, "escape"));
    symlinkSync("file.txt", join(cwd, "alias"));
    const lost = Promise.withResolvers<number>();
    const start: MachineStarter = async ({ argv, env, onStdout, onStderr }) => {
      assert.deepEqual(argv, [binary, "--embed"]);
      assert.deepEqual(env, {
        PI_NVIM: "1",
        PI_NVIM_REMOTE: "1",
        NVIM_APPNAME: "pi-nvim",
      });
      const child = spawn(binary, argv.slice(1), {
        cwd,
        env: {
          ...process.env,
          XDG_CONFIG_HOME: base,
          XDG_CACHE_HOME: base,
          XDG_DATA_HOME: base,
          XDG_STATE_HOME: base,
          ...env,
        },
      });
      child.stdout.on("data", (chunk: Buffer) => {
        onStdout(chunk.subarray(0, 1));
        onStdout(chunk.subarray(1));
      });
      child.stderr.on("data", onStderr!);
      child.once("error", lost.reject);
      child.once("exit", (code) => lost.resolve(code ?? 1));
      return {
        write: (data) => child.stdin.write(data),
        closeStdin: () => child.stdin.end(),
        close: () => child.kill(),
        exited: lost.promise,
      };
    };
    const exits: string[] = [];
    const engine = new Engine(
      lua,
      { ...options, clean: false, synced: true },
      (reason) => exits.push(reason),
      start,
    );
    t.after(() => {
      engine.dispose();
      rmSync(base, { recursive: true, force: true });
    });
    let redraw = false;
    await engine.attach(80, 24, () => {
      redraw = true;
    });
    await t.waitFor(() =>
      assert.equal(readFileSync(join(base, "loaded"), "utf8"), "pi-nvim\n"),
    );
    for (const target of ["../outside", "escape", join(base, "outside")])
      assert.partialDeepStrictEqual(
        await engine.bridge({ tool: "open", path: target }),
        { path: join(base, "outside") },
      );
    for (const path of ["file.txt\nquit", "."])
      await assert.rejects(engine.bridge({ tool: "open", path }));
    assert.partialDeepStrictEqual(
      await engine.bridge({ tool: "open", path: "alias" }),
      { path },
    );
    engine.input({ type: "keys", keys: "A!<Esc>:write<CR>" });
    await t.waitFor(() => assert.equal(readFileSync(path, "utf8"), "hello!\n"));
    assert.ok(redraw);
    await engine.detach();
    await engine.attach(80, 24, () => {});
    assert.partialDeepStrictEqual(await engine.bridge({ tool: "buffer" }), {
      lines: ["hello!"],
    });
    writeFileSync(path, "external change\n");
    engine.input({ type: "focus" });
    await t.waitFor(async () =>
      assert.partialDeepStrictEqual(await engine.bridge({ tool: "buffer" }), {
        lines: ["external change"],
      }),
    );
    lost.reject(new Error("Connection lost"));
    await t.waitFor(() => assert.deepEqual(exits, ["Connection lost"]));
  },
);

test("machine startup failure rejects attach without local fallback", async () => {
  const exits: string[] = [];
  const engine = new Engine(
    lua,
    options,
    (reason) => exits.push(reason),
    async ({ argv, env }) => {
      assert.deepEqual(argv, [binary, "--clean", "-i", "NONE", "--embed"]);
      assert.equal(env?.NVIM_APPNAME, undefined);
      throw new Error("Machine offline");
    },
  );
  await assert.rejects(
    engine.attach(80, 24, () => {}),
    /Machine offline/,
  );
  assert.deepEqual(exits, ["Machine offline"]);
});

test("late machine handle is closed after disposal without sending queued RPCs", async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<MachineStarter>>>();
  const engine = new Engine(lua, options, assert.fail, () => pending.promise);
  const attaching = engine.attach(80, 24, () => {});
  engine.dispose();
  await assert.rejects(attaching, /disposed/);
  let closed = false;
  const lost = Promise.withResolvers<number>();
  pending.resolve({
    write: () => assert.fail(),
    closeStdin: assert.fail,
    close() {
      closed = true;
      lost.reject(new Error("closed"));
    },
    exited: lost.promise,
  });
  await Promise.resolve();
  assert.ok(closed);
});
