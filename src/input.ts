import type { Input } from "./protocol.ts";

const special = new Map(
  Object.entries({
    Escape: "Esc",
    Backspace: "BS",
    Delete: "Del",
    Enter: "CR",
    Tab: "Tab",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    ArrowUp: "Up",
    ArrowDown: "Down",
    PageUp: "PageUp",
    PageDown: "PageDown",
    Home: "Home",
    End: "End",
    Insert: "Insert",
  }),
);

function modifiers(e: KeyboardEvent | MouseEvent, shift = e.shiftKey) {
  return (e.ctrlKey ? "C-" : "") + (shift ? "S-" : "") + (e.altKey ? "A-" : "");
}

// Leave printable text to the textarea: keydown doesn't know the result of a
// dead key, an IME conversion, or even some Option/AltGraph combinations.
function keyNotation(e: KeyboardEvent): string | undefined {
  const key = e.key;
  if (e.metaKey || e.getModifierState("AltGraph")) return;
  // Ctrl-V belongs to Vim (visual block / quote next); allow native paste via
  // Cmd-V, Ctrl-Shift-V, Shift-Insert, and the clipboard menu.
  if (
    e.shiftKey &&
    !e.altKey &&
    (e.ctrlKey ? key.toLowerCase() === "v" : key === "Insert")
  )
    return;
  const name =
    special.get(key) ?? (/^F(?:[1-9]|1\d|2[0-4])$/.test(key) ? key : undefined);
  if (name) return `<${modifiers(e)}${name}>`;
  if (key === " " && e.shiftKey) return `<${modifiers(e)}Space>`;
  if (!(e.ctrlKey || e.altKey) || !/^[ -~]$/.test(key)) return;
  // Shift is already reflected in punctuation (e.g. Ctrl-Shift-6 -> Ctrl-^).
  const base = key === "<" ? "lt" : key === " " ? "Space" : key.toLowerCase();
  return `<${modifiers(e, e.shiftKey && /[A-Z]/i.test(key))}${base}>`;
}

// Prefer the active keyboard layout. Some IMEs expose only a physical code
// (key="Process"), in which case use the corresponding US command key.
function commandCharacter(e: KeyboardEvent): string | undefined {
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  // Normalize Chinese punctuation only on the command surface, never in text.
  if (
    e.key === "：" ||
    (e.keyCode === 229 && e.code === "Semicolon" && e.shiftKey)
  )
    return ":";
  if (/^[ -~]$/.test(e.key)) return e.key;
  if (e.key !== "Process" && e.key !== "Unidentified" && e.keyCode !== 229)
    return Array.from(e.key).length === 1 ? e.key : undefined;
  if (/^Key[A-Z]$/.test(e.code)) {
    const letter = e.code.slice(3);
    return e.shiftKey ? letter : letter.toLowerCase();
  }
  if (/^Digit[0-9]$/.test(e.code))
    return e.shiftKey ? ")!@#$%^&*("[Number(e.code[5])] : e.code[5];
  return punctuation.get(e.code)?.[e.shiftKey ? 1 : 0];
}
const punctuation = new Map(
  Object.entries({
    Space: "  ",
    Semicolon: ";:",
    Slash: "/?",
    Comma: ",<",
    Period: ".>",
    Minus: "-_",
    Equal: "=+",
    BracketLeft: "[{",
    BracketRight: "]}",
    Backslash: "\\|",
    Quote: "'\"",
    Backquote: "`~",
  }),
);

export function bindInput(
  host: HTMLElement,
  textarea: HTMLTextAreaElement,
  canvas: HTMLCanvasElement,
  cell: () => [number, number],
  send: (msg: Input) => void,
): () => void {
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let composing = false;
  function text(value: string) {
    if (value) send({ type: "keys", keys: value.replaceAll("<", "<lt>") });
  }
  const surfaces: HTMLElement[] = [textarea, canvas];
  for (const surface of surfaces) {
    surface.addEventListener(
      "keydown",
      (e) => {
        if (e.defaultPrevented) return;
        if (
          surface === textarea &&
          (composing || e.isComposing || e.keyCode === 229)
        ) {
          e.stopPropagation();
          return;
        }
        const keys = keyNotation(e);
        if (keys) {
          e.preventDefault();
          e.stopPropagation();
          send({ type: "keys", keys });
        } else if (!e.metaKey && !e.ctrlKey) {
          e.stopPropagation();
          if (surface === canvas) {
            const char = commandCharacter(e);
            if (char) {
              e.preventDefault();
              text(char);
            }
          }
        }
      },
      options,
    );
    surface.addEventListener(
      "paste",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        const value = e.clipboardData?.getData("text/plain");
        if (value) send({ type: "paste", text: value });
      },
      options,
    );
  }
  textarea.addEventListener(
    "compositionstart",
    () => {
      composing = true;
    },
    options,
  );
  textarea.addEventListener(
    "compositionend",
    (e) => {
      composing = false;
      textarea.value = "";
      text(e.data);
    },
    options,
  );
  textarea.addEventListener(
    "input",
    (e) => {
      if (composing || e.isComposing) return;
      // Some engines dispatch the final composition input *after* compositionend.
      if (
        e.inputType !== "insertCompositionText" &&
        e.inputType !== "insertFromComposition"
      ) {
        text(textarea.value);
      }
      textarea.value = "";
    },
    options,
  );
  function position(e: MouseEvent) {
    const [w, h] = cell();
    const rect = host.getBoundingClientRect();
    // Pointer capture keeps drag events coming even outside the grid.
    const index = (offset: number, size: number, extent: number) =>
      Math.max(
        0,
        Math.min(Math.floor(offset / size), Math.floor(extent / size) - 1),
      );
    return {
      row: index(e.clientY - rect.top, h, rect.height),
      col: index(e.clientX - rect.left, w, rect.width),
    };
  }
  type Point = ReturnType<typeof position>;
  let drag: { id: number; button: string; point: Point } | undefined;
  host.addEventListener(
    "pointerdown",
    (e) => {
      const button = ["left", "middle", "right"][e.button];
      if (drag || !button) return;
      e.preventDefault();
      (canvas.tabIndex === 0 ? canvas : textarea).focus({
        preventScroll: true,
      });
      host.setPointerCapture(e.pointerId);
      const point = position(e);
      drag = { id: e.pointerId, button, point };
      send({
        type: "mouse",
        button,
        action: "press",
        modifier: modifiers(e),
        ...point,
      });
    },
    options,
  );
  host.addEventListener(
    "pointermove",
    (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const point = position(e);
      if (point.row === drag.point.row && point.col === drag.point.col) return;
      drag.point = point;
      send({
        type: "mouse",
        button: drag.button,
        action: "drag",
        modifier: modifiers(e),
        ...point,
      });
    },
    options,
  );
  function release(e: PointerEvent) {
    if (!drag || drag.id !== e.pointerId) return;
    const point = e.type === "pointerup" ? position(e) : drag.point;
    send({
      type: "mouse",
      button: drag.button,
      action: "release",
      modifier: modifiers(e),
      ...point,
    });
    drag = undefined;
  }
  host.addEventListener("pointerup", release, options);
  host.addEventListener("pointercancel", release, options);
  host.addEventListener("lostpointercapture", release, options);
  host.addEventListener("contextmenu", (e) => e.preventDefault(), options);
  host.addEventListener("auxclick", (e) => e.preventDefault(), options);

  // One Neovim wheel notch normally scrolls 3 rows or 6 columns. Accumulate
  // fractional trackpad movement instead of sending a notch per pixel event.
  let remainder = 0;
  let horizontal = false;
  host.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey) return; // browser pinch zoom
      e.preventDefault();
      e.stopPropagation();
      const mode = e.deltaMode;
      const x = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      const delta = x ? e.deltaX : e.deltaY;
      const [w, h] = cell();
      const unit = x ? 6 : 3;
      const step =
        mode === 2
          ? delta * 5
          : delta / (mode === 1 ? unit : unit * (x ? w : h));
      if (horizontal !== x || remainder * step < 0) remainder = 0;
      horizontal = x;
      remainder += step;
      const count = Math.trunc(remainder);
      if (!count) return;
      remainder -= count;
      const action = x
        ? count > 0
          ? "right"
          : "left"
        : count > 0
          ? "down"
          : "up";
      const point = position(e);
      for (let i = 0; i < Math.min(10, Math.abs(count)); i++) {
        send({
          type: "mouse",
          button: "wheel",
          action,
          modifier: modifiers(e),
          ...point,
        });
      }
    },
    { ...options, passive: false },
  );
  return () => {
    controller.abort();
    if (drag && host.hasPointerCapture(drag.id))
      host.releasePointerCapture(drag.id);
  };
}
