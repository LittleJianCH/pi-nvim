// Only the browser's Enter on a visible :Pi command authorizes one matching
// notification. A plugin (or a remote machine) cannot initiate a send by RPC.
export function promptIntent(line: string) {
  const match = /^('<,'>)?Pi[ \t]+(.+)$/u.exec(line);
  if (!match || !match[2].trim()) return;
  return { text: match[2].trim(), visual: !!match[1] };
}

export function promptText(line: string, args: unknown[]): string | undefined {
  const intent = promptIntent(line);
  const [text, selection] = args;
  if (
    !intent ||
    typeof text !== "string" ||
    text.trim() !== intent.text ||
    Buffer.byteLength(text) > 16384
  )
    return;
  if (!intent.visual) return selection == null ? intent.text : undefined;
  if (!selection || typeof selection !== "object") return;
  const s = selection as Record<string, unknown>;
  const { start, end, file } = s;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start ||
    end - start >= 500 ||
    typeof file !== "string" ||
    file.length > 1024 ||
    /[\x00-\x1f]/.test(file) ||
    typeof s.text !== "string" ||
    Buffer.byteLength(s.text) > 65536 ||
    s.text.split("\n").length > 500
  )
    return;
  return `${intent.text}\n\n${file || "[No Name]"}:${start}-${end}\n${s.text.replace(/^/gm, "> ")}`;
}
