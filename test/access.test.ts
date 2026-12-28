import assert from "node:assert/strict";
import test from "node:test";
import { decodeRequest, invokeShared, type Grant } from "../src/access.ts";

test("agent requests cannot set capabilities or arbitrary RPCs", () => {
  assert.deepEqual(decodeRequest({ tool: "context", lua: "quit" }), {
    tool: "context",
  });
  for (const args of [
    { tool: "exec" },
    { tool: "jump", line: 1.5 },
    { tool: "buffer", start: -1 },
    { tool: "quickfix", items: [{ text: "x\n", line: 1 }] },
  ])
    assert.throws(() => decodeRequest(args));
});

test("grants do not follow other sessions, disconnected owners or replacement sockets", async () => {
  let active = true,
    eligible = true,
    calls = 0;
  const grant: Grant = {
    workspace: "here",
    active: () => active,
    invoke: async () => {
      calls++;
      return "private";
    },
  };
  const grants = new Map([["editor", grant]]);
  const read = (workspace = "here", tool = "selection") =>
    invokeShared(
      grants,
      "editor",
      workspace,
      JSON.stringify({ tool }),
      () => eligible,
    );
  assert.deepEqual(await read("other", "status"), { shared: false });
  await assert.rejects(read("other"), /not shared/);
  active = false;
  await assert.rejects(read(), /not shared/);
  assert.equal(calls, 0);
  active = true;
  assert.equal(await read(), "private");
  const pending = read();
  eligible = false;
  await assert.rejects(pending, /revoked/);
  eligible = true;
  const late = read();
  grants.set("editor", { ...grant });
  await assert.rejects(late, /revoked/);
});

test("Lua requests require bounded code and an active same-session grant", async () => {
  const request = JSON.stringify({ tool: "lua", code: "return 1" });
  assert.deepEqual(decodeRequest(JSON.parse(request)), JSON.parse(request));
  for (const code of [undefined, 1, "", "x".repeat(8193)])
    assert.throws(() => decodeRequest({ tool: "lua", code }));
  const grants = new Map<string, Grant>([
    [
      "editor",
      {
        workspace: "here",
        active: () => true,
        invoke: async () => 1,
      },
    ],
  ]);
  await assert.rejects(
    invokeShared(grants, "editor", "other", request, () => true),
  );
  await assert.rejects(
    invokeShared(grants, "editor", "here", request, () => false),
  );
});
