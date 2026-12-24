import assert from "node:assert/strict";
import test from "node:test";
import { bindInput } from "../src/input.ts";
import type { Input } from "../src/protocol.ts";

function fixture() {
  const messages: Input[] = [];
  let captured: number | undefined;
  const host = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({
      left: 10,
      top: 20,
      width: 200,
      height: 100,
    }),
    setPointerCapture: (id: number) => {
      captured = id;
    },
    hasPointerCapture: (id: number) => captured === id,
    releasePointerCapture: () => {
      captured = undefined;
    },
  });
  const area = Object.assign(new EventTarget(), {
    value: "",
    focused: false,
    focus() {
      this.focused = true;
    },
  });
  const canvas = Object.assign(new EventTarget(), { tabIndex: -1 });
  const dispose = bindInput(
    host as unknown as HTMLElement,
    area as unknown as HTMLTextAreaElement,
    canvas as unknown as HTMLCanvasElement,
    () => [10, 20],
    (m) => messages.push(m),
  );
  function emit(type: string, fields: object = {}) {
    const target = /^(pointer|wheel|lostpointer)/.test(type)
      ? host
      : canvas.tabIndex === 0
        ? canvas
        : area;
    const e = Object.assign(
      new Event(type, { cancelable: true }),
      {
        getModifierState: () => false,
        pointerId: 1,
        clientX: 35,
        clientY: 49,
        button: 0,
        deltaMode: 0,
        deltaX: 0,
        deltaY: 0,
      },
      fields,
    );
    target.dispatchEvent(e);
    return e.defaultPrevented;
  }
  return { messages, area, host, canvas, emit, dispose };
}

test("Vim shortcuts and literal text use distinct paths", () => {
  const { messages, area, emit } = fixture();
  assert.ok(emit("keydown", { key: "Escape" }));
  emit("keydown", { key: "ArrowUp", shiftKey: true });
  emit("keydown", { key: "w", ctrlKey: true });
  emit("keydown", { key: "v", ctrlKey: true });
  emit("keydown", { key: "x", altKey: true });
  assert.equal(emit("keydown", { key: "Dead" }), false);
  assert.equal(emit("keydown", { key: "é" }), false);
  area.value = "é<Esc>👋";
  emit("input", { inputType: "insertText" });
  assert.equal(area.value, "");
  assert.deepEqual(
    messages,
    ["<Esc>", "<S-Up>", "<C-w>", "<C-v>", "<A-x>", "é<lt>Esc>👋"].map(
      (keys) => ({ type: "keys", keys }),
    ),
  );
});

test("canvas delivers commands without waiting for IME text events", () => {
  const { messages, canvas, emit } = fixture();
  canvas.tabIndex = 0;
  assert.ok(emit("keydown", { key: "j", code: "KeyY" }));
  const ime = { key: "Process", keyCode: 229 };
  assert.ok(emit("keydown", { ...ime, code: "KeyD" }));
  assert.ok(emit("keydown", { ...ime, code: "KeyG", shiftKey: true }));
  assert.ok(emit("keydown", { ...ime, code: "Semicolon", shiftKey: true }));
  assert.ok(emit("keydown", { key: "<", shiftKey: true }));
  assert.ok(emit("keydown", { key: "v", ctrlKey: true }));
  assert.equal(emit("keydown", { key: "v", metaKey: true }), false);
  assert.equal(emit("keydown", { key: "Dead" }), false);
  assert.deepEqual(
    messages,
    ["j", "d", "G", ":", "<lt>", "<C-v>"].map((keys) => ({
      type: "keys",
      keys,
    })),
  );
});

test("Chinese colon opens commands but stays full-width in text", () => {
  const { messages, canvas, area, emit } = fixture();
  canvas.tabIndex = 0;
  assert.ok(emit("keydown", { key: "：" }));
  assert.ok(
    emit("keydown", {
      key: ";",
      code: "Semicolon",
      shiftKey: true,
      keyCode: 229,
    }),
  );
  assert.ok(emit("keydown", { key: ";", code: "Semicolon" }));
  canvas.tabIndex = -1;
  emit("compositionstart");
  emit("compositionend", { data: "：" });
  assert.equal(area.value, "");
  assert.deepEqual(
    messages,
    [":", ":", ";", "："].map((keys) => ({ type: "keys", keys })),
  );
});

test("IME preedit and candidate selection stay local; only the commit reaches Vim", () => {
  const { messages, area, emit } = fixture();
  emit("keydown", { key: "Enter", keyCode: 229 });
  emit("compositionstart");
  area.value = "ni";
  emit("input", { isComposing: true });
  assert.equal(area.value, "ni");
  assert.equal(emit("keydown", { key: "Enter" }), false);
  emit("compositionend", { data: "你<" });
  area.value = "你<";
  emit("input", { inputType: "insertFromComposition" });
  emit("compositionstart");
  emit("compositionend", { data: "" });
  assert.deepEqual(messages, [{ type: "keys", keys: "你<lt>" }]);
  assert.equal(area.value, "");
});

test("native clipboard paste sends literal multiline data", () => {
  const { emit, messages } = fixture();
  assert.equal(emit("keydown", { key: "v", metaKey: true }), false);
  assert.equal(
    emit("keydown", { key: "V", shiftKey: true, ctrlKey: true }),
    false,
  );
  const text = "<Esc>\r\n世界";
  assert.ok(
    emit("paste", {
      clipboardData: {
        getData: (mime: string) => (mime === "text/plain" ? text : ""),
      },
    }),
  );
  assert.deepEqual(messages, [{ type: "paste", text }]);
});

test("drag captures the active pointer, deduplicates cells and clamps outside release", () => {
  const { emit, area, host, messages } = fixture();
  assert.ok(emit("pointerdown", { ctrlKey: true }));
  assert.ok(area.focused && host.hasPointerCapture(1));
  emit("pointermove", { clientX: 36 });
  emit("pointermove", { pointerId: 2, clientX: 100 });
  emit("pointermove", { clientX: 40 });
  emit("pointerup", { clientX: 0, clientY: 200 });
  emit("lostpointercapture");
  assert.deepEqual(messages, [
    {
      type: "mouse",
      button: "left",
      action: "press",
      modifier: "C-",
      row: 1,
      col: 2,
    },
    {
      type: "mouse",
      button: "left",
      action: "drag",
      modifier: "",
      row: 1,
      col: 3,
    },
    {
      type: "mouse",
      button: "left",
      action: "release",
      modifier: "",
      row: 4,
      col: 0,
    },
  ]);
});

test("wheel accumulates pixels, respects line units, and disposal removes listeners", () => {
  const { emit, messages, dispose } = fixture();
  assert.ok(emit("wheel", { deltaY: 45 }));
  assert.equal(messages.length, 0);
  emit("wheel", { deltaY: 15 });
  emit("wheel", { deltaMode: 1, deltaX: -6 });
  dispose();
  assert.equal(emit("wheel", { deltaY: 120 }), false);
  assert.equal(emit("keydown", { key: "Escape" }), false);
  assert.deepEqual(
    messages,
    ["down", "left"].map((action) => ({
      type: "mouse",
      button: "wheel",
      action,
      modifier: "",
      row: 1,
      col: 2,
    })),
  );
});
