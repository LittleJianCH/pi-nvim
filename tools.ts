import {
  arr,
  type Context,
  type Ctx,
  forbidden,
  int,
  invalid,
  type JsonValue,
  map,
  obj,
  opt,
  type PiRoamPrincipal,
  str,
  ThingId,
  ThingsList,
  unknown,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
  answered,
  defineTool,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { Editor } from "./contract.ts";
import { BRIDGE_LIMITS, type BridgeRequest } from "./src/bridge.ts";

// Never use getThingWith here: it falls back to opening a thing at its own
// place. Start from this worker's session even for an explicit editor ID.
async function sharedEditors(ctx: Ctx<PiRoamPrincipal>, requested?: ThingId) {
  if (ctx.principal?.kind !== "worker")
    throw forbidden("Expected a session worker");
  const workspace = ctx.principal.session;
  const list = await ctx.get(ThingsList, {
    workspace,
    kind: Editor.name,
    from: "",
  });
  const watch = await list.list.watch(ctx);
  const { rows } = watch.value;
  await watch.stop();
  const shared = [];
  for (const row of rows) {
    if (
      row.from !== null ||
      row.hidden ||
      row.kind !== Editor.name ||
      !row.ticks.includes("agent")
    )
      continue;
    if (requested !== undefined && requested !== row.thing) continue;
    const ref = await ctx.get(Editor.contract, { workspace, thing: row.thing });
    const agent = withTicks(ref, "agent");
    if (!agent) continue;
    const status = await agent.bridge(
      { request: JSON.stringify({ tool: "status" }) },
      ctx,
    );
    const info = JSON.parse(status.result);
    if (info?.shared === true)
      shared.push({
        editor: row.thing,
        name: row.name,
        agent,
        ...(info.machine
          ? {
              machine: info.machine as string,
              machineName: info.machineName as string,
            }
          : {}),
      });
  }
  return shared;
}

function run(
  context: Context,
  editor: ThingId | undefined,
  request: BridgeRequest,
) {
  return chord(async (ctx) => {
    const [one, other] = await sharedEditors(ctx, editor);
    if (!one)
      throw forbidden(
        "No matching Neovim editor open in this session. Ask the owner to open it here.",
      );
    if (other)
      throw invalid(
        "args",
        "Multiple open editors: choose an editor ID from editors({}).",
      );
    const { result } = await one.agent.bridge(
      { request: JSON.stringify(request) },
      ctx,
    );
    return answered(JSON.parse(result) as Record<string, JsonValue>);
  }, context);
}

const editor = opt(ThingId);
const position = int({ min: 1, max: BRIDGE_LIMITS.maxIndex });
const column = opt(position);
const end = opt(position);

function read(
  tool: "context" | "selection" | "buffers" | "diagnostics" | "diff",
  description: string,
) {
  return defineTool({
    name: tool,
    description,
    parameters: obj({ editor }),
    structuredOutputSchema: map(unknown()),
    replay: "safe",
    execute: ({ editor }, _api, context) => run(context, editor, { tool }),
  });
}

function point(tool: "jump" | "highlight", description: string) {
  return defineTool({
    name: tool,
    description,
    parameters: obj({ editor, line: position, column, end }),
    structuredOutputSchema: map(unknown()),
    execute: ({ editor, ...args }, _api, context) =>
      run(context, editor, { ...args, tool }),
  });
}

export function editorTools() {
  return [
    defineTool({
      name: "editors",
      description: "List Neovim editors currently open in this session.",
      parameters: obj({}),
      structuredOutputSchema: obj({
        editors: arr(
          obj({
            editor: ThingId,
            name: str(),
            machine: opt(str()),
            machineName: opt(str()),
          }),
        ),
      }),
      replay: "safe",
      execute: (_args, _api, context) =>
        chord(async (ctx) => {
          const editors = (await sharedEditors(ctx)).map(
            ({ agent: _, ...details }) => details,
          );
          return answered({ editors });
        }, context),
    }),
    read(
      "context",
      "Read current buffer metadata, mode, cursor position and any active selection range.",
    ),
    read(
      "selection",
      "Read the active visual selection as {start, end, mode, text}.",
    ),
    read(
      "buffers",
      "List eligible buffers and their numbers as {buffers, truncated}.",
    ),
    read(
      "diagnostics",
      "Read {diagnostics, truncated} for the current buffer.",
    ),
    read(
      "diff",
      "Compare the current buffer with the file on disk. Returns {diff, truncated}.",
    ),
    defineTool({
      name: "buffer",
      description:
        "Read {buffer, path, start, end, lines, truncated} from a loaded buffer (current by default). Continue at end + 1 if truncated.",
      parameters: obj({
        editor,
        buffer: opt(position),
        start: opt(position),
        end,
      }),
      structuredOutputSchema: map(unknown()),
      replay: "safe",
      execute: ({ editor, ...args }, _api, context) =>
        run(context, editor, { ...args, tool: "buffer" }),
    }),
    point("jump", "Move the cursor in the current buffer."),
    point(
      "highlight",
      "Move the cursor and briefly highlight a line or range in the current buffer.",
    ),
    defineTool({
      name: "lua",
      description:
        "Run Lua with full Neovim process privileges in the connected editor. Use vim.api or vim.cmd for splits, edits and other operations. Return one JSON-compatible value (up to 64 KiB) as {value}. Do not retry side effects on timeout.",
      parameters: obj({
        editor,
        code: str({ min: 1, max: BRIDGE_LIMITS.maxLuaChars }),
      }),
      structuredOutputSchema: map(unknown()),
      execute: ({ editor, code }, _api, context) =>
        run(context, editor, { tool: "lua", code }),
    }),
    defineTool({
      name: "open",
      description:
        "Open an existing regular file (up to 8 MiB), optionally at a position. Paths may be absolute or relative to the editor startup directory.",
      parameters: obj({
        editor,
        path: str({ min: 1, max: BRIDGE_LIMITS.maxPathChars }),
        line: opt(position),
        column,
      }),
      structuredOutputSchema: map(unknown()),
      execute: ({ editor, ...args }, _api, context) =>
        run(context, editor, { ...args, tool: "open" }),
    }),
    defineTool({
      name: "quickfix",
      description:
        "Set quickfix entries for the current buffer. Returns {count}.",
      parameters: obj({
        editor,
        items: arr(
          obj({
            line: position,
            column,
            text: str({ min: 1, max: BRIDGE_LIMITS.maxQuickfixTextBytes }),
          }),
          { max: BRIDGE_LIMITS.maxQuickfixItems },
        ),
      }),
      structuredOutputSchema: map(unknown()),
      execute: ({ editor, items }, _api, context) =>
        run(context, editor, { tool: "quickfix", items }),
    }),
  ];
}
