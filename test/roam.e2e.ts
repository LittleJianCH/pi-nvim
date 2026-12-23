// End-to-end through the real Coding app, never through the user's running Pi.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  writeFileSync,
  cpSync,
  mkdtempSync,
  rmSync,
  readFileSync,
} from "node:fs";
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
    const session = !!process.env.TEST_SESSION;
    if (session) {
      cpSync("test/session-fixture.ts", join(tmp, "plugin/session-fixture.ts"));
      const web = join(tmp, "plugin/web.tsx");
      writeFileSync(
        web,
        `import {pageHold} from "@earendil-works/pi-roam/v1/web";import {SessionFixture} from "./session-fixture.ts";
` +
          readFileSync(web, "utf8").replace(
            "thingPage(self,",
            "pageHold(self,SessionFixture);thingPage(self,",
          ),
      );
    }
    run("plugin", "install", join(tmp, "plugin"), "--yes");
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const p = await browser.newPage({ locale: "en-US" });
    p.setDefaultTimeout(12000);
    const button = (name: RegExp) => p.getByRole("button", { name });
    const errors: string[] = [];
    p.on("pageerror", (error) => errors.push(error.message));
    if (session) await p.emulateMedia({ colorScheme: "dark" });
    await p.goto(url);
    await p
      .waitForFunction(() => !!document.querySelector("button"))
      .catch(async (e) => {
        console.log((await p.locator("body").innerText()).slice(0, 140));
        throw e;
      });
    await p.goto(new URL("/?app=pi.coding.app", url).href);
    if (session) {
      await p.waitForFunction(() => "seedEditorSession" in window);
      await p.evaluate(() =>
        (
          window as unknown as Window & { seedEditorSession(): Promise<void> }
        ).seedEditorSession(),
      );
      await p.locator("[data-coding-add]").first().click();
      await p.locator("[data-coding-add-new]").click();
    } else {
      await button(/More to (make|create)|更多可创建的内容/i).click();
      await p
        .getByText(/^(New (thing|item)|新建条目)/i)
        .first()
        .click();
    }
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
    if (session) {
      const body = p
        .locator("[data-pane-body] [data-nvim-editor]")
        .locator("xpath=ancestor::*[@data-pane-body][1]");
      const area = p.locator("[data-nvim-editor]");
      assert.deepEqual(await area.boundingBox(), await body.boundingBox());
      const original = await area.locator("textarea").elementHandle();
      await p
        .locator("[data-pane-group]:has([data-nvim-editor]) [data-coding-add]")
        .last()
        .click();
      await p.locator("[data-coding-add-item]").first().click();
      await area.waitFor({ state: "hidden" });
      await p.locator('[data-pane-tab^="thing:"]').first().click();
      await ready();
      assert.ok(
        await original!.evaluate((el) => el === document.activeElement),
      );
    }
    const panel = p.locator("[data-nvim-editor]");
    const bar = panel.locator("[data-nvim-status]");
    await bar.getByText("NORMAL").waitFor();
    if (process.env.NVIM_PREVIEW) {
      await p.keyboard.type(":file example.lua");
      await p.keyboard.press("Enter");
      await p.keyboard.type(":set nu | set ft=lua");
      await p.keyboard.press("Enter");
      await p.keyboard.type(
        ":call setline(1, ['-- Neovim for Pi Roam', 'local function greet(name)', '  return \"Hello, \" .. name', 'end', '', 'print(greet(\"Jian\"))'])",
      );
      await p.keyboard.press("Enter");
    }
    await p.keyboard.type(":set wildoptions=pum wildmode=full");
    await panel.getByText(/wildoptions=pum/).waitFor();
    await p.keyboard.press("Enter");
    await p.keyboard.type(":set nu");
    await p.keyboard.press("Tab");
    await panel.getByRole("listbox").waitFor();
    if (process.env.NVIM_PREVIEW)
      await p.screenshot({ path: process.env.NVIM_PREVIEW });
    await p.keyboard.press("Escape");
    await panel.getByRole("listbox").waitFor({ state: "hidden" });
    await p.keyboard.press("Escape");
    if (process.env.NVIM_PREVIEW) {
      await p.keyboard.type(":%delete");
      await p.keyboard.press("Enter");
    }
    await p.keyboard.type("ihello ");
    await bar.getByText("INSERT").waitFor();
    await bar.getByTitle(/Unsaved changes|未保存/).waitFor();
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Input.imeSetComposition", {
      text: "zhongwen",
      selectionStart: 8,
      selectionEnd: 8,
    });
    await cdp.send("Input.insertText", { text: "中文" });
    await p.keyboard.press("Escape");
    const canvas = panel.locator("canvas");
    const before = await canvas.boundingBox();
    await p.setViewportSize({ width: 1010, height: 640 });
    await t.waitFor(async () =>
      assert.notEqual((await canvas.boundingBox())?.width, before?.width),
    );
    const size = await panel.boundingBox();
    const grid = await canvas.boundingBox();
    assert.ok(
      grid &&
        size &&
        size.height > 400 &&
        size.height - grid.height - (await bar.boundingBox())!.height < 22 &&
        size.width - grid.width < 12,
      JSON.stringify({ grid, size }),
    );
    await button(/Editor settings|编辑器设置/).click();
    const toggle = p.getByLabel(/Pi Roam statusline|Pi Roam 原生状态栏/);
    await toggle.uncheck();
    await bar.waitFor({ state: "hidden" });
    await toggle.check();
    await bar.waitFor();
    await p.getByLabel(/Match Pi Roam|跟随 Pi Roam/).uncheck();
    await p.getByLabel(/Match Pi Roam|跟随 Pi Roam/).check();
    await button(/Detach|断开/).click();
    await open.click();
    await ready();
    await p.keyboard.type("A!");
    await p.keyboard.press("Escape");
    await p.reload();
    if (session) {
      await p.locator('[data-pane-tab^="thing:"]').first().click();
    }
    await p.locator("[data-nvim-editor][data-ready=true]").waitFor();
    await panel.locator("canvas").click({ position: { x: 8, y: 8 } });
    await ready();
    await p.keyboard.type(":saveas check.txt");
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
