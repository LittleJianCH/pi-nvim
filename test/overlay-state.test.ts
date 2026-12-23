import assert from "node:assert/strict";
import test from "node:test";
import { OverlayState, byteIndex, menuWindow } from "../src/overlay-state.ts";
const flush = ["flush", []];

test("only overlay changes publish on flush, including across redraw batches", () => {
  const state = new OverlayState();
  let notifications = 0;
  const unsubscribe = state.subscribe(() => notifications++);
  state.redraw([
    ["grid_resize", [1, 80, 24]],
    flush,
    [
      "cmdline_show",
      [
        [
          [1, "你"],
          [0, "😀x"],
        ],
        7,
        "/",
        false,
        0,
        1,
      ],
    ],
  ]);
  assert.equal(notifications, 0);
  assert.deepEqual(state.getSnapshot().commands, []);
  state.redraw([flush]);
  const old = state.getSnapshot().commands[0]!;
  assert.equal(notifications, 1);
  assert.equal(old.prefix, "/");
  assert.equal(old.text.slice(0, byteIndex(old.text, old.pos)), "你😀");
  unsubscribe();
  state.redraw([["cmdline_pos", [3, 1]], flush]);
  assert.equal(notifications, 1);
  assert.equal(old.pos, 7);
  assert.equal(byteIndex(old.text, state.getSnapshot().commands[0]!.pos), 1);
});

test("nested commands restore the outer prompt and block context", () => {
  const state = new OverlayState();
  const outer = [[[0, "echo"]], 1, ":", "", 2, 1];
  state.redraw([
    ["cmdline_block_show", [[[[0, ":function F()"]]]]],
    ["cmdline_block_append", [[[0, ":let x=1"]]]],
    ["cmdline_show", outer],
    ["cmdline_special_char", ['"', true, 1]],
    ["cmdline_show", [[[0, "x"]], 1, "=", false, 0, 2]],
    flush,
  ]);
  assert.deepEqual(state.getSnapshot().block, [":function F()", ":let x=1"]);
  assert.equal(state.getSnapshot().commands.at(-1)?.prefix, "=");
  state.redraw([["cmdline_hide", [2, true]], flush]);
  assert.deepEqual(state.getSnapshot().commands, [
    {
      level: 1,
      text: "echo",
      prefix: ":  ",
      pos: 1,
      special: { char: '"', shift: true },
    },
  ]);
  state.redraw([["cmdline_show", outer], flush]);
  assert.equal(state.getSnapshot().commands[0]?.special, undefined);
  state.redraw([["cmdline_hide", [1]], ["cmdline_block_hide", []], flush]);
  assert.deepEqual(state.getSnapshot(), {
    commands: [],
    block: [],
    popup: null,
  });
});

test("popup selection stays visible in a clipped window above or below", () => {
  const state = new OverlayState();
  const items = Array.from({ length: 100 }, (_, i) => [
    String(i),
    "v",
    "local",
    "",
  ]);
  state.redraw([["popupmenu_show", [items, -1, 0, 4, -1]], flush]);
  const initial = state.getSnapshot().popup!;
  assert.equal(initial.grid, -1);
  assert.equal(initial.col, 4);
  assert.deepEqual(menuWindow(initial, 72, 240, 24), {
    start: 0,
    visible: 10,
    up: false,
  });
  state.redraw([["popupmenu_select", [50], [99]], flush]);
  assert.equal(initial.selected, -1);
  assert.deepEqual(menuWindow(state.getSnapshot().popup!, 72, 12, 24), {
    start: 97,
    visible: 3,
    up: true,
  });
  state.redraw([["popupmenu_hide", []], flush]);
  assert.equal(state.getSnapshot().popup, null);
});
