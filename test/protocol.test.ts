import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "../src/protocol.ts";

test("only editor input is forwarded; dimensions and message sizes are bounded", () => {
  for (const bad of [
    "{",
    "null",
    '[0,1,"nvim_command",[]]',
    '{"type":"keys","keys":3}',
    JSON.stringify({ type: "resize", cols: 100000, rows: 30 }),
    JSON.stringify({ type: "paste", text: "a".repeat(1048576) }),
    JSON.stringify({
      type: "mouse",
      button: "wheel",
      action: "press",
      modifier: "",
      row: 0,
      col: 0,
    }),
  ])
    assert.equal(parse(bad), null);
  assert.deepEqual(parse('{"type":"keys","keys":"<Esc>","other":42}'), {
    type: "keys",
    keys: "<Esc>",
  });
  const mouse = {
    type: "mouse",
    button: "left",
    action: "drag",
    modifier: "C-S-",
    row: 0,
    col: 7,
  };
  assert.deepEqual(parse(JSON.stringify(mouse)), mouse);
});

test("view restoration accepts only an opaque token, never a permission or session override", () => {
  const token = "a".repeat(64);
  for (const type of ["park", "restore"]) {
    assert.deepEqual(
      parse(
        JSON.stringify({ type, token, mode: "navigate", session: "other" }),
      ),
      { type, token },
    );
    assert.equal(parse(JSON.stringify({ type, token: "bad" })), null);
  }
});
