import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  BACKGROUND_CONTEXT as context,
  Workspace,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import {
  owner,
  TEST_MODEL_PROVIDER,
  testHarness,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
  fauxAssistantMessage,
  fauxToolCall,
  fauxText,
} from "@earendil-works/pi-roam/v1/worker";
import { Editor } from "../contract.ts";

const source = new URL("../", import.meta.url);
const list = "return await tools.pinvim__editor__editor__editors({})";
const inspect = (id: string) =>
  `return await tools.pinvim__editor__editor__context({editor:"${id}"})`;

async function session(t: TestContext, mode: "real" | "echo" | "selection") {
  // Pi rejects overlapping plugins: the npm installation puts Pi's own
  // built-ins under this checkout. Stage only the plugin and its runtime deps.
  const root = mkdtempSync(join(tmpdir(), "pinvim-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of [
    ...readdirSync(source).filter((name) => /\.(tsx?|json|css|md)$/.test(name)),
    "src",
    "node_modules/@msgpack",
  ]) {
    cpSync(new URL(path, source), join(root, path), { recursive: true });
  }
  if (mode !== "real") {
    // Stand in only for an owner sharing a live read-only UI. Leave the
    // server's caller checks, grant validation and request dispatch intact.
    const path = join(root, "server.ts");
    const code = readFileSync(path, "utf8");
    const anchor = "const signIns = self.get(SignIns, {});";
    assert.ok(code.includes(anchor), "Update the staged grant fixture");
    writeFileSync(
      path,
      `import { Engine } from "./src/engine.ts";\n${code.replace(
        anchor,
        `${anchor}
      if (caller.kind === "agent") grants.set(thing, {
        workspace, mode: "read", active: () => true,
        invoke: ${
          mode === "echo"
            ? "async args => ({thing,args})"
            : `async args=>{
          const engine=new Engine({cwd:${JSON.stringify(root)},binary:${JSON.stringify(process.env.NVIM_BIN || "nvim")},clean:true},()=>{});
          try{
            await engine.attach(80,24,()=>{});
            engine.input({type:'keys', keys:'i未保存的文本<Esc>0v2l'});
            for(let i=0;i<50;i++){
              if((await engine.bridge({tool:'context'})).mode==='v')break;
              await new Promise(resolve=>setTimeout(resolve,10));
            }
            return await engine.bridge(args);
          }finally{engine.dispose()}
        }`
        }
      });`,
      )}`,
    );
  }
  const server = await testServer(
    { plugins: [root, TEST_MODEL_PROVIDER] },
    context,
  );
  const h = await testHarness(server, { plugins: [root] }, context).catch(
    async (error) => {
      await server.close(context);
      throw error;
    },
  );
  t.after(async () => {
    try {
      await h.close(context);
    } finally {
      await server.close(context);
    }
    assert.deepEqual(h.errors, []);
    assert.deepEqual(server.errors, []);
  });
  const principal = await owner(server, context);
  const workspace = h.workspace;
  const make = (name: string) =>
    server.host.root(
      async (ctx) => {
        const here = withTicks(await ctx.get(Workspace, { workspace }), "make");
        assert.ok(here);
        return (
          await here.makeThing({ kind: Editor.name, name, input: {} }, ctx)
        ).thing;
      },
      context,
      { principal },
    );
  const viewer = () =>
    server.host.root(
      async (ctx) => {
        const here = await ctx.get(Workspace, { workspace });
        await here.setRole!(
          { party: { kind: "agent", session: h.session }, role: "viewer" },
          ctx,
        );
      },
      context,
      { principal },
    );
  // The real agent makes a code-mode call and receives the result; only the
  // model's two replies are scripted. No provider credentials or network API.
  const script = async (code: string, isError = false) => {
    h.respond([
      fauxAssistantMessage([fauxToolCall("codemode", { code })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxText("Done.")]),
    ]);
    assert.equal((await h.ask("Inspect Neovim.", context)).status, "done");
    const result = h.results().at(-1);
    assert.ok(result);
    assert.equal(result.tool, "codemode");
    assert.equal(result.isError, isError, result.text);
    return result.text;
  };
  const answer = async (code: string) => {
    const output = await script(code);
    return JSON.parse(output.slice(output.indexOf("{")));
  };
  return { h, make, viewer, script, answer };
}

test(
  "An unshared editor is private even to the session worker with the agent tick",
  { timeout: 60000 },
  async (t) => {
    const { h, make, script, answer } = await session(t, "real");
    const thing = await make("Private buffer");
    await h.host.root(async (ctx) => {
      const editor = await ctx.get(Editor.contract, {
        workspace: h.workspace,
        thing,
      });
      assert.equal(withTicks(editor, "use"), undefined);
      assert.equal(withTicks(editor, "remote"), undefined);
      const agent = withTicks(editor, "agent");
      assert.ok(agent);
      await assert.rejects(
        agent.bridge({ request: JSON.stringify({ tool: "context" }) }, ctx),
        { code: "forbidden" },
      );
    }, context);
    assert.deepEqual(await answer(list), { editors: [] });
    assert.match(
      await script(inspect(thing), true),
      /No matching Neovim editor shared/,
    );
  },
);

test(
  "Real worker registers tools, resolves shared editors and loses access as Viewer",
  { timeout: 60000 },
  async (t) => {
    const { make, viewer, script, answer } = await session(t, "echo");
    const editor = await make("Notes");
    const docs = await script('return await api("pinvim__editor__editor")');
    for (const name of [
      "editors",
      "context",
      "selection",
      "buffers",
      "diagnostics",
      "diff",
      "buffer",
      "jump",
      "highlight",
      "open",
      "quickfix",
    ]) {
      assert.ok(docs.includes(`tools.pinvim__editor__editor__${name}(`), name);
    }
    assert.deepEqual(await answer(list), {
      editors: [{ editor, name: "Notes" }],
    });
    const implicit = "return await tools.pinvim__editor__editor__context({})";
    assert.deepEqual(await answer(implicit), {
      thing: editor,
      args: { tool: "context" },
    });
    assert.match(
      await script(
        "return await tools.pinvim__editor__editor__jump({line:1})",
        true,
      ),
      /Navigation is disabled/,
    );
    const second = await make("Code");
    assert.match(await script(implicit, true), /Multiple shared editors/);
    assert.deepEqual(
      await answer(
        `return await tools.pinvim__editor__editor__buffer({editor:"${second}",start:2,end:4})`,
      ),
      { thing: second, args: { tool: "buffer", start: 2, end: 4 } },
    );
    await viewer();
    assert.deepEqual(await answer(list), { editors: [] });
    assert.match(
      await script(inspect(second), true),
      /No matching Neovim editor shared/,
    );
  },
);

test(
  "Session worker reads an unsaved multibyte Visual selection from Neovim",
  {
    timeout: 60000,
    skip: !process.env.NVIM_BIN && !!spawnSync("nvim", ["--version"]).error,
  },
  async (t) => {
    const { make, answer } = await session(t, "selection");
    await make("Unsaved");
    assert.deepEqual(
      await answer("return await tools.pinvim__editor__editor__selection({})"),
      { start: 1, end: 1, mode: "v", text: "未保存" },
    );
  },
);
