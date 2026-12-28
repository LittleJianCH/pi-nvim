import { BRIDGE_LIMITS, type BridgeRequest } from "./bridge.ts";

/** A session-local bridge exists only while its editor view is connected. */
export interface Grant {
  workspace: string;
  machine?: string;
  machineName?: string;
  active: () => boolean;
  invoke: (
    request: BridgeRequest,
    authorized: () => boolean,
  ) => Promise<unknown>;
}

// Validate the bridge protocol. The lua tool itself has full Neovim access.
function index(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > BRIDGE_LIMITS.maxIndex
  )
    throw Error("Expected a positive line, column or buffer number");
  return value;
}
function optional(value: unknown) {
  return value === undefined ? undefined : index(value);
}
export function decodeRequest(m: Record<string, unknown>): BridgeRequest {
  const tool = m.tool;
  switch (tool) {
    case "context":
    case "buffers":
    case "diagnostics":
    case "selection":
    case "diff":
      return { tool };
    case "buffer":
      return {
        tool,
        buffer: optional(m.buffer),
        start: optional(m.start),
        end: optional(m.end),
      };
  }
  switch (tool) {
    case "lua":
      if (
        typeof m.code === "string" &&
        m.code.length > 0 &&
        m.code.length <= BRIDGE_LIMITS.maxLuaChars
      )
        return { tool, code: m.code };
      break;
    case "jump":
    case "highlight":
      return {
        tool,
        line: index(m.line),
        column: optional(m.column),
        end: optional(m.end),
      };
    case "open":
      if (
        typeof m.path === "string" &&
        m.path.length <= BRIDGE_LIMITS.maxPathChars
      )
        return {
          tool,
          path: m.path,
          line: optional(m.line),
          column: optional(m.column),
        };
      break;
    case "quickfix":
      if (
        Array.isArray(m.items) &&
        m.items.length <= BRIDGE_LIMITS.maxQuickfixItems
      )
        return {
          tool,
          items: m.items.map((i) => {
            if (
              !i ||
              typeof i.text !== "string" ||
              !i.text.length ||
              Buffer.byteLength(i.text) > BRIDGE_LIMITS.maxQuickfixTextBytes ||
              /[\x00-\x1f]/.test(i.text)
            )
              throw Error("Invalid quickfix entry");
            return {
              text: i.text,
              line: index(i.line),
              column: optional(i.column),
            };
          }),
        };
  }
  throw Error("Invalid editor request");
}

export async function invokeShared(
  grants: Map<string, Grant>,
  thing: string,
  workspace: string,
  request: string,
  allowed: () => boolean,
) {
  const m = JSON.parse(request);
  const grant = grants.get(thing);
  const valid = () =>
    grant !== undefined &&
    grants.get(thing) === grant &&
    grant.workspace === workspace &&
    grant.active() &&
    allowed();
  if (m?.tool === "status")
    return valid() && grant?.machine
      ? { shared: true, machine: grant.machine, machineName: grant.machineName }
      : { shared: valid() };
  if (!grant || !valid()) throw Error("Editor not shared with this session");
  try {
    return await grant.invoke(decodeRequest(m), valid);
  } finally {
    if (!valid()) throw Error("Editor access revoked");
  }
}
