import type { ThingId } from "@earendil-works/pi-roam/v1";
import type { OpenFile } from "./protocol.ts";

// Leave native media previews alone. Neovim checks the actual bytes on
// the target machine before adding a buffer, including for extensionless files.
const nativePreview =
  /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg|pdf|mp3|m4a|aac|wav|flac|ogg|oga|opus|mp4|m4v|mov|webm|ogv)$/i;
export function canTryEditor(path: string) {
  return (
    path.startsWith("/") &&
    path.length <= 4096 &&
    !/[\x00-\x1f]/.test(path) &&
    !nativePreview.test(path)
  );
}

// Transcript answer chips keep the location only in the displayed label.
// Match the resolved path, never use label text to choose a file.
export function chipLine(label: string, path: string) {
  const match = /(?::(\d+)(?:[:-]\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(label);
  if (!match) return;
  const line = Number(match[1] ?? match[2]);
  const written = label.slice(0, match.index).replace(/^file:\/\//, "");
  const relative = written.replace(/^(?:~\/|(?:\.{1,2}\/)+)/, "");
  if (!relative || line < 1 || line > 2147483647) return;
  if (
    written.startsWith("/") ? path === written : path.endsWith("/" + relative)
  )
    return line;
}

export const preference = "pinvim.editor.openFiles";
type Endpoint = { machine: string; send: (file: OpenFile) => void };
// A detached tab is still mounted, so opening its thing won't run startup again.
const idle = new Map<ThingId, () => void>();
export function onFileRequested(thing: ThingId, start: () => void) {
  idle.set(thing, start);
  if (waiting.has(thing)) start();
  return () => {
    if (idle.get(thing) === start) idle.delete(thing);
  };
}
const ready = new Map<ThingId, Endpoint>();
const waiting = new Map<
  ThingId,
  { file: OpenFile; finish: (ok: boolean) => void }
>();
let next = 0;
export function running(thing: ThingId, machine: string) {
  return ready.get(thing)?.machine === machine;
}
export function connectFiles(thing: ThingId, endpoint: Endpoint) {
  ready.set(thing, endpoint);
  const request = waiting.get(thing);
  if (request) dispatch(endpoint, request.file, request.finish);
  return () => {
    if (ready.get(thing) === endpoint) ready.delete(thing);
  };
}
function dispatch(
  endpoint: Endpoint,
  file: OpenFile,
  finish: (ok: boolean) => void,
) {
  if (endpoint.machine !== file.machine) return finish(false);
  try {
    endpoint.send(file);
  } catch {
    finish(false);
  }
}
export function fileResult(thing: ThingId, id: number, ok: boolean) {
  const request = waiting.get(thing);
  if (request?.file.id === id) request.finish(ok);
}
export function unavailable(thing: ThingId) {
  waiting.get(thing)?.finish(false);
}
// The view may not have mounted yet. Only the last click during startup wins.
export function openFile(
  thing: ThingId,
  spot: Omit<OpenFile, "id" | "type">,
  signal: AbortSignal,
  fallback: () => void,
) {
  if (signal.aborted) return;
  waiting.get(thing)?.finish(true);
  const file: OpenFile = { ...spot, type: "openFile", id: ++next };
  const cancel = () => finish(true);
  const timer = setTimeout(() => finish(false), 20000);
  function finish(ok: boolean) {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    waiting.delete(thing);
    if (!ok) fallback();
  }
  signal.addEventListener("abort", cancel);
  waiting.set(thing, { file, finish });
  const endpoint = ready.get(thing);
  if (endpoint) dispatch(endpoint, file, finish);
  else idle.get(thing)?.();
}
