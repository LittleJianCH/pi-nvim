import assert from "node:assert/strict";
import test from "node:test";
import {
  EditorClient,
  type ClientSocket,
  type EditorClientCallbacks,
} from "../src/editor-client.ts";
import { OverlayState } from "../src/overlay-state.ts";
import type { Frame, Options } from "../src/protocol.ts";

class MockSocket implements ClientSocket {
  readyState = 1;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  readonly sent: unknown[] = [];
  closed = false;

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.closed = true;
    this.readyState = 3;
  }

  emitFrame(frame: Frame) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  emitClose(code: number, reason = "") {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const opts: Options = { cwd: "/work", binary: "nvim", clean: true };

function harness(overrides: Partial<EditorClientCallbacks> = {}) {
  const sockets: MockSocket[] = [];
  const attempts: boolean[] = [];
  const ended: Array<{
    reason: string;
    cleanExit: boolean;
    wasReady: boolean;
  }> = [];
  const scheduled: Array<{ fn: () => void; ms: number; cancelled: boolean }> =
    [];
  let cmdLine: { prefix: string; text: string } | undefined;

  const callbacks: EditorClientCallbacks = {
    connectUrl: async () => ({ ok: true, url: "ws://local/attach/1" }),
    onConnected: () => {},
    getCommandLine: () => cmdLine,
    onAttempt: (retrying) => attempts.push(retrying),
    onReady: () => {},
    onRedraw: () => {},
    onStatusline: () => {},
    onSharing: () => {},
    onEligibility: () => {},
    onPromptResult: () => {},
    onEnd: (reason, cleanExit, wasReady) =>
      ended.push({ reason, cleanExit, wasReady }),
    onDisconnected: () => {},
    createSocket: () => {
      const s = new MockSocket();
      sockets.push(s);
      return s;
    },
    schedule: (fn, ms) => {
      const entry = { fn, ms, cancelled: false };
      scheduled.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    },
    cancelSchedule: (id) => {
      (id as unknown as { cancelled: boolean }).cancelled = true;
    },
    randomToken: () => "c".repeat(64),
    ...overrides,
  };

  return {
    sockets,
    attempts,
    ended,
    scheduled,
    setCmdLine: (line?: { prefix: string; text: string }) => {
      cmdLine = line;
    },
    callbacks,
  };
}

test("EditorClient intercepts :Pi Enter, parks/restores sharing, and ignores late frames", async () => {
  const h = harness();
  const redraws: unknown[][] = [];
  const client = new EditorClient(
    { resume: true, restoreToken: "a".repeat(64) },
    { ...h.callbacks, onRedraw: (events) => redraws.push(events) },
  );
  client.start();
  await Promise.resolve();
  const ws = h.sockets[0]!;
  ws.emitFrame({ type: "ready", options: opts, canShare: true });
  assert.deepEqual(ws.sent, [{ type: "restore", token: "a".repeat(64) }]);

  ws.emitFrame({ type: "sharing", mode: "read" });
  h.setCmdLine({ prefix: ":", text: "Pi explain this" });
  client.send({ type: "keys", keys: "<CR>" });
  assert.deepEqual(ws.sent.at(-1), {
    type: "promptEnter",
    line: "Pi explain this",
  });

  // Non-Pi command sends ordinary <CR>.
  h.setCmdLine({ prefix: ":", text: "write" });
  client.send({ type: "keys", keys: "<CR>" });
  assert.deepEqual(ws.sent.at(-1), { type: "keys", keys: "<CR>" });

  const parkedToken = client.dispose(true);
  assert.equal(parkedToken, "c".repeat(64));
  assert.deepEqual(ws.sent.at(-1), { type: "park", token: "c".repeat(64) });
  assert.equal(ws.closed, true);

  // Late frames after disposal are ignored.
  ws.emitFrame({ type: "redraw", events: [["flush", []]] });
  assert.deepEqual(redraws, []);
});

test("EditorClient retries transient closes with backoff and cancels pending retry on dispose", async () => {
  const resumes: boolean[] = [];
  const h = harness({
    connectUrl: async (resume) => {
      resumes.push(resume);
      return { ok: true, url: "ws://local/attach/x" };
    },
  });
  const client = new EditorClient({ resume: false }, h.callbacks);
  client.start();
  await Promise.resolve();
  assert.deepEqual(resumes, [false]);
  const first = h.sockets[0]!;
  first.emitFrame({ type: "ready", options: opts, canShare: false });

  // Transient disconnect schedules retry 1 (1000ms) with resume=true.
  first.emitClose(1006, "network drop");
  assert.equal(h.scheduled.length, 1);
  assert.equal(h.scheduled[0]!.ms, 1000);
  h.scheduled[0]!.fn();
  await Promise.resolve();
  assert.deepEqual(resumes, [false, true]);

  // Late message from old socket cannot affect the new connection.
  first.emitFrame({ type: "end", reason: "stale", cleanExit: false });
  assert.equal(h.ended.length, 0);

  // Fatal close code >= 4000 (except 4010) ends immediately without retry.
  h.sockets[1]!.emitClose(4001, "Opened in another view");
  assert.deepEqual(h.ended, [
    { reason: "Opened in another view", cleanExit: false, wasReady: false },
  ]);
});

test("EditorClient ignores connectUrl resolution after disposal", async () => {
  const gate = Promise.withResolvers<
    { ok: true; url: string } | { ok: false; error: string }
  >();
  const h = harness({ connectUrl: () => gate.promise });
  const client = new EditorClient({ resume: false }, h.callbacks);
  client.start();
  client.dispose();
  gate.resolve({ ok: true, url: "ws://local/attach/late" });
  await Promise.resolve();
  assert.equal(h.sockets.length, 0);
  assert.equal(h.ended.length, 0);
});

for (const outcome of ["success", "failure", "reject"]) {
  test(`disposed URL ${outcome} cannot replace the live command line or popup`, async () => {
    let displayed: OverlayState;
    const gate =
      Promise.withResolvers<
        Awaited<ReturnType<EditorClientCallbacks["connectUrl"]>>
      >();
    function view(connectUrl: EditorClientCallbacks["connectUrl"]) {
      let overlay: OverlayState;
      const h = harness({
        connectUrl,
        onConnected: () => {
          displayed = overlay = new OverlayState();
        },
        getCommandLine: () => overlay.getSnapshot().commands.at(-1),
        onRedraw: (events) => overlay.redraw(events),
      });
      const client = new EditorClient({ resume: false }, h.callbacks);
      client.start();
      return { ...h, client };
    }
    const old = view(() => gate.promise);
    old.client.dispose();
    const live = view(async () => ({ ok: true, url: "ws://local/live" }));
    await Promise.resolve();
    const ws = live.sockets[0];
    const line = "Pi explain";
    ws.emitFrame({
      type: "redraw",
      events: [
        ["cmdline_show", [[[0, line]], line.length, ":", "", 0, 1]],
        ["popupmenu_show", [[["explain", "", "", ""]], 0, 1, 2, 1]],
        ["flush", []],
      ],
    });
    ws.emitFrame({ type: "ready", options: opts, canShare: false });
    const snapshot = displayed!.getSnapshot();
    assert.equal(snapshot.commands[0].text, line);
    assert.equal(snapshot.popup?.items[0][0], "explain");
    if (outcome === "success")
      gate.resolve({ ok: true, url: "ws://local/late" });
    else if (outcome === "failure") gate.resolve({ ok: false, error: "late" });
    else gate.reject(new Error("late"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(displayed!.getSnapshot(), snapshot);
    assert.equal(old.sockets.length, 0);
    assert.deepEqual(old.ended, []);
    live.client.send({ type: "keys", keys: "<CR>" });
    assert.deepEqual(ws.sent, [{ type: "promptEnter", line }]);
    ws.emitClose(1006);
    live.scheduled[0].fn();
    await Promise.resolve();
    assert.deepEqual(displayed!.getSnapshot(), {
      commands: [],
      block: [],
      popup: null,
    });
    live.client.dispose();
  });
}
