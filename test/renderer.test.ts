import assert from "node:assert/strict";
import test from "node:test";
import { Renderer } from "../src/renderer.ts";
import { OverlayState } from "../src/overlay-state.ts";

const flush = ["flush", []];

function fixture() {
  const view = { devicePixelRatio: 2 };
  const cursors: number[][] = [];
  const rects: [string, ...number[]][] = [];
  const glyphs: [string, string, string, ...number[]][] = [];
  const transforms: number[][] = [];
  const ctx = {
    canvas: {
      width: 0,
      height: 0,
      style: {},
      ownerDocument: { defaultView: view },
      getContext: (): unknown => ctx,
    },
    font: "",
    fillStyle: "",
    measureText: () => ({
      width: 8,
      fontBoundingBoxAscent: 12,
      fontBoundingBoxDescent: 4,
    }),
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    setTransform(...args: number[]) {
      transforms.push(args);
    },
    fillRect(...args: number[]) {
      rects.push([this.fillStyle, ...args]);
    },
    fillText(text: string, ...args: number[]) {
      glyphs.push([text, this.fillStyle, this.font, ...args]);
    },
  };
  const renderer = new Renderer(
    ctx.canvas as unknown as HTMLCanvasElement,
    (x, y) => cursors.push([x, y]),
  );
  renderer.configure("Menlo", 16, 20);
  const draw = (...events: unknown[]) => renderer.redraw(events);
  const text = () => glyphs.map(([s]) => s).join("");
  return {
    renderer,
    draw,
    view,
    cursors,
    canvas: ctx.canvas,
    rects,
    glyphs,
    transforms,
    text,
  };
}

test("flush commits grid dimensions and dirty rows only, accounting for device scale", () => {
  const { draw, view, canvas, glyphs, transforms, text, renderer } = fixture();
  draw(
    ["grid_resize", [1, 4, 2]],
    ["grid_line", [1, 0, 0, [["a", 0, 2], ["b"]]], [1, 1, 0, [["c", 0]]]],
  );
  assert.equal(canvas.width, 0);
  assert.equal(text(), "");
  draw(flush);
  assert.deepEqual(canvas.style, { width: "32px", height: "40px" });
  assert.deepEqual([canvas.width, canvas.height], [64, 80]);
  assert.deepEqual(transforms.at(-1), [2, 0, 0, 2, 0, 0]);
  assert.equal(text(), "aabc");
  glyphs.length = 0;
  draw(["grid_line", [1, 1, 1, [["d", 0]]]], flush, flush);
  assert.equal(text(), "cd");
  glyphs.length = 0;
  view.devicePixelRatio = 1.25;
  draw(flush);
  assert.equal(canvas.height, 50);
  assert.equal(text(), "aabcd");
  renderer.dispose();
  draw(["grid_resize", [1, 1, 1]], flush);
  assert.equal(canvas.height, 50);
});

test("partial scroll preserves surrounding cells, handles overlaps, and clears exposed cells", () => {
  const { draw, text, glyphs } = fixture();
  draw(
    ["grid_resize", [1, 3, 3]],
    ["grid_line", ...["a", "b", "c"].map((s, y) => [1, y, 0, [[s, 0, 3]]])],
    ["grid_scroll", [1, 0, 3, 1, 2, -1, 0]],
    flush,
  );
  assert.equal(text(), "aababcbc");
  glyphs.length = 0;
  draw(["grid_scroll", [1, 0, 3, 1, 2, 1, 0]], flush);
  assert.equal(text(), "aaabbbcc");
  glyphs.length = 0;
  draw(
    ["grid_scroll", [1, 0, 3, 0, 3, 0, -1]],
    ["grid_resize", [1, 2, 3]],
    flush,
  );
  assert.equal(text(), "abc");
  glyphs.length = 0;
  draw(["grid_clear", [1]], flush);
  assert.equal(text(), "");
});

test("wide and combined glyphs use protocol widths and inherited RGB attributes", () => {
  const { draw, glyphs, rects } = fixture();
  draw(
    ["default_colors_set", [0x123456, 0, 0xff]],
    [
      "hl_attr_define",
      [
        9,
        {
          background: 0xabcdef,
          reverse: true,
          bold: true,
          italic: true,
          underline: true,
        },
      ],
    ],
    ["grid_resize", [1, 4, 1]],
    ["grid_line", [1, 0, 0, [["界", 9], [""], ["e\u0301"], ["!", 0]]]],
    flush,
  );
  assert.deepEqual(glyphs, [
    ["界", "#abcdef", "italic bold 16px Menlo, monospace", 0, 14, 16],
    ["e\u0301", "#abcdef", "italic bold 16px Menlo, monospace", 16, 14, 8],
    ["!", "#123456", "16px Menlo, monospace", 24, 14, 8],
  ]);
  assert.deepEqual(rects[1], ["#123456", 0, 0, 24, 20]);
  assert.deepEqual(rects[2], ["#0000ff", 0, 18, 16, 1]);
});

test("cursor uses CSS coordinates, mode shapes, explicit colors and busy visibility", () => {
  const { draw, cursors, rects, glyphs } = fixture();
  draw(
    ["grid_resize", [1, 4, 2]],
    [
      "mode_info_set",
      [
        true,
        [
          { cursor_shape: "block" },
          { cursor_shape: "vertical", cell_percentage: 25, attr_id: 2 },
          { cursor_shape: "horizontal", cell_percentage: 30 },
        ],
      ],
    ],
    ["hl_attr_define", [2, { background: 0xaaff00 }]],
    ["grid_line", [1, 1, 1, [["字", 0], [""]]]],
    ["grid_cursor_goto", [1, 1, 1]],
    flush,
  );
  assert.deepEqual(cursors, [[8, 20]]);
  assert.deepEqual(rects.at(-1), ["#ffffff", 8, 20, 16, 20]);
  assert.equal(glyphs.at(-1)?.[1], "#000000");
  draw(["mode_change", ["insert", 1]], flush);
  assert.deepEqual(rects.at(-1), ["#aaff00", 8, 20, 2, 20]);
  draw(["mode_change", ["replace", 2]], flush);
  assert.deepEqual(rects.at(-1), ["#ffffff", 8, 34, 16, 6]);
  rects.length = 0;
  draw(["grid_cursor_goto", [1, 0, 3]], ["busy_start", []], flush);
  assert.deepEqual(rects, [
    ["#000000", 0, 20, 32, 20],
    ["#000000", 0, 0, 32, 20],
  ]);
  draw(["busy_stop", []], flush);
  assert.deepEqual(rects.at(-1), ["#ffffff", 24, 14, 8, 6]);
});

test("cached highlight styles invalidate on hl_attr_define and default_colors_set across redraw batches", () => {
  const { draw, glyphs } = fixture();
  draw(
    ["default_colors_set", [0x112233, 0x000000, 0]],
    ["hl_attr_define", [3, { foreground: 0x445566 }]],
    ["grid_resize", [1, 2, 1]],
    [
      "grid_line",
      [
        1,
        0,
        0,
        [
          ["a", 0],
          ["b", 3],
        ],
      ],
    ],
  );
  assert.equal(glyphs.length, 0);
  draw(flush);
  assert.deepEqual(
    glyphs.map(([, fg]) => fg),
    ["#112233", "#445566"],
  );
  glyphs.length = 0;
  draw(
    ["default_colors_set", [0xabcdef, 0x000000, 0]],
    ["hl_attr_define", [3, { foreground: 0x654321, bold: true }]],
    flush,
  );
  assert.deepEqual(
    glyphs.map(([, fg, font]) => [fg, font]),
    [
      ["#abcdef", "16px Menlo, monospace"],
      ["#654321", "bold 16px Menlo, monospace"],
    ],
  );
});

test("mode and command line expose only the last complete frame", () => {
  const { renderer } = fixture();
  const overlay = new OverlayState();
  const mode = (name: string) => ["mode_change", [name, 0]];
  const show = ["cmdline_show", [[[0, "echo"]], 4, ":", "", 0, 1]];
  const hide = ["cmdline_hide", [1]];
  function batch(...events: unknown[]) {
    const committed = renderer.redraw(events);
    overlay.redraw(events);
    assert.equal(committed, events.includes(flush));
    return [renderer.modeName, overlay.getSnapshot().commands.at(-1)?.text];
  }
  assert.deepEqual(batch(mode("insert")), ["normal", undefined]);
  assert.deepEqual(batch(flush), ["insert", undefined]);
  assert.deepEqual(
    batch(mode("normal"), flush, mode("visual"), flush, mode("cmdline_normal")),
    ["visual", undefined],
  );
  assert.deepEqual(batch(show), ["visual", undefined]);
  assert.deepEqual(batch(flush, hide), ["cmdline_normal", "echo"]);
  assert.deepEqual(batch(mode("normal")), ["cmdline_normal", "echo"]);
  assert.deepEqual(batch(flush), ["normal", undefined]);
});

test("cold start skips the default dark frame and paints only the completed theme", () => {
  const { renderer, draw, rects, text } = fixture();
  renderer.deferPaint(true);
  draw(
    ["grid_resize", [1, 2, 1]],
    ["default_colors_set", [0xffffff, 0, 0]],
    ["grid_line", [1, 0, 0, [["X", 0]]]],
    flush,
  );
  assert.equal(renderer.hasFrame("native"), true);
  assert.equal(renderer.hasFrame("light"), false);
  assert.equal(rects.length, 0);
  draw(
    ["default_colors_set", [0x242424, 0xfcfcfc, 0]],
    ["grid_line", [1, 0, 0, [["Y", 0]]]],
  );
  assert.equal(renderer.hasFrame("light"), false);
  draw(flush);
  assert.equal(renderer.hasFrame("light"), true);
  assert.equal(renderer.hasFrame("dark"), false);
  assert.equal(rects.length, 0);
  renderer.deferPaint(false);
  assert.equal(rects[0]?.[0], "#fcfcfc");
  assert.equal(text(), "Y");
});
