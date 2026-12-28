import { realpath, stat } from "node:fs/promises";
import { resolve, posix } from "node:path";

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

// The startup directory anchors relative paths, not file access.
export async function prepareBridge(
  root: string,
  request: BridgeRequest,
  remote = false,
): Promise<BridgeRequest> {
  if (request.tool !== "open") return request;
  if (!request.path || /[\x00-\x1f]/.test(request.path))
    throw new Error("Invalid file path");
  if (remote) return { ...request, path: posix.resolve(root, request.path) };
  const candidate = resolve(root, request.path);
  const path = await realpath(candidate).catch(() => {
    throw new Error("Cannot resolve file");
  });
  const info = await stat(path);
  if (
    /[\x00-\x1f]/.test(path) ||
    !info.isFile() ||
    info.size > BRIDGE_LIMITS.maxOpenFileBytes
  )
    throw new Error("Expected a regular file up to 8 MiB");
  return { ...request, path };
}
