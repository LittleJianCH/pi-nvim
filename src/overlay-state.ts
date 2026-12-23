type Chunk = [number, string, number?];
export interface Command {
  level: number;
  prefix: string;
  text: string;
  pos: number;
  special?: { char: string; shift: boolean };
}
export interface Popup {
  items: [string, string, string, string][];
  selected: number;
  row: number;
  col: number;
  grid: number;
}
interface Snapshot {
  commands: Command[];
  block: string[];
  popup: Popup | null;
}
function plain(chunks: Chunk[]): string {
  return chunks.map(([, text]) => text).join("");
}

/** Neovim reports UTF-8 offsets; JS strings are indexed by UTF-16 code unit. */
export function byteIndex(text: string, bytes: number): number {
  let index = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes -= code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    if (bytes < 0) break;
    index += char.length;
  }
  return index;
}

export class OverlayState {
  private levels = new Map<number, Command>();
  private block: string[] = [];
  private popup: Popup | null = null;
  private dirty = false;
  private snapshot: Snapshot = { commands: [], block: [], popup: null };
  private listeners = new Set<() => void>();
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  redraw(events: unknown[]): void {
    for (const event of events) {
      if (!Array.isArray(event)) continue;
      const name = event[0];
      if (name === "flush" && this.dirty) {
        this.dirty = false;
        this.snapshot = {
          commands: [...this.levels.values()].sort((a, b) => a.level - b.level),
          block: this.block,
          popup: this.popup,
        };
        for (const listener of this.listeners) listener();
      }
      if (
        typeof name !== "string" ||
        !(name.startsWith("cmdline_") || name.startsWith("popupmenu_"))
      )
        continue;
      for (let i = 1; i < event.length; i++) {
        const args = event[i];
        if (!Array.isArray(args)) continue;
        const [a, b, c, d, e, f] = args;
        switch (name) {
          case "cmdline_show":
            this.levels.set(f, {
              level: f,
              prefix: (c || "") + (d || "") + " ".repeat(e),
              text: plain(a),
              pos: b,
            });
            break;
          case "cmdline_pos": {
            const line = this.levels.get(b);
            if (line) this.levels.set(b, { ...line, pos: a });
            break;
          }
          case "cmdline_special_char": {
            const line = this.levels.get(c);
            if (line)
              this.levels.set(c, { ...line, special: { char: a, shift: b } });
            break;
          }
          case "cmdline_hide":
            this.levels.delete(a);
            break;
          case "cmdline_block_show":
            this.block = a.map(plain);
            break;
          case "cmdline_block_append":
            this.block = [...this.block, plain(a)];
            break;
          case "cmdline_block_hide":
            this.block = [];
            break;
          case "popupmenu_show":
            this.popup = { items: a, selected: b, row: c, col: d, grid: e };
            break;
          case "popupmenu_select":
            if (this.popup) this.popup = { ...this.popup, selected: a };
            break;
          case "popupmenu_hide":
            this.popup = null;
            break;
          default:
            continue;
        }
        this.dirty = true;
      }
    }
  }
}

/** Choose a side and a bounded window of candidates, even for very large lists. */
export function menuWindow(
  popup: Popup,
  above: number,
  below: number,
  rowHeight: number,
) {
  const count = Math.min(10, popup.items.length);
  const up = above > below && below < count * rowHeight;
  const visible = Math.min(
    count,
    Math.max(1, Math.floor((up ? above : below) / rowHeight)),
  );
  const start = Math.max(
    0,
    Math.min(
      popup.items.length - visible,
      popup.selected - Math.floor(visible / 2),
    ),
  );
  return { up, start, visible };
}
