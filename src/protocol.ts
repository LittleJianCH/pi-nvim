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
  | { type: "theme"; mode: "light" | "dark" | "native" }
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
export const PROTOCOL_LIMITS = {
  maxFrameChars: 1048576,
  maxKeysChars: 65536,
  maxPromptLineChars: 65536,
  minCols: 12,
  maxCols: 600,
  minRows: 3,
  maxRows: 300,
} as const;

export type ClientMessage =
  | Request
  | { type: "promptEnter"; line: string }
  | { type: "sharing"; mode: Sharing }
  | { type: "park"; token: string }
  | { type: "restore"; token: string };

function within(value: unknown, max: number, min = 0): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}
// A client never selects RPC methods or raw argument arrays.
export function parse(input: string): ClientMessage | null {
  if (input.length > PROTOCOL_LIMITS.maxFrameChars) return null;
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
    case "theme":
      if (m.mode === "light" || m.mode === "dark" || m.mode === "native")
        return { type: "theme", mode: m.mode };
      break;
    case "focus":
      return { type: "focus" };
    case "statusline":
      if (typeof m.enabled === "boolean")
        return { type: "statusline", enabled: m.enabled };
      break;
    case "promptEnter":
      if (
        typeof m.line === "string" &&
        m.line.length <= PROTOCOL_LIMITS.maxPromptLineChars
      )
        return { type: "promptEnter", line: m.line };
      break;
    case "keys":
      if (
        typeof m.keys === "string" &&
        m.keys.length <= PROTOCOL_LIMITS.maxKeysChars
      )
        return { type: "keys", keys: m.keys };
      break;
    case "paste":
      if (typeof m.text === "string") return { type: "paste", text: m.text };
      break;
    case "resize":
      if (
        within(m.cols, PROTOCOL_LIMITS.maxCols, PROTOCOL_LIMITS.minCols) &&
        within(m.rows, PROTOCOL_LIMITS.maxRows, PROTOCOL_LIMITS.minRows)
      )
        return { type: "resize", cols: m.cols, rows: m.rows };
      break;
    case "mouse":
      if (
        within(m.row, PROTOCOL_LIMITS.maxRows - 1) &&
        within(m.col, PROTOCOL_LIMITS.maxCols - 1) &&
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
