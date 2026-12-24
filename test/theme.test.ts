import assert from "node:assert/strict";
import test from "node:test";
import { adapt, type Palette } from "../src/theme.ts";

const dark: Palette = {
  bg: 0x111111,
  fg: 0xeeeeee,
  muted: 0x999999,
  accent: 0x66ccff,
  line: 0x202020,
  surface: 0x292929,
  selection: 0x173956,
};
const ui = (ui_name: string) => ({ kind: "ui", ui_name, hi_name: "NonText" });
const syntax = { kind: "syntax", hi_name: "CustomHighlight" };

test("UI identity wins over links and reverse video without changing native attributes", () => {
  const native = Object.freeze({
    background: 0xffffff,
    foreground: 0,
    reverse: true,
    bold: true,
  });
  for (const [name, foreground, background] of [
    ["LineNr", dark.muted, dark.bg],
    ["CursorLineNr", dark.accent, dark.line],
    ["StatusLine", dark.fg, dark.surface],
    ["StatusLineNC", dark.muted, dark.line],
  ] as const) {
    assert.deepEqual(adapt(native, [ui("Normal"), ui(name)], dark), {
      background,
      foreground,
      reverse: false,
      bold: true,
    });
  }
});

test("syntax and decorations survive line and selection fills; higher priority search wins", () => {
  const attr = {
    foreground: 0x99ff99,
    undercurl: true,
    special: 0xff0000,
    italic: true,
    background: 0x224422,
  };
  const info = [ui("CursorLine"), syntax];
  assert.deepEqual(adapt(attr, info, dark), { ...attr, background: dark.line });
  assert.deepEqual(adapt(attr, [...info, ui("Visual")], dark), {
    ...attr,
    background: dark.selection,
    reverse: false,
  });
  assert.deepEqual(adapt(attr, [...info, ui("Search")], dark), attr);
  assert.deepEqual(adapt(attr, [syntax], dark), attr);
});

test("tint only unreadable syntax when switching canvas brightness", () => {
  const green = { foreground: 0x99ff99 };
  const light = { ...dark, bg: 0xffffff, fg: 0x111111 };
  assert.deepEqual(adapt(green, [syntax], dark), green);
  const adjusted = adapt(green, [syntax], light).foreground!;
  assert.ok(adjusted < green.foreground);
  assert.ok(((adjusted >> 8) & 255) > (adjusted & 255));
  assert.ok(adapt({ foreground: 0 }, [syntax], dark).foreground! > 0x777777);
  assert.deepEqual(adapt({}, undefined, light), {});
  assert.deepEqual(adapt(green, [{ kind: "terminal" }], light), green);
});

test("Pi syntax inks distinguish Vim, Tree-sitter and LSP groups across themes", () => {
  const light = { ...dark, bg: 0xfcfcfc, fg: 0x111111 };
  for (const [name, ink] of [
    ["Statement", 0xf48475],
    ["@keyword.return.lua", 0xf48475],
    ["Function", 0x3490b6],
    ["@lsp.type.class.ts", 0x3490b6],
    ["luaString", 0xf4b349],
    ["Number", 0xf4b349],
    ["Comment", dark.muted],
  ] as const) {
    const layers = [{ kind: "syntax", hi_name: name }];
    assert.equal(adapt({}, layers, dark).foreground, ink);
    assert.ok(adapt({}, layers, light).foreground! < ink);
  }
  const layers = [{ kind: "syntax", hi_name: "String" }, ui("Visual")];
  assert.deepEqual(adapt({}, layers, dark), {
    foreground: 0xf4b349,
    background: dark.selection,
    reverse: false,
  });
  assert.deepEqual(adapt({}, [...layers, ui("Search")], dark), {});
});
