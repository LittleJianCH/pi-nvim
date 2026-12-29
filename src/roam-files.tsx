import type { SessionId, ThingId } from "@earendil-works/pi-roam/v1";
import {
  type SidePartToken,
  plugin,
  slotOf,
  useHost,
  useMe,
  useWorkspace,
  useManagedThings,
  useAction,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { FilePane } from "@earendil-works/pi-roam/v1/web/files";
import {
  useSessionSide,
  type SideOpenOptions,
  type SessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef } from "react";
import { Editor, messages } from "../contract.ts";
import {
  preference,
  canTryEditor,
  chipLine,
  openFile,
  running,
} from "./file-opener.ts";

// Private pi.files convention (1.11): file-links sets this before side.open.
const askedLines = plugin("pi.files").pageSlot<
  { line: number; reveal: boolean } | undefined
>("asked-line", { initial: undefined });
const here = { from: "here" } as const;
const empty = [] as const;
export function FileSetting() {
  const { t } = useMessages(messages);
  return (
    <label>
      {t("openFiles")}
      <input
        type="checkbox"
        defaultChecked={localStorage.getItem(preference) !== "off"}
        onChange={(e) =>
          localStorage.setItem(preference, e.target.checked ? "on" : "off")
        }
      />
    </label>
  );
}
export function FileInterceptor({ session }: { session: SessionId }) {
  const me = useMe();
  const side = useSessionSide();
  return me?.kind === "person" && me.owner && side ? (
    <Install key={session} session={session} side={side} />
  ) : null;
}
function Install({ session, side }: { session: SessionId; side: SessionSide }) {
  const host = useHost();
  const managed = useManagedThings(session, here);
  const hold = useWorkspace(session, empty);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const { overlap } = useAction(held);
  const make = held?.can.make;
  const current = useRef({ managed, make, overlap });
  useLayoutEffect(() => {
    current.current = { managed, make, overlap };
  }, [managed, make, overlap]);
  useLayoutEffect(() => {
    const original = side.open;
    if (
      typeof original !== "function" ||
      !Object.getOwnPropertyDescriptor(side, "open")?.writable
    )
      return;
    let creating: Promise<ThingId> | undefined;
    let last: AbortController | undefined;
    let live = true;
    // Pi 1.11 strips :line before resolving an answer chip asynchronously.
    // Keep the label for this press only; FileLinks' explicit slot wins.
    let pending: { label: string; until: number } | undefined;
    function capture(event: MouseEvent) {
      pending = undefined;
      if (!(event.target instanceof Element)) return;
      const chip = event.target.closest("[data-mention-open]");
      if (
        !chip ||
        chip
          .closest("[data-transcript-session]")
          ?.getAttribute("data-transcript-session") !== session
      )
        return;
      const label = chip.querySelector('[data-file-chip="said"]')?.textContent;
      if (label?.startsWith("@"))
        pending = { label: label.slice(1), until: performance.now() + 10000 };
    }
    function editor(machine: string) {
      const { managed, make, overlap } = current.current;
      if (managed.kind !== "ready") return;
      const ids = managed.rows
        .filter((row) => row.kind === Editor.name)
        .map((row) => row.thing);
      if (ids.length) return ids.find((id) => running(id, machine)) ?? ids[0];
      if (!make) return;
      return (creating ??= overlap((ctx) =>
        make.makeThing({ kind: Editor.name, name: "Neovim", input: {} }, ctx),
      )
        .then((result) => {
          if (result.kind === "failed") throw Error(result.error);
          return result.value.thing;
        })
        .finally(() => {
          creating = undefined;
        }));
    }
    const patched: SessionSide["open"] = (
      target: ThingId | Pick<SidePartToken<unknown>, "part">,
      value?: unknown,
      options?: SideOpenOptions,
    ) => {
      const native = () =>
        Reflect.apply(original, side, [target, value, options]);
      if (
        !live ||
        typeof target === "string" ||
        target?.part !== FilePane.part ||
        options?.focus === false
      )
        return native();
      const click = pending;
      pending = undefined;
      last?.abort();
      const { signal } = (last = new AbortController());
      const spot = value as { machine: string; path: string } | undefined;
      if (
        typeof spot?.machine !== "string" ||
        typeof spot.path !== "string" ||
        !canTryEditor(spot.path)
      )
        return native();
      try {
        if (localStorage.getItem(preference) === "off") return native();
        const { machine, path } = spot;
        const slot = slotOf(host, askedLines, `${machine} ${path}`);
        const ask = slot.read();
        const line = ask?.reveal
          ? ask.line
          : click && performance.now() <= click.until
            ? chipLine(click.label, path)
            : undefined;
        if (
          line !== undefined &&
          (!Number.isInteger(line) || line < 1 || line > 2147483647)
        )
          return native();
        const selected = editor(machine);
        if (!selected) return native();
        if (line !== undefined) slot.set(undefined);
        const fallback = () => {
          if (signal.aborted) return;
          if (line !== undefined) slot.set({ line, reveal: true });
          native();
        };
        void Promise.resolve(selected)
          .then((thing) => {
            if (signal.aborted) return;
            original.call(side, thing);
            openFile(
              thing,
              { machine, path, ...(line !== undefined && { line }) },
              signal,
              fallback,
            );
          })
          .catch(fallback);
      } catch {
        native();
      }
    };
    side.open = patched;
    document.addEventListener("click", capture, true);
    return () => {
      document.removeEventListener("click", capture, true);
      live = false;
      last?.abort();
      if (side.open === patched) side.open = original;
    };
  }, [side, host, session]);
  return null;
}
