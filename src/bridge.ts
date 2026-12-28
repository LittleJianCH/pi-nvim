import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep, posix } from "node:path";

export const BRIDGE_LIMITS = {
  maxLuaChars: 8192,
  maxIndex: 2147483647,
  maxPathChars: 4096,
  maxOpenFileBytes: 8 * 1024 * 1024,
  maxQuickfixItems: 100,
  maxQuickfixTextBytes: 1024,
} as const;

/** One-based inclusive line numbers and one-based byte columns. */
export type BridgeRequest =
  | { tool: "lua"; code: string }
  | { tool: "context" | "selection" | "buffers" | "diagnostics" | "diff" }
  | { tool: "buffer"; start?: number; end?: number; buffer?: number }
  | { tool: "jump" | "highlight"; line: number; column?: number; end?: number }
  | { tool: "open"; path: string; line?: number; column?: number }
  | {
      tool: "quickfix";
      items: { line: number; column?: number; text: string }[];
    };

// Normalize paths before sending them. Lua verifies containment again at
// point of use, including when resolving buffers opened by the human.
function checkInside(root: string, path: string) {
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    throw new Error("File outside editor root");
}
export async function prepareBridge(
  root: string,
  request: BridgeRequest,
  remote = false,
): Promise<BridgeRequest> {
  if (request.tool !== "open") return request;
  if (!request.path || /[\x00-\x1f]/.test(request.path))
    throw new Error("Invalid file path");
  if (remote) {
    // Only lexical checks here. Resolve links and inspect the file on target.
    const path = posix.resolve(root, request.path);
    if (!path.startsWith(root === "/" ? "/" : `${root}/`))
      throw new Error("File outside editor root");
    return { ...request, path };
  }
  const candidate = resolve(root, request.path);
  checkInside(root, candidate);
  const path = await realpath(candidate).catch(() => {
    throw new Error("Cannot resolve file");
  });
  checkInside(root, path);
  const info = await stat(path);
  if (
    /[\x00-\x1f]/.test(path) ||
    !info.isFile() ||
    info.size > BRIDGE_LIMITS.maxOpenFileBytes
  )
    throw new Error("Expected a regular file up to 8 MiB");
  return { ...request, path };
}
