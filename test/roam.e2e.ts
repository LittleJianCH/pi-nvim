// End-to-end through the real Coding app, never through the user's running Pi.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  writeFileSync,
  mkdirSync,
  realpathSync,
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
      "worker.ts",
      "machine.ts",
      "tools.ts",
      "web.tsx",
      "contract.ts",
      "editor.module.css",
      "plugin.json",
      "package.json",
      "node_modules/@msgpack",
    ])
      cpSync(f, join(tmp, "plugin", f), { recursive: true });
    const machine = !!process.env.TEST_MACHINE;
    const session = machine || !!process.env.TEST_SESSION;
    if (machine) {
      // Both ends of the test use the same temporary XDG root. Don't read or
      // write real configuration even if the test Pi filters its environment.
      const config = realpathSync(tmp);
      mkdirSync(join(config, "nvim"));
      writeFileSync(
        join(config, "nvim/init.lua"),
        `vim.fn.writefile({vim.env.NVIM_APPNAME},vim.env.XDG_CONFIG_HOME..'/loaded')`,
      );
      function patch(file: string, from: string, to: string) {
        const path = join(tmp, "plugin/src", file);
        const code = readFileSync(path, "utf8");
        assert.ok(code.includes(from));
        writeFileSync(path, code.replace(from, to));
      }
      patch(
        "config-sync.ts",
        "process.env.XDG_CONFIG_HOME ||",
        JSON.stringify(config) + " ||",
      );
      patch(
        "machine-worker.ts",
        "...(command.env && { env: command.env }),",
        `env:{...command.env,XDG_CONFIG_HOME:${JSON.stringify(config)},XDG_STATE_HOME:${JSON.stringify(config + "/state")}},`,
      );
    }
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
    // Force one real launch error in the isolated plugin so recovery is tested
    // without any pre-launch interaction or access to the user's init.lua.
    const testRecovery = !session || machine;
    const entry = join(tmp, "plugin/web.tsx");
    writeFileSync(
      entry,
      readFileSync(entry, "utf8").replace(
        'binary: "nvim", clean: false',
        `binary: ${JSON.stringify(testRecovery ? join(tmp, "missing-nvim") : nvim)}, clean: ${!testRecovery}`,
      ),
    );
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
    if (testRecovery) {
      await p.getByText(/ENOENT|No such file/).waitFor();
      assert.equal(await button(/Open Neovim|打开 Neovim/i).count(), 0);
      await p.getByText("Next startup", { exact: true }).click();
      if (machine) {
        await p.locator("[data-nvim-editor] select").selectOption("synced");
        await button(/^Sync configuration$/).click();
        await p.getByText("init.lua", { exact: true }).waitFor();
        await button(/^Confirm sync$/).click();
        await p.getByText(/Configuration synced/).waitFor();
        await button(/^Done$/).click();
      } else {
        if (!session)
          await p.getByLabel(/Working directory|工作目录/).fill(tmp);
        await p.locator("[data-nvim-editor] select").selectOption("clean");
      }
      await p.getByLabel(/Neovim executable|可执行文件/).fill(nvim);
    }
    const open = button(/^Reconnect$|^重新连接$/);
    const ready = async () => {
      await p.waitForFunction(
        () =>
          document.activeElement?.getAttribute("aria-label") ===
            "Neovim commands" && document.querySelector("canvas") !== null,
      );
    };
    if (testRecovery) await open.click();
    await ready();
    if (machine) {
      await t.waitFor(() =>
        assert.equal(readFileSync(join(tmp, "loaded"), "utf8"), "pi-nvim\n"),
      );
      const machineButton = p.locator("[data-nvim-status] [data-nvim-machine]");
      await machineButton.click();
      await button(/^Sync configuration$/).click();
      await p.getByText("init.lua", { exact: true }).waitFor();
      await button(/^Cancel$/).click();
      await ready();
      await p.keyboard.press("Control+Shift+u");
      await p.getByText("init.lua", { exact: true }).waitFor();
      await button(/^Cancel$/).click();
      await ready();
    }
    if (session) {
      const body = p
        .locator("[data-pane-body] [data-nvim-editor]")
        .locator("xpath=ancestor::*[@data-pane-body][1]");
      const area = p.locator("[data-nvim-editor]");
      assert.deepEqual(await area.boundingBox(), await body.boundingBox());
      const original = await area.locator("canvas").elementHandle();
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
    // Synthetic keydowns in one task cannot be separated by a redraw.
    await panel.locator("canvas").evaluate((el) => {
      for (const key of "：：")
        el.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
    });
    await panel.locator("textarea:focus").waitFor({ state: "attached" });
    await p.keyboard.type("wide");
    await panel.getByText(/Pi wide/).waitFor();
    await p.keyboard.press("Escape");
    await ready();
    await p.keyboard.type(":");
    await panel.locator("textarea:focus").waitFor({ state: "attached" });
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Input.imeSetComposition", {
      text: "：",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await cdp.send("Input.insertText", { text: "：" });
    await p.keyboard.type("check prompt delivery");
    await panel.getByText(/Pi check prompt delivery/).waitFor();
    await panel.locator("textarea:focus").waitFor({ state: "attached" });
    await p.keyboard.press("Enter");
    const notice = panel.locator("output:visible");
    await notice.waitFor();
    assert.match(
      await notice.innerText(),
      session ? /Sent to Pi/ : /inside a session/,
    );
    assert.equal(await panel.getAttribute("data-sharing"), "off");
    await p.keyboard.type(":set wildoptions=pum wildmode=full");
    await panel.getByText(/wildoptions=pum/).waitFor();
    await p.keyboard.press("Enter");
    await p.keyboard.type(":set nu");
    await p.keyboard.press("Tab");
    await panel.getByRole("listbox").waitFor();
    await p.keyboard.press("Escape");
    await panel.getByRole("listbox").waitFor({ state: "hidden" });
    await p.keyboard.press("Escape");
    await p.keyboard.type("ihello ");
    await bar.getByText("INSERT").waitFor();
    await bar.getByTitle(/Unsaved changes|未保存/).waitFor();
    await panel.locator("textarea:focus").waitFor({ state: "attached" });
    await cdp.send("Input.imeSetComposition", {
      text: "zhongwen",
      selectionStart: 8,
      selectionEnd: 8,
    });
    await cdp.send("Input.insertText", { text: "中文" });
    await p.keyboard.press("Escape");
    await ready();
    if (session) {
      // A bare RPC from an editor/plugin cannot send, even after a successful command.
      await p.keyboard.type(
        ":lua vim.rpcnotify(1, 'pinvim.editor.prompt', 'unsolicited')",
      );
      await p.keyboard.press("Enter");
      await panel.getByText(/Not sent\./).waitFor();
      await p.keyboard.type("0vl");
      await bar.getByText("VISUAL", { exact: true }).waitFor();
      await ready();
      await p.keyboard.type(":");
      await panel.locator("textarea:focus").waitFor({ state: "attached" });
      await p.keyboard.insertText("：explain selection");
      await panel.getByText(/Pi explain selection/).waitFor();
      await p.keyboard.press("Enter");
      await panel.getByText("Sent to Pi", { exact: true }).waitFor();
      assert.equal(await panel.getAttribute("data-sharing"), "off");
    }
    const canvas = panel.locator("canvas");
    const before = await canvas.boundingBox();
    await p.setViewportSize({ width: 1010, height: 640 });
    await t.waitFor(async () =>
      assert.notEqual((await canvas.boundingBox())?.width, before?.width),
    );
    await t.waitFor(async () => {
      const size = await panel.boundingBox();
      const grid = await canvas.boundingBox();
      assert.ok(
        grid &&
          size &&
          size.height > 400 &&
          Math.abs(size.y - grid.y) < 1 &&
          size.height - grid.height - (await bar.boundingBox())!.height < 22 &&
          size.width - grid.width < 12,
        JSON.stringify({ grid, size }),
      );
    });
    await button(/Editor settings|编辑器设置/).click();
    const toggle = p.getByLabel(/Pi Roam statusline|Pi Roam 原生状态栏/);
    // Drive actual Neovim mode changes without focusing the editor.
    await toggle.focus();
    await canvas.dispatchEvent("keydown", { key: "i" });
    await panel
      .locator('textarea[tabindex="0"]')
      .waitFor({ state: "attached" });
    assert.ok(await toggle.evaluate((el) => el === document.activeElement));
    await panel.locator("textarea").dispatchEvent("keydown", { key: "Escape" });
    await panel.locator('canvas[tabindex="0"]').waitFor({ state: "attached" });
    assert.ok(await toggle.evaluate((el) => el === document.activeElement));
    await toggle.uncheck();
    await bar.waitFor({ state: "hidden" });
    await toggle.check();
    await bar.waitFor();
    const badge = button(/Agent access:|Agent 访问权限:/);
    const access = p.getByRole("dialog", {
      name: /Agent access|Agent 访问权限/,
    });
    assert.equal(await access.count(), 0);
    const chipStyle = (el: Element) => {
      const s = getComputedStyle(el);
      return [
        s.fontSize,
        s.fontWeight,
        s.lineHeight,
        s.padding,
        s.borderRadius,
        s.borderWidth,
        s.height,
      ];
    };
    assert.deepEqual(
      await badge.evaluate(chipStyle),
      await bar.getByText("NORMAL").evaluate(chipStyle),
    );
    await badge.click();
    await access.waitFor();
    assert.equal(await toggle.count(), 0);
    if (session) {
      await access.getByTitle("Editor fixture").waitFor();
      const off = button(/^Sharing off$|^关闭共享$/);
      assert.equal(await off.getAttribute("aria-pressed"), "true");
      // A pane or WebView can restore focus between pointerdown and click.
      // Pressing a permission row must still wait for a complete click.
      const read = button(/^Read only$|^仅读取$/);
      await read.evaluate((el) =>
        el.addEventListener(
          "mousedown",
          () => {
            el.closest("[data-pane-body]")?.querySelector("canvas")?.focus();
          },
          { once: true },
        ),
      );
      await read.click();
      await access.waitFor({ state: "hidden" });
      assert.equal(await panel.getAttribute("data-sharing"), "read");
      await badge.click();
      await off.click();
      await access.waitFor({ state: "hidden" });
      assert.equal(await panel.getAttribute("data-sharing"), "off");
      await badge.click();
      await button(/Read and navigate|读取与导航/).click();
      await panel.locator("button", { hasText: /PI ↗/ }).waitFor();
      await p.evaluate(() =>
        (
          window as unknown as { switchEditorSession(): Promise<void> }
        ).switchEditorSession(),
      );
      await panel.waitFor({ state: "hidden" });
      await p.evaluate(() =>
        (
          window as unknown as { returnEditorSession(): void }
        ).returnEditorSession(),
      );
      await p.locator('[data-pane-tab^="thing:"]').first().click();
      await p.locator("[data-nvim-editor][data-ready=true]").waitFor();
      await t.waitFor(async () =>
        assert.equal(await panel.getAttribute("data-sharing"), "navigate"),
      );
    } else {
      await access.getByText(/Sharing requires|仅限会话/).waitFor();
      await p.keyboard.press("Escape");
    }
    await access.waitFor({ state: "hidden" });
    await button(/Editor settings|编辑器设置/).click();
    await p.getByLabel(/Match Pi Roam|跟随 Pi Roam/).uncheck();
    await p.getByLabel(/Match Pi Roam|跟随 Pi Roam/).check();
    await button(/Detach|断开/).click();
    await open.click();
    await ready();
    assert.equal(await panel.getAttribute("data-sharing"), "off");
    await p.keyboard.type("A!");
    await p.keyboard.press("Escape");
    if (session) {
      await badge.click();
      await button(/^Read only$|^仅读取$/).click();
      await access.waitFor({ state: "hidden" });
      assert.equal(await panel.getAttribute("data-sharing"), "read");
    }
    await p.reload();
    if (session) {
      await p.locator('[data-pane-tab^="thing:"]').first().click();
    }
    await p.locator("[data-nvim-editor][data-ready=true]").waitFor();
    await panel.locator("canvas").click({ position: { x: 8, y: 8 } });
    await ready();
    assert.equal(await panel.getAttribute("data-sharing"), "off");
    await p.keyboard.type(":q"); // Unsaved buffer: Neovim refuses, the tab stays.
    await p.keyboard.press("Enter");
    await p.keyboard.type(
      session ? `:saveas ${tmp}/check.txt` : ":saveas check.txt",
    );
    await p.keyboard.press("Enter");
    await t.waitFor(() =>
      assert.equal(
        readFileSync(join(tmp, "check.txt"), "utf8"),
        "hello 中文!\n",
      ),
    );
    // :q in a split must not close the Pi tab until the process really exits.
    await p.keyboard.type(":split");
    await p.keyboard.press("Enter");
    await p.keyboard.type(":q");
    await p.keyboard.press("Enter");
    await p.keyboard.type(":q");
    await panel.locator("textarea:focus").waitFor({ state: "attached" });
    await p.keyboard.press("Enter");
    await panel.waitFor({ state: "detached" });
    if (session)
      assert.equal(await p.locator('[data-pane-tab^="thing:"]').count(), 0);
    assert.deepEqual(errors, []);
  },
);
