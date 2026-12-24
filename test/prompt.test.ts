import assert from "node:assert/strict";
import test from "node:test";
import { promptIntent, promptText } from "../src/prompt.ts";
import { parse } from "../src/protocol.ts";

test("only a matching visible Pi command may submit text", () => {
  for (const line of [
    "Pi",
    "Pi   ",
    "Pick a",
    "!Pi send",
    "1,2Pi send",
    "Pi send\nmore",
  ])
    assert.equal(promptIntent(line), undefined);
  assert.equal(
    promptText("Pi 你好 | test", ["你好 | test", null]),
    "你好 | test",
  );
  assert.equal(promptText("Pi hello", ["something else"]), undefined);
  const huge = "中".repeat(6000);
  assert.equal(promptText(`Pi ${huge}`, [huge]), undefined);
  assert.equal(parse(JSON.stringify({ type: "promptEnter", line: 42 })), null);
});

test("selection attachments require explicit Visual intent and bounded metadata", () => {
  const region = { start: 1, end: 2, file: "example.ts", text: "中文\nnext" };
  const line = "'<,'>Pi explain";
  assert.equal(
    promptText(line, ["explain", region]),
    "explain\n\nexample.ts:1-2\n> 中文\n> next",
  );
  assert.equal(promptText("Pi explain", ["explain", region]), undefined);
  assert.equal(promptText(line, ["explain", null]), undefined);
  for (const bad of [
    { end: 501 },
    { start: 0 },
    { text: "中".repeat(22000) },
    { file: "name\nmore" },
  ])
    assert.equal(
      promptText(line, ["explain", { ...region, ...bad }]),
      undefined,
    );
});
