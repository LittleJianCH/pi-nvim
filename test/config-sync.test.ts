import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { install, snapshot } from "../src/config-sync.ts";
import type { MachineStarter } from "../src/transport.ts";

function fixture(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "pinvim-sync-")));
  const local = join(base, "local");
  const config = join(local, "nvim");
  const remote = join(base, "remote");
  const dest = join(remote, "pi-nvim");
  mkdirSync(config, { recursive: true });
  mkdirSync(remote);
  const old = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = local;
  t.after(() => {
    if (old === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = old;
    rmSync(base, { recursive: true, force: true });
  });
  const start: MachineStarter = async ({ argv, onStdout, onStderr }) => {
    const proc = spawn(argv[0]!, argv.slice(1), {
      cwd: base,
      env: { PATH: process.env.PATH, HOME: base, XDG_CONFIG_HOME: remote },
    });
    proc.stdout.on("data", onStdout);
    if (onStderr) proc.stderr.on("data", onStderr);
    return {
      write: (bytes) => proc.stdin.write(bytes),
      closeStdin: () => proc.stdin.end(),
      close: () => proc.kill(),
      exited: new Promise<number>((resolve, reject) => {
        proc.once("error", reject);
        proc.once("close", (code) => resolve(code ?? -1));
      }),
    };
  };
  return { config, remote, dest, start };
}

test("snapshot uses fixed XDG nvim, ignores sensitive, ignored and linked files", async (t) => {
  const { config, remote } = fixture(t);
  mkdirSync(join(config, "lua"));
  mkdirSync(join(config, ".git"));
  for (const name of [
    "init.lua",
    "lua/a.lua",
    "lazy-lock.json",
    ".git/config",
    "lua/secrets.lua",
    "lua/id_rsa",
    "lua/client.pem",
    ".env.local",
    "lua/foo.txt",
    "lua/special.lua",
  ])
    writeFileSync(join(config, name), "data");
  writeFileSync(
    join(config, ".pi-nvimignore"),
    "# comment\n*.txt\nlua/special.*\n",
  );
  symlinkSync(join(config, "init.lua"), join(config, "link"));
  symlinkSync(remote, join(config, "dir"));
  assert.deepEqual((await snapshot()).files, [
    "init.lua",
    "lazy-lock.json",
    "lua/a.lua",
  ]);
  writeFileSync(join(config, "large"), Buffer.alloc(8 * 1024 * 1024));
  await assert.rejects(snapshot(), /size limit/);
});

test("snapshot resolves a linked dotfiles root but skips links inside it", async (t) => {
  const { config, remote } = fixture(t);
  const repo = join(remote, "dotfiles");
  mkdirSync(repo);
  writeFileSync(join(repo, "init.lua"), "return {}");
  writeFileSync(join(repo, ".pi-nvimignore"), "ignored.lua");
  writeFileSync(join(repo, "ignored.lua"), "ignored");
  writeFileSync(join(remote, "outside.lua"), "outside");
  symlinkSync("../outside.lua", join(repo, "file"));
  symlinkSync("..", join(repo, "dir"));
  rmSync(config, { recursive: true });
  symlinkSync(repo, config);
  assert.deepEqual((await snapshot()).files, ["init.lua"]);
});

test("snapshot rejects missing and non-directory link targets", async (t) => {
  const { config, remote } = fixture(t);
  const target = join(remote, "file");
  rmSync(config, { recursive: true });
  symlinkSync(target, config);
  await assert.rejects(snapshot(), { code: "ENOENT" });
  writeFileSync(target, "not a directory");
  await assert.rejects(snapshot(), /configuration directory/);
});
const python = { skip: !!spawnSync("python3", ["--version"]).error };

test(
  "isolated install and replacement preserve original nvim, reject remote changes",
  python,
  async (t) => {
    const { config, remote, dest, start } = fixture(t);
    mkdirSync(join(remote, "nvim"));
    const original = join(remote, "nvim", "init.lua");
    writeFileSync(original, "original");
    const sync = async () => install(start, (await snapshot()).payload);
    const data = Buffer.from([0, 255, 13, 10]);
    mkdirSync(join(config, "lua"));
    writeFileSync(join(config, "lua", "a.lua"), data);
    writeFileSync(join(config, "init.lua"), "one");
    await sync();
    assert.deepEqual(readFileSync(join(dest, "lua", "a.lua")), data);
    rmSync(join(config, "lua"), { recursive: true });
    writeFileSync(join(config, "init.lua"), "two");
    await sync();
    assert.deepEqual(readdirSync(dest).sort(), [
      ".pi-nvim-managed",
      "init.lua",
    ]);
    const file = join(dest, "init.lua");
    assert.equal(readFileSync(file, "utf8"), "two");
    writeFileSync(file, "manual edit");
    await assert.rejects(sync(), /modified/);
    assert.equal(readFileSync(file, "utf8"), "manual edit");
    rmSync(file);
    symlinkSync(original, file);
    await assert.rejects(sync(), /Unsafe/);
    assert.equal(readFileSync(original, "utf8"), "original");
    assert.deepEqual(readdirSync(remote).sort(), ["nvim", "pi-nvim"]);
  },
);

test(
  "refuse traversal, unmanaged destination and symlinks",
  python,
  async (t) => {
    const { config, dest, remote, start } = fixture(t);
    for (const bad of [
      "../outside",
      "/absolute",
      ".pi-nvim-managed",
      "a/../../outside",
    ])
      await assert.rejects(
        install(start, Buffer.from(JSON.stringify([[bad, ""]]))),
        /Invalid configuration path/,
      );
    assert.deepEqual(readdirSync(remote), []);
    writeFileSync(join(config, "init.lua"), "return {}");
    const { payload } = await snapshot();
    symlinkSync(config, dest);
    await assert.rejects(install(start, payload), /Unsafe/);
    rmSync(dest);
    mkdirSync(dest);
    await assert.rejects(install(start, payload), /unmanaged/);
    symlinkSync(join(config, "init.lua"), join(dest, ".pi-nvim-managed"));
    await assert.rejects(install(start, payload), /unsafe/);
    assert.equal(readFileSync(join(config, "init.lua"), "utf8"), "return {}");
  },
);
