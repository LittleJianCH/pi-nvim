import assert from "node:assert/strict";
import test from "node:test";
import { decodeRequest, invokeShared, type Grant } from "../src/access.ts";
import { parse } from "../src/protocol.ts";

test("owner messages cannot select a session; agent requests cannot set capabilities or arbitrary RPCs", () => {
  assert.deepEqual(
    parse('{"type":"sharing","mode":"read","session":"other"}'),
    { type: "sharing", mode: "read" },
  );
  assert.equal(parse('{"type":"sharing","mode":"write"}'), null);
  assert.deepEqual(decodeRequest({ tool: "context", lua: "quit" }, "read"), {
    tool: "context",
  });
  for (const tool of ["open", "jump", "highlight", "quickfix"])
    assert.throws(
      () => decodeRequest({ tool, mode: "navigate" }, "read"),
      /disabled/,
    );
  for (const args of [
    { tool: "exec" },
    { tool: "jump", line: 1.5 },
    { tool: "buffer", start: -1 },
    { tool: "quickfix", items: [{ text: "x\n", line: 1 }] },
  ])
    assert.throws(() => decodeRequest(args, "navigate"));
});

test("grants do not follow other sessions, disconnected owners or replacement sockets", async () => {
  let active = true,
    eligible = true,
    calls = 0;
  const grant: Grant = {
    workspace: "here",
    mode: "read",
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
