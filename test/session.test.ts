import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import type { Grant } from "../src/access.ts";
import type { Frame, Options, Request } from "../src/protocol.ts";
import {
  EditorSession,
  type SessionEngine,
  type Ticket,
} from "../src/session.ts";

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  delayClose = false;
  readyState = 1;
  bufferedAmount = 0;
  readonly sent: Frame[] = [];
  closed?: { code?: number; reason?: string };

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close(code?: number, reason?: string) {
    if (this.readyState !== this.OPEN) return;
    this.readyState = 2;
    this.closed = { code, reason };
    if (!this.delayClose) this.finishClose();
  }

  finishClose() {
    assert.equal(this.readyState, 2);
    this.readyState = this.CLOSED;
    this.emit("close");
  }

  receive(msg: unknown) {
    this.emit("message", Buffer.from(JSON.stringify(msg)), false);
  }
}

function fakeEngine() {
  const inputs: Request[] = [];
  let attaches = 0;
  let detaches = 0;
  let disposed = 0;
  let onPrompt: ((args: unknown[]) => void) | undefined;
  const attachStarted = Promise.withResolvers<void>();
  let attachGate: Promise<void> | undefined;
  const engine: SessionEngine = {
    async attach(_cols, _rows, _redraw, _onStatus, prompt) {
      attaches++;
      attachStarted.resolve();
      if (attachGate) await attachGate;
      onPrompt = prompt;
    },
    async detach() {
      detaches++;
      onPrompt = undefined;
    },
    input(msg) {
      inputs.push(msg);
    },
    async bridge(req) {
      return { echoed: req.tool };
    },
    dispose() {
      disposed++;
    },
  };
  return {
    engine,
    inputs,
    attachStarted: attachStarted.promise,
    attached: () => !!onPrompt,
    counts: () => ({ attaches, detaches, disposed }),
    emitPrompt: (args: unknown[]) => onPrompt?.(args),
    setAttachGate: (gate?: Promise<void>) => {
      attachGate = gate;
    },
  };
}

const baseOptions: Options = { cwd: "/tmp/work", binary: "nvim", clean: true };
const makeTicket = (overrides: Partial<Ticket> = {}): Ticket => ({
  signIn: "signin-1",
  workspace: "ws-1" as WorkspaceId,
  direct: true,
  thing: "editor-1",
  person: "person-1",
  options: baseOptions,
  resume: false,
  ...overrides,
});

test("EditorSession takeover revokes old grant and ignores old socket close", async (t) => {
  const fake = fakeEngine();
  let removed = 0;
  const session = new EditorSession(
    baseOptions,
    () => removed++,
    undefined,
    () => fake.engine,
  );
  const grants = new Map<string, Grant>();

  const first = new FakeSocket();
  first.delayClose = true;
  session.show(
    first as unknown as WebSocketHandle,
    makeTicket(),
    grants,
    async () => {},
  );
  await t.waitFor(() => assert.equal(first.sent.at(-1)?.type, "ready"));

  const original = grants.get("editor-1")!;
  assert.ok(original.active());

  // Second view takes over: first closes with 4001 and its close does not detach second.
  const second = new FakeSocket();
  session.show(
    second as unknown as WebSocketHandle,
    makeTicket({ resume: true }),
    grants,
    async () => {},
  );
  await t.waitFor(() => assert.equal(second.sent.at(-1)?.type, "ready"));
  assert.deepEqual(first.closed, {
    code: 4001,
    reason: "Opened in another view",
  });
  assert.equal(original.active(), false);
  assert.ok(grants.get("editor-1")?.active());

  const { detaches } = fake.counts();
  first.finishClose();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(fake.counts().detaches, detaches);
  assert.equal(grants.get("editor-1")?.active(), true);
  second.receive({ type: "keys", keys: "i" });
  assert.deepEqual(fake.inputs, [{ type: "keys", keys: "i" }]);

  session.end("done", true);
  session.end("done again", true);
  assert.equal(removed, 1);
  assert.equal(fake.counts().disposed, 1);
  assert.deepEqual(second.sent.at(-1), {
    type: "end",
    reason: "done",
    cleanExit: true,
  });
});

test("EditorSession automatically enables the bridge on attach and reconnect", async (t) => {
  const fake = fakeEngine();
  const session = new EditorSession(
    baseOptions,
    () => {},
    undefined,
    () => fake.engine,
  );
  const grants = new Map<string, Grant>();

  const first = new FakeSocket();
  session.show(
    first as unknown as WebSocketHandle,
    makeTicket(),
    grants,
    async () => {},
  );
  await t.waitFor(() => assert.equal(first.sent.at(-1)?.type, "ready"));
  assert.ok(grants.get("editor-1")?.active());
  first.close();
  assert.equal(grants.size, 0);
  const resumed = new FakeSocket();
  session.show(
    resumed as unknown as WebSocketHandle,
    makeTicket({ resume: true }),
    grants,
    async () => {},
  );
  await t.waitFor(() => assert.ok(grants.get("editor-1")?.active()));
  session.end("cleanup");
});

test("EditorSession validates prompt intent, busy state, and outside-session rejection", async (t) => {
  const fake = fakeEngine();
  const session = new EditorSession(
    baseOptions,
    () => {},
    undefined,
    () => fake.engine,
  );
  const grants = new Map<string, Grant>();
  const delivered: string[] = [];
  const gate = Promise.withResolvers<void>();

  const socket = new FakeSocket();
  session.show(
    socket as unknown as WebSocketHandle,
    makeTicket({ direct: true }),
    grants,
    async (text) => {
      delivered.push(text);
      await gate.promise;
    },
  );
  await t.waitFor(() => assert.equal(socket.sent.at(-1)?.type, "ready"));

  // Unsolicited RPC prompt without promptEnter is rejected.
  fake.emitPrompt(["hello", null]);
  assert.deepEqual(socket.sent.at(-1), {
    type: "promptResult",
    result: "promptMismatch",
  });

  // Valid promptEnter + matching RPC starts delivery; concurrent prompt reports busy.
  socket.receive({ type: "promptEnter", line: "Pi run tests" });
  assert.deepEqual(fake.inputs.at(-1), { type: "keys", keys: "<CR>" });
  fake.emitPrompt(["run tests", null]);
  socket.receive({ type: "promptEnter", line: "Pi second" });
  fake.emitPrompt(["second", null]);
  assert.deepEqual(socket.sent.at(-1), {
    type: "promptResult",
    result: "promptBusy",
  });

  gate.resolve();
  await t.waitFor(() =>
    assert.deepEqual(socket.sent.at(-1), {
      type: "promptResult",
      result: "promptSent",
    }),
  );
  assert.deepEqual(delivered, ["run tests"]);

  // Outside session reports promptOutside without delivering.
  const outside = new FakeSocket();
  session.show(
    outside as unknown as WebSocketHandle,
    makeTicket({ direct: false }),
    grants,
    async (text) => {
      delivered.push(text);
    },
  );
  await t.waitFor(() => assert.equal(outside.sent.at(-1)?.type, "ready"));
  assert.equal(grants.get("editor-1")?.active() ?? false, false);
  outside.receive({ type: "promptEnter", line: "Pi hello" });
  fake.emitPrompt(["hello", null]);
  assert.deepEqual(outside.sent.at(-1), {
    type: "promptResult",
    result: "promptOutside",
  });
  assert.deepEqual(delivered, ["run tests"]);
  session.end("cleanup");
});

for (const timing of ["before", "during"]) {
  test(`EditorSession skips stale ready when the socket closes ${timing} attach`, async (t) => {
    const fake = fakeEngine();
    const gate = Promise.withResolvers<void>();
    fake.setAttachGate(gate.promise);
    const session = new EditorSession(
      baseOptions,
      () => {},
      undefined,
      () => fake.engine,
    );
    const socket = new FakeSocket();
    const grants = new Map<string, Grant>();
    session.show(
      socket as unknown as WebSocketHandle,
      makeTicket(),
      grants,
      async () => {},
    );
    if (timing === "during") {
      await fake.attachStarted;
      assert.deepEqual(fake.counts(), {
        attaches: 1,
        detaches: 1,
        disposed: 0,
      });
      assert.equal(fake.attached(), false);
    }
    socket.close();
    gate.resolve();
    await t.waitFor(() => assert.equal(fake.counts().detaches, 2));
    assert.equal(fake.attached(), false);
    assert.deepEqual(socket.sent, []);
    assert.equal(grants.size, 0);
    session.end("cleanup");
    session.end("again");
    assert.deepEqual(fake.counts(), {
      attaches: timing === "during" ? 1 : 0,
      detaches: 2,
      disposed: 1,
    });
  });
}
