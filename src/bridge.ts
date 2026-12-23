import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** One-based inclusive line numbers and one-based byte columns. */
export type BridgeRequest =
  | { tool: "context" | "selection" | "buffers" | "diagnostics" | "diff" }
  | { tool: "buffer"; start?: number; end?: number; buffer?: number }
  | { tool: "jump" | "highlight"; line: number; column?: number; end?: number }
  | { tool: "open"; path: string; line?: number; column?: number }
  | {
      tool: "quickfix";
      items: { line: number; column?: number; text: string }[];
    };

// Never send the caller's path to Neovim. Lua verifies containment again at
// point of use, including when resolving buffers opened by the human.
function checkInside(root: string, path: string) {
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    throw new Error("File outside editor root");
}
export async function prepareBridge(
  root: string,
  request: BridgeRequest,
): Promise<BridgeRequest> {
  if (request.tool !== "open") return request;
  if (!request.path || /[\x00-\x1f]/.test(request.path))
    throw new Error("Invalid file path");
  const candidate = resolve(root, request.path);
  checkInside(root, candidate);
  const path = await realpath(candidate).catch(() => {
    throw new Error("Cannot resolve file");
  });
  checkInside(root, path);
  const info = await stat(path);
  if (/[\x00-\x1f]/.test(path) || !info.isFile() || info.size > 8 * 1024 * 1024)
    throw new Error("Expected a regular file up to 8 MiB");
  return { ...request, path };
}
