import type { ThingId } from "@earendil-works/pi-roam/v1";
import type { OpenFile } from "./protocol.ts";

// Only claim common text formats. Unknown extensions and native media viewers
// stay with Files. The server separately validates the machine and file.
const extensions = new Set(
  `
  js jsx mjs cjs ts tsx mts cts vue svelte astro css scss sass less
  json jsonc json5 jsonl md mdx markdown txt log csv tsv xml yaml yml toml
  ini conf cfg properties sql graphql proto lua vim py pyi rb php go rs swift
  kt kts java scala dart c h cc hh cpp hpp cxx hxx cs sh bash zsh fish ex exs
  erl hs r zig nix patch diff gitignore editorconfig
`
    .trim()
    .split(/\s+/),
);
const names = /^(makefile|dockerfile|readme|license|\.env(?:\.[a-z0-9_-]+)?)$/i;
export function isTextPath(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return (
    path.startsWith("/") &&
    path.length <= 4096 &&
    !/[\x00-\x1f]/.test(path) &&
    (names.test(name) ||
      (dot >= 0 && extensions.has(name.slice(dot + 1).toLowerCase())))
  );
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
