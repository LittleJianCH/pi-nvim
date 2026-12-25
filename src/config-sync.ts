import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { posix as path } from "node:path";
import type { MachineStarter } from "./transport.ts";

const maxBytes = 8 * 1024 * 1024;
const maxPayload = 12 * 1024 * 1024;
const maxFiles = 2048;
const marker = ".pi-nvim-managed";
const ignoreName = ".pi-nvimignore";
const excluded =
  /^(?:\.git|\.hg|\.svn|node_modules|\.DS_Store|\.env(?:rc|\..*)?|\.ssh|\.aws|\.gnupg|\.netrc|\.npmrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\.(?:key|pem|p12|pfx|gpg|age|sw[op]|bak|so|dylib|dll)|.*~|.*(?:secret|credential|password|token|private|api[_.-]?key).*|local\.lua)$/i;

async function readFile(file: string, budget: number) {
  const fd = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error("Expected a single regular configuration file");
    if (stat.size > budget)
      throw new Error("Neovim configuration exceeds size limit");
    const bytes = Buffer.alloc(stat.size + 1);
    let n = 0;
    while (n < bytes.length) {
      const { bytesRead } = await fd.read(bytes, n, bytes.length - n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n !== stat.size) throw new Error("Configuration changed during sync");
    return bytes.subarray(0, n);
  } finally {
    await fd.close();
  }
}

// One glob per line; slashless patterns match a basename at any depth.
async function ignores(root: string) {
  const file = path.join(root, ignoreName);
  const stat = await lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (!stat) return [];
  if (!stat.isFile()) throw new Error("Invalid .pi-nvimignore");
  return (await readFile(file, 65536))
    .toString("utf8")
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"))
    .map((s) => s.replace(/\/$/, ""));
}

export async function snapshot(): Promise<{
  files: string[];
  payload: Uint8Array;
}> {
  const home = process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config");
  if (
    !path.isAbsolute(home) ||
    !(await lstat(home)).isDirectory() ||
    (await realpath(home)) !== path.resolve(home)
  )
    throw new Error(
      "Expected an absolute local configuration directory, not a symlink",
    );
  // Resolve the dotfiles link once; never follow links inside the snapshot.
  const root = await realpath(path.join(home, "nvim"));
  if (!(await lstat(root)).isDirectory())
    throw new Error("Expected a local nvim configuration directory");
  const patterns = await ignores(root);
  const entries: [string, string][] = [];
  let budget = maxBytes;
  async function visit(dir: string) {
    for await (const entry of await opendir(path.join(root, dir))) {
      const name = entry.name;
      const rel = dir ? `${dir}/${name}` : name;
      if (
        entry.isSymbolicLink() ||
        name === ignoreName ||
        name === marker ||
        excluded.test(name) ||
        patterns.some((p) =>
          path.matchesGlob(p.includes("/") ? rel : name, p.replace(/^\//, "")),
        )
      )
        continue;
      if (!entry.isFile() && !entry.isDirectory()) continue;
      if (
        /[\x00-\x1f\x7f\\\ufffd]/.test(name) ||
        rel.length > 1024 ||
        rel.split("/").length > 32
      )
        throw new Error("Invalid configuration path");
      const file = path.join(root, rel);
      if ((await realpath(file)) !== file)
        throw new Error("Configuration path changed during sync");
      if (entry.isDirectory()) {
        await visit(rel);
        continue;
      }
      if (entries.length >= maxFiles)
        throw new Error("Too many configuration files");
      const bytes = await readFile(file, budget);
      budget -= bytes.length;
      entries.push([rel, bytes.toString("base64")]);
    }
  }
  await visit("");
  if (!entries.length) throw new Error("No configuration files to sync");
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const payload = Buffer.from(JSON.stringify(entries));
  if (payload.length > maxPayload)
    throw new Error("Configuration payload exceeds size limit");
  return { files: entries.map(([file]) => file), payload };
}

// Never execute code from the project cwd, environment, or payload. Stage on
// the same filesystem; exchange directories atomically or leave the old one live.
const installer = String.raw`
import base64, ctypes, fcntl, hashlib, json, os, shutil, stat, sys, tempfile
from pathlib import Path

marker = '${marker}'

def check(ok, reason):
    if not ok:
        sys.exit(reason)

def digest(root):
    # Include directories so even unexpected empty folders prevent replacement.
    tree = hashlib.sha256(b'pi-nvim-v1')
    budget = ${maxBytes}
    def walk(folder):
        nonlocal budget
        for item in sorted(folder.iterdir()):
            if item == root / marker:
                continue
            mode = item.lstat()
            name = str(item.relative_to(root))
            tree.update(os.fsencode(name) + b'\0')
            if stat.S_ISDIR(mode.st_mode):
                tree.update(b'd')
                walk(item)
            else:
                budget -= mode.st_size
                check(stat.S_ISREG(mode.st_mode) and mode.st_nlink == 1 and budget >= 0, 'Unsafe or modified remote configuration')
                tree.update(b'f' + hashlib.sha256(item.read_bytes()).digest())
    walk(root)
    return b'pi-nvim-v1 ' + tree.hexdigest().encode()

def swap(src, dest):
    libc = ctypes.CDLL(None, use_errno=True)
    a, b = os.fsencode(src), os.fsencode(dest)
    if sys.platform == 'darwin':
        rc = libc.renamex_np(a, b, 2) # RENAME_SWAP
    else:
        rc = libc.renameat2(-100, a, -100, b, 2) # AT_FDCWD, RENAME_EXCHANGE
    check(rc == 0, 'Atomic configuration exchange failed')

os.umask(0o077)
raw = sys.stdin.buffer.read(${maxPayload + 1})
check(len(raw) <= ${maxPayload}, 'Configuration too large')
entries = json.loads(raw)
check(type(entries) is list and 0 < len(entries) <= ${maxFiles}, 'Invalid configuration')
base = Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config')
check(base.is_absolute() and base.resolve() == base, 'Unsafe remote configuration home (symlink or relative path)')
base.mkdir(mode=0o700, parents=True, exist_ok=True)
lock = os.open(base, os.O_DIRECTORY | os.O_NOFOLLOW)
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
dest = base / 'pi-nvim'
stage = Path(tempfile.mkdtemp(prefix='.pi-nvim-stage-', dir=base))
try:
    budget = ${maxBytes}
    for name, data in entries:
        parts = name.split('/')
        check(0 < len(parts) <= 32 and len(name) <= 1024 and parts[0] != marker and not any(p in ('', '.', '..') for p in parts) and '\\' not in name and name.isprintable(), 'Invalid configuration path')
        content = base64.b64decode(data, validate=True)
        budget -= len(content)
        check(budget >= 0, 'Configuration too large')
        file = stage / name
        file.parent.mkdir(parents=True, exist_ok=True)
        with file.open('xb') as out:
            out.write(content)
    signature = digest(stage)
    with (stage / marker).open('xb') as out:
        out.write(signature)
    if os.path.lexists(dest):
        check(stat.S_ISDIR(dest.lstat().st_mode), 'Unsafe remote pi-nvim directory')
        stamp = dest / marker
        check(os.path.lexists(stamp), 'Refusing to replace unmanaged remote configuration')
        info = stamp.lstat()
        check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size == len(signature) and stamp.read_bytes() == digest(dest), 'Remote configuration modified or unsafe; refusing to overwrite')
        swap(stage, dest)
    else:
        stage.rename(dest)
finally:
    if stage.exists():
        shutil.rmtree(stage)
`;

export async function install(
  start: MachineStarter,
  payload: Uint8Array,
): Promise<void> {
  if (!payload.length || payload.length > maxPayload)
    throw new Error("Invalid configuration payload size");
  let error = "";
  const proc = await start({
    argv: ["python3", "-I", "-S", "-c", installer],
    onStdout: () => {},
    onStderr: (bytes) => {
      if (error.length < 2048)
        error += Buffer.from(bytes.subarray(0, 2048 - error.length)).toString();
    },
  });
  try {
    proc.write(payload);
    proc.closeStdin();
  } catch (e) {
    proc.close();
    await proc.exited.catch(() => {});
    throw e;
  }
  const code = await proc.exited;
  if (code !== 0)
    throw new Error(`Configuration sync failed (${code}): ${error.trim()}`);
}
