import type { Highlight } from "./renderer.ts";

/** Opaque sRGB, packed like Neovim's RGB highlights. */
export interface Palette {
  bg: number;
  fg: number;
  muted: number;
  accent: number;
  surface: number;
  line: number;
  selection: number;
}

function mix(a: number, b: number, amount: number): number {
  const channel = (shift: number) =>
    Math.round(
      ((a >> shift) & 255) * (1 - amount) + ((b >> shift) & 255) * amount,
    );
  return (channel(16) << 16) | (channel(8) << 8) | channel(0);
}

export function readPalette(el: HTMLElement): Palette {
  const doc = el.ownerDocument;
  // Let the browser resolve Pi's OKLCH tokens, including translucent fills,
  // to the same color space used by the renderer's canvas.
  const canvas = doc.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  const probe = doc.createElement("span");
  probe.style.display = "none";
  el.append(probe);
  const token = (name: string, fallback: string, base = 0): number => {
    probe.style.color = `var(--semantic-color-${name}, ${fallback})`;
    ctx.fillStyle = `#${base.toString(16).padStart(6, "0")}`;
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = getComputedStyle(probe).color;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    return (data[0]! << 16) | (data[1]! << 8) | data[2]!;
  };
  try {
    const bg = token("background-canvas", "#16191d");
    const fg = token("text-primary", "#eeeeee", bg);
    const accent = token("text-link", "#79bbff", bg);
    return {
      bg,
      fg,
      accent,
      muted: token("text-secondary", "#9298a1", bg),
      surface: token("background-fill-secondary", "#8882", bg),
      line: mix(bg, fg, 0.065),
      selection: mix(bg, accent, 0.32),
    };
  } finally {
    probe.remove();
  }
}

export function watchTheme(
  el: HTMLElement,
  fn: (palette: Palette) => void,
): () => void {
  const update = () => fn(readPalette(el));
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  const observer = new MutationObserver(update);
  update();
  observer.observe(el.ownerDocument.documentElement, {
    attributes: true,
    attributeFilter: ["data-color-scheme"],
  });
  scheme.addEventListener("change", update);
  return () => {
    observer.disconnect();
    scheme.removeEventListener("change", update);
  };
}

function luminance(rgb: number): number {
  const linear = (shift: number) => {
    const c = ((rgb >> shift) & 255) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(16) + 0.7152 * linear(8) + 0.0722 * linear(0);
}

// A dark colorscheme's pale syntax can disappear on a light Pi canvas
// (and vice versa). Keep readable colors exact, otherwise tint or shade.
function readable(fg: number, bg: number): number {
  const base = luminance(bg) + 0.05;
  const end = base > 0.23 ? 0 : 0xffffff;
  for (let i = 0; i < 20; i++) {
    const color = mix(fg, end, i / 20);
    const ratio = (luminance(color) + 0.05) / base;
    if (ratio >= 4.5 || ratio <= 1 / 4.5) return color;
  }
  return end;
}

// Reference swatches converted from Display P3 to sRGB. readable() adjusts
// each ink against the actual canvas, cursor line or selection below it.
function syntaxInk(group: string, muted: number): number | undefined {
  // Tree-sitter and LSP names carry dot-separated modifiers and language.
  // Vim syntax files commonly prefix groups with the filetype (luaString).
  const name = group.startsWith("@")
    ? group.replace(/^@(?:lsp\.type\.)?/, "").split(".")[0]!
    : group;
  if (/(comment|documentation)$/i.test(name)) return muted;
  if (
    /(keyword|statement|conditional|repeat|exception|return|include|preproc|storageclass|operator|boolean|label)$/i.test(
      name,
    )
  )
    return 0xf48475;
  if (
    /(function|method|type|typedef|class|interface|struct|structure|enum|constructor|module|namespace|builtin|tag)$/i.test(
      name,
    )
  )
    return 0x3490b6;
  if (
    /(string|character|constant|number|float|integer|escape|special|enummember)$/i.test(
      name,
    )
  )
    return 0xf4b349;
  return undefined;
}

/** Apply to a definition, not each cell. Never change the native definition. */
export function adapt(
  attr: Highlight,
  info: unknown,
  palette: Palette,
): Highlight {
  const { bg, fg, muted, accent, surface, line, selection } = palette;
  const result = { ...attr };
  if (Array.isArray(info)) {
    for (let i = info.length - 1; i >= 0; --i) {
      const layer = info[i];
      if (layer?.kind !== "syntax" || typeof layer.hi_name !== "string")
        continue;
      const ink = syntaxInk(layer.hi_name, muted);
      if (ink !== undefined) {
        result.foreground = ink;
        break;
      }
    }
  }
  // ext_hlstate orders layers low to high. ui_name identifies the actual
  // screen element even when winhighlight links it to a different hi_name.
  if (Array.isArray(info))
    for (let i = info.length - 1; i >= 0; --i) {
      const layer = info[i];
      if (!layer || typeof layer !== "object") continue;
      if (layer.kind === "terminal") return attr;
      const name = layer.ui_name ?? layer.hi_name;
      if (typeof name !== "string") continue;
      switch (name.toLowerCase()) {
        case "normal":
        case "normalnc":
        case "msgarea":
        case "signcolumn":
          result.background = bg;
          break;
        case "endofbuffer":
          return {
            ...attr,
            foreground: mix(bg, muted, 0.45),
            background: bg,
            reverse: false,
          };
        case "linenr":
        case "linenrabove":
        case "linenrbelow":
        case "foldcolumn":
        case "winseparator":
        case "vertsplit":
          return { ...attr, foreground: muted, background: bg, reverse: false };
        case "cursorlinenr":
          return {
            ...attr,
            foreground: accent,
            background: line,
            reverse: false,
          };
        case "cursorline":
        case "cursorcolumn":
        case "colorcolumn":
          result.background = line;
          break;
        case "statusline":
        case "winbar":
        case "tablinesel":
          return {
            ...attr,
            foreground: fg,
            background: surface,
            reverse: false,
          };
        case "statuslinenc":
        case "winbarnc":
        case "tabline":
        case "tablinefill":
        case "folded":
          return {
            ...attr,
            foreground: muted,
            background: line,
            reverse: false,
          };
        case "normalfloat":
        case "pmenu":
        case "floatborder":
          result.background = surface;
          break;
        case "visual":
        case "visualnos":
        case "pmenusel":
          result.background = selection;
          result.reverse = false;
          break;
        case "search":
        case "incsearch":
        case "cursearch":
        case "diffadd":
        case "diffchange":
        case "diffdelete":
        case "difftext":
          // Don't replace higher-priority semantic fills with e.g. CursorLine.
          return attr;
        default:
          continue;
      }
      break;
    }
  const ink = result.foreground ?? fg;
  const adjusted = readable(ink, result.background ?? bg);
  if (adjusted !== ink) result.foreground = adjusted;
  return result;
}
