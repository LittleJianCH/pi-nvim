import assert from "node:assert/strict";
import test from "node:test";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import {
  connectFiles,
  fileResult,
  canTryEditor,
  chipLine,
  openFile,
  unavailable,
} from "../src/file-opener.ts";
import { parse, type OpenFile } from "../src/protocol.ts";

test("file routing reserves media for Files and allows arbitrary text candidates", () => {
  for (const path of [
    "/src/app.tsx",
    "/tmp/some | names.lua",
    "/README",
    "/a.bin",
    "/a.html",
    "/script",
    "/.gitconfig",
    "/config.YAML",
    "/Makefile",
  ])
    assert.ok(canTryEditor(path));
  for (const path of [
    "relative.ts",
    "/a/b\n.ts",
    "/img.png",
    "/a.pdf",
    "/a.mp4",
    "/a.SVG",
    "/a.mp3",
  ])
    assert.equal(canTryEditor(path), false);
});

test("startup coalesces clicks, ignores stale results and never crosses machines", () => {
  const id = "editor" as ThingId;
  const sent: OpenFile[] = [];
  const controller = new AbortController();
  let fallbacks = 0;
  const click = (path: string, machine = "a") =>
    openFile(
      id,
      { machine, path, line: 3 },
      controller.signal,
      () => fallbacks++,
    );
  click("/first.ts");
  click("/last.ts");
  const disconnect = connectFiles(id, {
    machine: "a",
    send: (file) => sent.push(file),
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.path, "/last.ts");
  click("/other.ts");
  fileResult(id, sent[0]!.id, false);
  assert.equal(fallbacks, 0);
  fileResult(id, sent[1]!.id, true);
  unavailable(id);
  assert.equal(fallbacks, 0);
  click("/foreign.ts", "b");
  assert.equal(fallbacks, 1);
  assert.equal(sent.length, 2);
  disconnect();
  click("/cancel.ts");
  controller.abort();
  unavailable(id);
  assert.equal(fallbacks, 1);
  click("/ignored.ts");
  assert.equal(sent.length, 2);
});

test("the UI file frame accepts data, not arbitrary RPC or bridge tools", () => {
  const file = {
    type: "openFile",
    id: 1,
    machine: "a",
    path: "/a.ts",
    line: 2,
  };
  const request = (extra: object) =>
    parse(JSON.stringify({ ...file, ...extra }));
  assert.deepEqual(request({ tool: "lua", code: "error()" }), file);
  for (const bad of [
    { id: -1 },
    { path: "a.ts" },
    { path: "/a\0.ts" },
    { machine: "" },
    { line: 0 },
    { line: 2.5 },
  ])
    assert.equal(request(bad), null);
});

test("answer chip locations only apply to the resolved file", () => {
  const path = "/work/compiler/db/src/lib.rs";
  assert.equal(chipLine("compiler/db/src/lib.rs:352", path), 352);
  assert.equal(chipLine("file://" + path + "#L352-L360", path), 352);
  assert.equal(chipLine("./lib.rs:352:10", path), 352);
  assert.equal(chipLine("lib.rs:352-360", path), 352);
  for (const label of [
    "other/lib.rs:352",
    "lib.rs:0",
    "lib.rs:2147483648",
    "lib.rs",
    "b.rs:352",
  ])
    assert.equal(chipLine(label, path), undefined);
});
