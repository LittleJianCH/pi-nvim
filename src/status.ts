/** Metadata only. The UI never needs buffer contents or diagnostic messages. */
export interface EditorStatus {
  mode: string;
  name: string;
  path: string;
  modified: boolean;
  readonly: boolean;
  filetype: string;
  encoding: string;
  branch: string;
  line: number;
  column: number;
  total: number;
  selected: number;
  errors: number;
  warnings: number;
}
export function modeName(mode: string) {
  if (mode.startsWith("no")) return "OPERATOR";
  switch (mode[0]) {
    case "i":
      return "INSERT";
    case "R":
      return "REPLACE";
    case "v":
      return "VISUAL";
    case "V":
      return "V-LINE";
    case "\x16":
      return "V-BLOCK";
    case "s":
    case "S":
    case "\x13":
      return "SELECT";
    case "c":
      return "COMMAND";
    case "t":
      return "TERMINAL";
    case "r":
      return "PROMPT";
    case "!":
      return "SHELL";
    default:
      return "NORMAL";
  }
}
