import assert from "node:assert/strict";
import test from "node:test";
import { MachineChannel } from "../src/machine-server.ts";

test("machine link preserves bytes, EOF and process isolation across concurrent jobs", async () => {
  const link = new MachineChannel();
  const received: Uint8Array[] = [];
  const start = () =>
    link.start({
      argv: ["nvim", "--embed"],
      onStdout: (data) => received.push(data),
    });
  const opening = start();
  const second = start();
  const { id, data } = await link.pull("");
  const other = await link.pull("");
  assert.notEqual(id, other.id);
  assert.deepEqual(JSON.parse(data).argv, ["nvim", "--embed"]);
  link.push(id, JSON.stringify({ type: "started" }));
  link.push(other.id, JSON.stringify({ type: "error", message: "no program" }));
  await assert.rejects(second, /no program/);
  const proc = await opening;
  const payload = Buffer.alloc(220000, 255);
  payload[0] = 0;
  proc.write(payload);
  proc.closeStdin();
  for (;;) {
    const { data } = await link.pull(id);
    const msg = JSON.parse(data);
    if (msg.type === "eof") break;
    assert.equal(msg.type, "write");
    link.push(id, JSON.stringify({ ...msg, type: "stdout" }));
  }
  assert.deepEqual(Buffer.concat(received), payload);
  const pending = link.pull(id);
  link.close();
  await assert.rejects(proc.exited, /disconnected/);
  assert.equal(JSON.parse((await pending).data).type, "close");
  await assert.rejects(start(), /unavailable/);
});

test("machine link settles cleanly on early process exit and malformed worker packets", async () => {
  const link = new MachineChannel();
  const early = link.start({ argv: ["false"], onStdout: () => {} });
  const first = await link.pull("");
  link.push(first.id, JSON.stringify({ type: "exit", code: 1 }));
  await assert.rejects(early, /exited before startup/);

  const malformed = link.start({ argv: ["nvim"], onStdout: () => {} });
  const second = await link.pull("");
  link.push(second.id, "{not json");
  await assert.rejects(malformed, /Malformed worker packet/);
  link.close();
});
