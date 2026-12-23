// End-to-end through the real Coding app, never through the user's running Pi.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

test(
  "Pi Roam → UI → Neovim → detach → reload → save",
  { timeout: 120000 },
  async (t) => {
    const tmp = mkdtempSync(join(tmpdir(), "pi-nvim-"));
    const cli =
      process.env.ROAM_CLI ||
      resolve("node_modules/@earendil-works/pi-roam/dist/pi-roam.js");
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [cli, ...args, "--dir", join(tmp, "pi")], {
        encoding: "utf8",
        timeout: 45000,
      });
    const nvim = process.env.NVIM_BIN || "nvim";
    execFileSync(nvim, ["--version"]);
    const startup = run("start", "--port", "0");
    t.after(() => {
      run("stop");
      rmSync(tmp, { recursive: true, force: true });
    });
    const url = startup.match(/https?:\/\/\S+/)?.[0];
    assert.ok(url, "Missing owner link");
    for (const f of [
      "src",
      "README.md",
      "plugin.ts",
      "server.ts",
      "web.tsx",
      "contract.ts",
      "editor.module.css",
      "plugin.json",
      "package.json",
      "node_modules/@msgpack",
    ])
      cpSync(f, join(tmp, "plugin", f), { recursive: true });
    run("plugin", "install", join(tmp, "plugin"), "--yes");
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const p = await browser.newPage({ locale: "en-US" });
    p.setDefaultTimeout(12000);
    const button = (name: RegExp) => p.getByRole("button", { name });
    const errors: string[] = [];
    p.on("pageerror", (error) => errors.push(error.message));
    await p.goto(url);
    await p
      .waitForFunction(() => !!document.querySelector("button"))
      .catch(async (e) => {
        console.log((await p.locator("body").innerText()).slice(0, 140));
        throw e;
      });
    await p.goto(new URL("/?app=pi.coding.app", url).href);
    await button(/More to (make|create)|更多可创建的内容/i).click();
    await p
      .getByText(/^(New (thing|item)|新建条目)/i)
      .first()
      .click();
    await p.getByText("Neovim", { exact: true }).first().click();
    await p.getByLabel(/Working directory|工作目录/).fill(tmp);
    await p.getByLabel(/Neovim executable|可执行文件/).fill(nvim);
    await p.getByRole("checkbox").last().check();
    const open = button(/Open Neovim|打开 Neovim/i);
    const ready = async () => {
      await p.waitForFunction(
        () =>
          document.activeElement?.getAttribute("aria-label") ===
            "Neovim input" && document.querySelector("canvas") !== null,
      );
    };
    await p
      .getByLabel(/Neovim executable|可执行文件/)
      .fill(join(tmp, "missing-nvim"));
    await open.click();
    await p.getByText(/ENOENT/).waitFor();
    await p.getByLabel(/Neovim executable|可执行文件/).fill(nvim);
    await open.click();
    await ready();
    await p.keyboard.type("ihello ");
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Input.imeSetComposition", {
      text: "zhongwen",
      selectionStart: 8,
      selectionEnd: 8,
    });
    await cdp.send("Input.insertText", { text: "中文" });
    await p.keyboard.press("Escape");
    const canvas = p.locator("canvas").last();
    const before = await canvas.boundingBox();
    await p.setViewportSize({ width: 1010, height: 640 });
    await t.waitFor(async () =>
      assert.notEqual((await canvas.boundingBox())?.width, before?.width),
    );
    await button(/Detach|断开/).click();
    await open.click();
    await ready();
    await p.keyboard.type("A!");
    await p.keyboard.press("Escape");
    await p.reload();
    await ready();
    await p.keyboard.type(":w check.txt");
    await p.keyboard.press("Enter");
    await t.waitFor(() =>
      assert.equal(
        readFileSync(join(tmp, "check.txt"), "utf8"),
        "hello 中文!\n",
      ),
    );
    await p.keyboard.type(":qa");
    await p.keyboard.press("Enter");
    await open.waitFor();
    assert.deepEqual(errors, []);
  },
);
