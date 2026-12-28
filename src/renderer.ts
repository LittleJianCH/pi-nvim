export interface Highlight {
  foreground?: number;
  background?: number;
  special?: number;
  reverse?: boolean;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  undercurl?: boolean;
  underdouble?: boolean;
  underdotted?: boolean;
  underdashed?: boolean;
  strikethrough?: boolean;
}

interface Mode {
  cursor_shape?: "block" | "vertical" | "horizontal";
  cell_percentage?: number;
  attr_id?: number;
}

interface ResolvedStyle {
  attr: Highlight;
  fg: string;
  bg: string;
  font: string;
  sp: string;
  hasUnderline: boolean;
}

type Cell = readonly [text: string, highlight: number];
const blank: Cell = [" ", 0];

function color(rgb: number | undefined, fallback: string): string {
  return rgb == null || rgb < 0
    ? fallback
    : `#${rgb.toString(16).padStart(6, "0")}`;
}

/** Neovim ext_linegrid, with windows composed by Neovim (no ext_multigrid). */
export class Renderer {
  cellWidth = 1;
  cellHeight = 1;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly onCursor: (x: number, y: number) => void;
  private font = "";
  private baseline = 0;
  private columns = 0;
  private rows: Cell[][] = [];
  private dirty = new Set<number>();
  private highlights = new Map<number, Highlight>();
  private resolvedStyles = new Map<number, ResolvedStyle>();
  private rawFg?: number;
  private rawBg?: number;
  private fg = "#ffffff";
  private bg = "#000000";
  private sp = "";
  private cursorRow = -1;
  private cursorCol = 0;
  private modes: Mode[] = [];
  private mode = 0;
  private workingModeName = "normal";
  modeName = "normal";
  private busy = false;
  private disposed = false;
  private pending = false;
  private deferred = false;
  private paintedBg?: string;

  // Keep consuming grid updates during startup, but paint only the final frame.
  // A partial redraw must never be mistaken for the requested palette.
  deferPaint(deferred: boolean) {
    this.deferred = deferred;
    if (!deferred && !this.pending) this.flush();
  }

  hasFrame(mode: "light" | "dark" | "native") {
    if (this.pending || !this.rows.length || !this.columns) return false;
    // Normal backgrounds in lua/pi-nvim/theme.lua.
    return (
      mode === "native" ||
      this.rawBg === (mode === "light" ? 0xfcfcfc : 0x16191d)
    );
  }

  private density?: MediaQueryList;

  constructor(
    canvas: HTMLCanvasElement,
    onCursor: (x: number, y: number) => void,
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    this.ctx = ctx;
    this.onCursor = onCursor;
    this.configure("monospace", 14, 20);
    this.watchDensity();
  }

  private watchDensity = () => {
    this.density?.removeEventListener("change", this.watchDensity);
    const view = this.ctx.canvas.ownerDocument?.defaultView;
    this.density = view?.matchMedia?.(
      `(resolution: ${view.devicePixelRatio}dppx)`,
    );
    this.density?.addEventListener("change", this.watchDensity);
    this.invalidate();
  };

  configure(fontFamily: string, fontSize: number, lineHeight: number): void {
    this.font = `${fontSize}px ${fontFamily}, monospace`;
    this.ctx.font = this.font;
    const m = this.ctx.measureText("M");
    this.cellWidth = Math.max(1, Math.round(m.width));
    this.cellHeight = Math.max(1, Math.round(lineHeight));
    const ascent = m.fontBoundingBoxAscent ?? fontSize * 0.8;
    const descent = m.fontBoundingBoxDescent ?? fontSize * 0.2;
    this.baseline = Math.round((this.cellHeight + ascent - descent) / 2);
    this.resolvedStyles.clear();
    this.invalidate();
  }

  dispose(): void {
    this.disposed = true;
    this.density?.removeEventListener("change", this.watchDensity);
    this.rows = [];
    this.highlights.clear();
    this.resolvedStyles.clear();
    this.dirty.clear();
  }

  private defaults() {
    this.fg = color(this.rawFg, "#ffffff");
    this.bg = color(this.rawBg, "#000000");
    this.resolvedStyles.clear();
  }

  private markAll(): void {
    for (let i = 0; i < this.rows.length; i++) this.dirty.add(i);
  }

  private invalidate(): void {
    this.markAll();
    if (!this.pending && this.rows.length) this.flush();
  }

  // A single frame may span multiple notifications. Do not expose intermediate state.
  redraw(events: unknown[]): boolean {
    if (this.disposed) return false;
    let flushed = false;
    for (const event of events) {
      if (!Array.isArray(event)) continue;
      const [name, ...calls] = event;
      if (name === "flush") {
        this.modeName = this.workingModeName;
        flushed = true;
        this.pending = false;
        this.flush();
        continue;
      }
      for (const args of calls) {
        if (!Array.isArray(args)) continue;
        this.pending = true;
        const [a, b, c, d, e, f, g] = args;
        if (typeof name === "string" && name.startsWith("grid_") && a !== 1)
          continue;
        switch (name) {
          case "grid_resize":
            this.columns = b;
            this.rows = Array.from({ length: c }, (_, y) =>
              Array.from({ length: b }, (_, x) => this.rows[y]?.[x] ?? blank),
            );
            this.dirty.clear();
            this.markAll();
            break;
          case "grid_clear":
            for (const row of this.rows) row.fill(blank);
            this.markAll();
            break;
          case "grid_line": {
            const row = this.rows[b];
            if (!row) break;
            let col = c;
            let id = 0;
            for (const [text, hl, repeat = 1] of d) {
              id = hl ?? id;
              row.fill([text, id], col, col + repeat);
              col += repeat;
            }
            this.dirty.add(b);
            break;
          }
          case "grid_scroll":
            this.scroll(b, c, d, e, f, g ?? 0);
            break;
          case "default_colors_set":
            this.rawFg = a;
            this.rawBg = b;
            this.sp = color(c, "");
            this.defaults();
            this.markAll();
            break;
          case "hl_attr_define":
            if (this.highlights.has(a)) this.markAll();
            this.highlights.set(a, b);
            this.resolvedStyles.delete(a);
            break;
          case "grid_cursor_goto":
            this.dirty.add(this.cursorRow);
            this.cursorRow = b;
            this.cursorCol = c;
            this.dirty.add(b);
            break;
          case "mode_info_set":
            this.modes = a ? b : [];
            this.dirty.add(this.cursorRow);
            break;
          case "mode_change":
            this.workingModeName = a;
            this.mode = b;
            this.dirty.add(this.cursorRow);
            break;
          case "busy_start":
          case "busy_stop":
            this.busy = name === "busy_start";
            this.dirty.add(this.cursorRow);
            break;
        }
      }
    }
    return flushed;
  }

  private scroll(
    top: number,
    bottom: number,
    left: number,
    right: number,
    dy: number,
    dx: number,
  ): void {
    // Read from the unmodified side of the region. Positive offsets move content up/left.
    for (let i = 0; i < bottom - top; i++) {
      const y = dy < 0 ? bottom - 1 - i : top + i;
      const target = this.rows[y]!;
      const source =
        y + dy >= top && y + dy < bottom ? this.rows[y + dy] : undefined;
      for (let j = 0; j < right - left; j++) {
        const x = dx < 0 ? right - 1 - j : left + j;
        target[x] =
          x + dx >= left && x + dx < right
            ? (source?.[x + dx] ?? blank)
            : blank;
      }
      this.dirty.add(y);
    }
  }

  private flush(): void {
    if (this.deferred) return;
    const { ctx, cellWidth: w, cellHeight: h } = this;
    const canvas = ctx.canvas;
    const width = this.columns * w;
    const height = this.rows.length * h;
    if (!width || !height) return;
    if (canvas.parentElement && this.paintedBg !== this.bg) {
      canvas.parentElement.style.backgroundColor = this.bg;
      this.paintedBg = this.bg;
    }
    const ratio = canvas.ownerDocument?.defaultView?.devicePixelRatio || 1;
    const pw = Math.round(width * ratio);
    const ph = Math.round(height * ratio);
    if (
      canvas.width !== pw ||
      canvas.height !== ph ||
      canvas.style.width !== `${width}px` ||
      canvas.style.height !== `${height}px`
    ) {
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      this.markAll();
    }
    if (!this.dirty.size) return;
    ctx.setTransform(pw / width, 0, 0, ph / height, 0, 0);
    for (const y of this.dirty) {
      const row = this.rows[y];
      if (row) this.paintRow(row, y * h, y === this.cursorRow && !this.busy);
    }
    this.dirty.clear();
    if (this.rows[this.cursorRow])
      this.onCursor(this.cursorCol * w, this.cursorRow * h);
  }

  private style(id: number): ResolvedStyle {
    const cached = this.resolvedStyles.get(id);
    if (cached) return cached;
    const attr = this.highlights.get(id) ?? {};
    const rawFg = color(attr.foreground, this.fg);
    const rawBg = color(attr.background, this.bg);
    const fg = attr.reverse ? rawBg : rawFg;
    const bg = attr.reverse ? rawFg : rawBg;
    const resolved: ResolvedStyle = {
      attr,
      fg,
      bg,
      font: `${attr.italic ? "italic " : ""}${attr.bold ? "bold " : ""}${this.font}`,
      sp: color(attr.special, this.sp || fg),
      hasUnderline: Boolean(
        attr.underline ||
        attr.undercurl ||
        attr.underdouble ||
        attr.underdotted ||
        attr.underdashed,
      ),
    };
    this.resolvedStyles.set(id, resolved);
    return resolved;
  }

  private paintRow(row: Cell[], y: number, cursor: boolean): void {
    const { ctx, cellWidth: w, cellHeight: h } = this;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, row.length * w, h);
    ctx.clip();
    // Backgrounds first, so wide glyphs and italic overhangs aren't erased.
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, y, row.length * w, h);
    for (let start = 0; start < row.length;) {
      const id = row[start]![1];
      let end = start + 1;
      while (end < row.length && row[end]![1] === id) end++;
      const { bg } = this.style(id);
      if (bg !== this.bg) {
        ctx.fillStyle = bg;
        ctx.fillRect(start * w, y, (end - start) * w, h);
      }
      start = end;
    }
    let currentId: number | undefined;
    let current = this.style(0);
    let currentFont = "";
    let currentFill = "";
    for (let i = 0; i < row.length; i++) {
      const [text, id] = row[i]!;
      if (!text) continue; // empty string is the second half of a wide character
      const width = row[i + 1]?.[0] === "" ? w * 2 : w;
      const x = i * w;
      if (currentId !== id) {
        currentId = id;
        current = this.style(id);
        if (currentFont !== current.font) {
          currentFont = current.font;
          ctx.font = currentFont;
        }
        if (currentFill !== current.fg) {
          currentFill = current.fg;
          ctx.fillStyle = currentFill;
        }
      }
      const { attr, fg, bg } = current;
      if (text !== " ") ctx.fillText(text, x, y + this.baseline, width);
      if (attr.strikethrough) ctx.fillRect(x, y + Math.floor(h / 2), width, 1);
      if (current.hasUnderline) {
        this.underline(current, x, y + h - 2, width);
        currentFill = fg;
      }
      if (!cursor || this.cursorCol !== i) continue;
      const mode = this.modes[this.mode];
      const style = mode?.attr_id
        ? this.style(mode.attr_id)
        : { bg: fg, fg: bg };
      ctx.fillStyle = style.bg;
      if (mode?.cursor_shape === "vertical") {
        ctx.fillRect(
          x,
          y,
          Math.max(1, Math.round((w * (mode.cell_percentage || 25)) / 100)),
          h,
        );
      } else if (mode?.cursor_shape === "horizontal") {
        const size = Math.max(
          1,
          Math.round((h * (mode.cell_percentage || 20)) / 100),
        );
        ctx.fillRect(x, y + h - size, width, size);
      } else {
        ctx.fillRect(x, y, width, h);
        ctx.fillStyle = style.fg;
        if (text !== " ") ctx.fillText(text, x, y + this.baseline, width);
      }
      ctx.fillStyle = fg;
      currentFill = fg;
    }
    ctx.restore();
  }

  private underline(
    style: ResolvedStyle,
    x: number,
    y: number,
    width: number,
  ): void {
    const { attr, fg, sp } = style;
    const ctx = this.ctx;
    ctx.fillStyle = sp;
    if (attr.undercurl) {
      for (let i = 0; i < width; i++)
        ctx.fillRect(x + i, y - Math.abs(((x + i) % 4) - 2), 1, 1);
    } else if (attr.underdotted || attr.underdashed) {
      const step = attr.underdotted ? 1 : 3;
      for (let i = 0; i < width; i += step * 2)
        ctx.fillRect(x + i, y, Math.min(step, width - i), 1);
    } else {
      ctx.fillRect(x, y, width, 1);
      if (attr.underdouble) ctx.fillRect(x, y - 2, width, 1);
    }
    ctx.fillStyle = fg;
  }
}
