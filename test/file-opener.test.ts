import assert from "node:assert/strict";
import test from "node:test";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import {
  connectFiles,
  fileResult,
  isTextPath,
  openFile,
  unavailable,
} from "../src/file-opener.ts";
import { parse, type OpenFile } from "../src/protocol.ts";

test("file routing leaves media, relative paths and unknown extensions to Files", () => {
  for (const path of [
    "/src/app.tsx",
    "/tmp/some | names.lua",
    "/README",
    "/config.YAML",
    "/Makefile",
  ])
    assert.ok(isTextPath(path));
  for (const path of [
    "relative.ts",
    "/a/b\n.ts",
    "/img.png",
    "/a.pdf",
    "/a.mp4",
    "/a.bin",
    "/a.html",
  ])
    assert.equal(isTextPath(path), false);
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
