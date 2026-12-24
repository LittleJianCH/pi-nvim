import type { EditorStatus } from "./status.ts";
export type Sharing = "off" | "read" | "navigate";
export type Input =
  | { type: "keys"; keys: string }
  | { type: "paste"; text: string }
  | {
      type: "mouse";
      button: string;
      action: string;
      modifier: string;
      row: number;
      col: number;
    };
export type Request =
  | Input
  | { type: "focus" }
  | { type: "statusline"; enabled: boolean }
  | { type: "resize"; cols: number; rows: number };
export type Options = {
  machine?: string;
  label?: string;
  synced?: boolean;
  cwd: string;
  binary: string;
  clean: boolean;
};
export type PromptResult =
  | "promptSent"
  | "promptFailed"
  | "promptOutside"
  | "promptMismatch"
  | "promptBusy";
export type Frame =
  | { type: "promptResult"; result: PromptResult }
  | { type: "eligibility"; canShare: boolean }
  | { type: "statusline"; value: EditorStatus }
  | { type: "ready"; options: Options; canShare: boolean }
  | { type: "sharing"; mode: Sharing; conflict?: boolean }
  | { type: "redraw"; events: unknown[] }
  | { type: "end"; reason: string; cleanExit: boolean };
function within(value: unknown, max: number, min = 0): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}
// A client never selects RPC methods or raw argument arrays.
export function parse(
  input: string,
):
  | Request
  | { type: "promptEnter"; line: string }
  | { type: "sharing"; mode: Sharing }
  | { type: "park"; token: string }
  | { type: "restore"; token: string }
  | null {
  if (input.length > 1048576) return null;
  let m;
  try {
    m = JSON.parse(input);
  } catch {
    return null;
  }
  switch (m?.type) {
    case "park":
    case "restore":
      if (typeof m.token === "string" && /^[a-f0-9]{64}$/.test(m.token))
        return { type: m.type, token: m.token };
      break;
    case "sharing":
      if (m.mode === "off" || m.mode === "read" || m.mode === "navigate")
        return { type: "sharing", mode: m.mode };
      break;
    case "focus":
      return { type: "focus" };
    case "statusline":
      if (typeof m.enabled === "boolean")
        return { type: "statusline", enabled: m.enabled };
      break;
    case "promptEnter":
      if (typeof m.line === "string" && m.line.length <= 65536)
        return { type: "promptEnter", line: m.line };
      break;
    case "keys":
      if (typeof m.keys === "string" && m.keys.length <= 65536)
        return { type: "keys", keys: m.keys };
      break;
    case "paste":
      if (typeof m.text === "string") return { type: "paste", text: m.text };
      break;
    case "resize":
      if (within(m.cols, 600, 12) && within(m.rows, 300, 3))
        return { type: "resize", cols: m.cols, rows: m.rows };
      break;
    case "mouse":
      if (
        within(m.row, 299) &&
        within(m.col, 599) &&
        typeof m.modifier === "string" &&
        /^(?:[SCAMD]-?){0,4}$/.test(m.modifier) &&
        (m.button === "wheel"
          ? ["up", "down", "left", "right"].includes(m.action)
          : ["left", "right", "middle"].includes(m.button) &&
            ["press", "drag", "release"].includes(m.action))
      )
        return {
          type: "mouse",
          button: m.button,
          action: m.action,
          modifier: m.modifier,
          row: m.row,
          col: m.col,
        };
  }
  return null;
}
