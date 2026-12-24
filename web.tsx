import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  SettingsIcon,
  thingPage,
  useAction,
  useLinks,
  useMessages,
  useWorkspace,
  type ThingViewProps,
} from "@earendil-works/pi-roam/v1/web";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Editor, messages, view } from "./contract.ts";
import styles from "./editor.module.css";
import { EditorClient } from "./src/editor-client.ts";
import { bindInput } from "./src/input.ts";
import { OverlayState } from "./src/overlay-state.ts";
import { Overlays } from "./src/overlays.tsx";
import { PROTOCOL_LIMITS, type Options, type Sharing } from "./src/protocol.ts";
import { Renderer } from "./src/renderer.ts";
import type { EditorStatus } from "./src/status.ts";
import { Statusline } from "./src/statusline.tsx";
import { watchTheme } from "./src/theme.ts";

function NeovimIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path fill="#5E8CAF" d="M4 2h4v20H4z" />
      <path fill="#D88E7E" d="M8 6h4v4h4v8h-4v-4H8z" />
      <path fill="#E2B86B" d="M16 2h4v20h-4z" />
    </svg>
  );
}

export default defineFacet((_host, self) => {
  thingPage(self, Editor, {
    title: messages.message("title"),
    icon: NeovimIcon,
    views: [
      {
        id: view,
        title: messages.message("title"),
        area: "main",
        keepMounted: true,
        component: Page,
        read: [],
      },
    ],
  });
  self.contribute(Translations, messages.translations);
});

type Props = ThingViewProps<typeof Editor>;
type FontPrefs = {
  family: string;
  size: number;
  height: number;
  nativeBar: boolean;
  adaptive: boolean;
};

function Page(props: Props) {
  return <Workbench key={props.thing} {...props} />;
}

const defaults: Options = { cwd: "~", binary: "nvim", clean: false };
const initialFont: FontPrefs = {
  family: "",
  size: 14,
  height: 21,
  nativeBar: true,
  adaptive: true,
};

function load<T>(key: string, initial: T): T {
  try {
    return { ...initial, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
  } catch {
    return initial;
  }
}

// Page memory only, never local/session storage. A reload or another window
// cannot resume sharing. The server holds the mode, not the browser.
const parked = new Map<string, string>();

function SessionName({ workspace }: Pick<Props, "workspace">) {
  const place = useWorkspace(workspace, ["info"] as const);
  const { t } = useMessages(messages);
  if (place.kind !== "ready") return null;
  const name = place.held.data.info.name;
  return (
    <small title={name}>
      {t("session")}: {name}
    </small>
  );
}

function ConfigSync({
  held,
  machine,
  label,
  running = false,
  trigger,
}: Pick<Props, "held"> & {
  machine: string;
  label: string;
  running?: boolean;
  trigger?: Ref<() => void>;
}) {
  const { t } = useMessages(messages);
  const { overlap } = useAction(held);
  const remote = held.can.remote;
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<{ files: string[]; token: string }>();
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const request = useRef(0);

  async function review() {
    if (!remote || dialog.current?.open) return;
    const id = ++request.current;
    setNotice("");
    setPreview(undefined);
    dialog.current?.showModal();
    try {
      const result = await overlap((ctx) => remote.preview({ machine }, ctx));
      if (request.current !== id) return;
      if (result.kind === "failed") setNotice(result.error);
      else setPreview(result.value);
    } catch (err) {
      if (request.current === id) setNotice(String(err));
    }
  }

  async function confirm() {
    if (!remote || !preview || sending) return;
    const { token } = preview;
    setSending(true);
    setPreview(undefined);
    try {
      const result = await overlap((ctx) =>
        remote.sync({ machine, token }, ctx),
      );
      setNotice(result.kind === "failed" ? result.error : t("success"));
    } catch (err) {
      setNotice(String(err));
    } finally {
      setSending(false);
    }
  }

  useImperativeHandle(trigger, () => review);
  if (!remote) return null;
  return (
    <>
      {!running && (
        <button type="button" onClick={review}>
          {t("sync")}
        </button>
      )}
      <dialog
        ref={dialog}
        className={styles.review}
        aria-label={t("preview")}
        onCancel={(e) => {
          if (sending) e.preventDefault();
        }}
        onClose={() => {
          if (dialog.current?.open) return;
          request.current++;
          setPreview(undefined);
        }}
      >
        <strong>{t("preview")}</strong>
        <p>
          {t("destination")}: <bdi>{label || machine}</bdi>
        </p>
        {preview ? (
          <>
            <p>{t("warning")}</p>
            <ul>
              {preview.files.map((file) => (
                <li key={file}>
                  <bdi>{file}</bdi>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <output>{notice || t(sending ? "sending" : "loading")}</output>
        )}
        <footer>
          <button
            type="button"
            disabled={sending}
            onClick={() => dialog.current?.close()}
          >
            {notice ? t("done") : t("cancel")}
          </button>
          {preview && (
            <button
              type="button"
              disabled={!preview.files.length}
              onClick={confirm}
            >
              {t("confirm")}
            </button>
          )}
        </footer>
      </dialog>
    </>
  );
}

function StartupPreferences({
  held,
  draft,
  onChange,
}: Pick<Props, "held"> & {
  draft: Options;
  onChange: (next: Options) => void;
}) {
  const { t } = useMessages(messages);
  return (
    <details className={styles.preferences}>
      <summary>{t("startup")}</summary>
      {!draft.machine && (
        <label>
          {t("cwd")}
          <input
            value={draft.cwd}
            onChange={(e) => onChange({ ...draft, cwd: e.target.value })}
          />
        </label>
      )}
      <label>
        {t("binary")}
        <input
          value={draft.binary}
          onChange={(e) => onChange({ ...draft, binary: e.target.value })}
        />
      </label>
      <label>
        {t("config")}
        <select
          value={draft.clean ? "clean" : draft.synced ? "synced" : "native"}
          onChange={(e) =>
            onChange({
              ...draft,
              clean: e.target.value === "clean",
              synced: e.target.value === "synced",
            })
          }
        >
          <option value="native">{t("native")}</option>
          {draft.machine && <option value="synced">{t("synced")}</option>}
          <option value="clean">{t("clean")}</option>
        </select>
      </label>
      {draft.machine && draft.synced && (
        <ConfigSync
          key={draft.machine}
          held={held}
          machine={draft.machine}
          label={draft.label ?? ""}
        />
      )}
    </details>
  );
}

function SettingsPanel({
  cwd,
  font,
  onFontChange,
  onDetach,
  onClose,
  preferences,
}: {
  cwd: string;
  font: FontPrefs;
  onFontChange: (next: FontPrefs) => void;
  onDetach: () => void;
  onClose: () => void;
  preferences: ReactNode;
}) {
  const { t } = useMessages(messages);
  return (
    <div
      role="dialog"
      aria-label={t("settings")}
      className={styles.settings}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
      }}
    >
      <strong>{t("settings")}</strong>
      <small title={cwd}>{cwd}</small>
      {preferences}
      <label>
        {t("nativeBar")}
        <input
          type="checkbox"
          checked={font.nativeBar}
          onChange={(e) =>
            onFontChange({ ...font, nativeBar: e.target.checked })
          }
        />
      </label>
      <label>
        {t("adaptive")}
        <input
          type="checkbox"
          checked={font.adaptive}
          onChange={(e) =>
            onFontChange({ ...font, adaptive: e.target.checked })
          }
        />
      </label>
      <label>
        {t("family")}
        <input
          placeholder="Pi Roam"
          value={font.family}
          onChange={(e) => onFontChange({ ...font, family: e.target.value })}
        />
      </label>
      {(["size", "height"] as const).map((k) => (
        <label key={k}>
          {t(k)}{" "}
          <input
            type="range"
            min="10"
            max="40"
            value={font[k]}
            onChange={(e) =>
              onFontChange({ ...font, [k]: Number(e.target.value) })
            }
          />
          <output>{font[k]}</output>
        </label>
      ))}
      <footer>
        <button onClick={onDetach}>{t("detach")}</button>
        <button onClick={onClose}>{t("done")}</button>
      </footer>
    </div>
  );
}

function Workbench({ held, thing, workspace }: Props) {
  const { t } = useMessages(messages);
  const key = `pinvim.editor.${thing}`;
  const { overlap } = useAction(held);
  const use = held.can.use;
  const links = useLinks();
  const remote = held.can.remote;
  const [options, setOptions] = useState<Options>(() => load(key, defaults));
  // Keep next-start preferences separate from a running process's resume data.
  const nextKey = `${key}.next`;
  const [draft, setDraft] = useState<Options>(() => load(nextKey, options));
  function changeDraft(next: Options) {
    setDraft(next);
    localStorage.setItem(nextKey, JSON.stringify(next));
  }
  const syncConfig = useRef<() => void>(null);
  const [font, setFont] = useState<FontPrefs>(() =>
    load("pinvim.editor.font", initialFont),
  );
  const [overlays, setOverlays] = useState(() => new OverlayState());
  const [cell, setCell] = useState({ cellWidth: 8, cellHeight: 21 });
  const [metadata, setMetadata] = useState<EditorStatus>();
  const [canShare, setCanShare] = useState(false);
  const [sharing, setSharing] = useState<Sharing>("off");
  const [conflict, setConflict] = useState(false);
  const share = useRef<(mode: Sharing) => void>(() => {});
  const [panel, setPanel] = useState<"settings" | "agent" | "machine" | null>(
    null,
  );
  const settings = panel === "settings";
  const agent = panel === "agent";
  const accessLabel = `${t("agent")}: ${t(sharing)}`;
  const machineOpen = panel === "machine";
  const machineButton = useRef<HTMLButtonElement>(null);
  const machinePanel = useRef<HTMLDivElement>(null);
  const agentButton = useRef<HTMLButtonElement>(null);
  const accessPanel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!agent && !machineOpen) return;
    const button = agent ? agentButton : machineButton;
    const menu = agent ? accessPanel : machinePanel;
    if (machineOpen) menu.current?.focus({ preventScroll: true });
    menu.current
      ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      ?.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Node &&
        !menu.current?.contains(event.target) &&
        !button.current?.contains(event.target)
      )
        setPanel(null);
    };
    // A pane can move focus on press. Unmounting on focusin would swallow
    // the subsequent click. Only follow focus when tabbing out of the menu.
    const tabOut = (event: KeyboardEvent) => {
      if (event.key === "Tab")
        document.addEventListener("focusin", dismiss, {
          capture: true,
          once: true,
        });
    };
    const press = (event: PointerEvent) => {
      document.removeEventListener("focusin", dismiss, true);
      dismiss(event);
    };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("keydown", tabOut, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("keydown", tabOut, true);
      document.removeEventListener("focusin", dismiss, true);
    };
  }, [agent, machineOpen]);

  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState("");
  const [target, start] = useState<(Options & { resume: boolean }) | null>(
    () => (sessionStorage.getItem(key) ? { ...options, resume: true } : null),
  );
  const [autoOpen, setAutoOpen] = useState(!target);
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const refresh = useRef<() => void>(() => {});
  const current = useRef({ use, remote, overlap, font, draft });
  current.current = { use, remote, overlap, font, draft };
  const canRemote = !!remote;
  const granted = !!(target?.machine ? remote : use);

  useEffect(() => {
    if (!autoOpen || !granted || target) return;
    let active = true;
    async function resolveTarget() {
      const result = canRemote
        ? await current.current.overlap((ctx) =>
            current.current.remote!.target({}, ctx),
          )
        : undefined;
      if (!active) return;
      if (result?.kind === "failed") throw new Error(result.error);
      const session = result?.value;
      const machine = session?.machine || undefined;
      const saved =
        current.current.draft.machine === machine
          ? current.current.draft
          : defaults;
      const launch = session?.machine
        ? { ...saved, machine, label: session.label, cwd: session.folder }
        : saved;
      setDraft(launch);
      setOptions(launch);
      setAutoOpen(false);
      start({ ...launch, resume: !!session?.pinned });
    }
    void resolveTarget().catch((error) => {
      if (!active) return;
      setStatus(String(error));
      setAutoOpen(false);
    });
    return () => {
      active = false;
    };
  }, [autoOpen, granted, target, canRemote, workspace]);

  useEffect(() => {
    localStorage.setItem("pinvim.editor.font", JSON.stringify(font));
    refresh.current();
  }, [font]);

  function focusEditor() {
    const input =
      canvas.current?.tabIndex === 0 ? canvas.current : area.current;
    input?.focus({ preventScroll: true });
  }
  function closePanel() {
    setPanel(null);
    focusEditor();
  }

  useEffect(() => {
    if (!granted || !target) return;
    setSharing("off");
    setCanShare(false);
    setConflict(false);
    const el = host.current!;
    const grid = canvas.current!;
    const text = area.current!;

    function takeFocus() {
      const body = el.closest("[data-pane-body]");
      if (!body || !el.clientWidth || !el.clientHeight) return;
      const active = document.activeElement;
      const tab = active?.closest("[data-pane-tab]");
      if (
        active === body ||
        (tab &&
          tab.getAttribute("data-pane-tab") === body.getAttribute("data-pane"))
      )
        focusEditor();
    }
    document.addEventListener("focus", takeFocus, true);

    const binding = `${workspace}:${thing}`;
    const restoreToken = target.resume ? parked.get(binding) : undefined;
    parked.delete(binding);

    let overlay: OverlayState;
    let noticeTimer: number | undefined;
    let nativeBar: boolean | undefined;
    let lines = 0;
    let columns = 0;
    let scheme: "light" | "dark";
    let sentTheme: "light" | "dark" | "native" | undefined;

    const renderer = new Renderer(grid, (x, y) => {
      text.style.left = `var(--nvim-ime-x, ${x}px)`;
      text.style.top = `var(--nvim-ime-y, ${y}px)`;
    });

    const client = new EditorClient(
      { resume: target.resume, restoreToken },
      {
        connectUrl: async (resume) => {
          const { machine, cwd, binary, clean, synced } = target;
          const result = await current.current.overlap((ctx) =>
            machine
              ? current.current.remote!.connectMachine(
                  { machine, cwd, binary, clean, synced: !!synced, resume },
                  ctx,
                )
              : current.current.use!.connect(
                  { cwd, binary, clean, resume },
                  ctx,
                ),
          );
          if (result.kind === "failed")
            return { ok: false, error: result.error };
          const url = new URL(result.value.url, location.href);
          url.protocol = url.protocol.replace("http", "ws");
          return { ok: true, url: url.toString() };
        },
        onConnected: () => {
          overlay = new OverlayState();
          setOverlays(overlay);
        },
        getCommandLine: () => overlay.getSnapshot().commands.at(-1),
        onAttempt: (retrying) =>
          setStatus(t(retrying ? "retry" : "connecting")),
        onReady: (readyOptions, shareable) => {
          lines = columns = 0;
          sentTheme = undefined;
          syncTheme();
          nativeBar = undefined;
          syncBar();
          setStatus("");
          setOptions(readyOptions);
          setCanShare(shareable);
          localStorage.setItem(key, JSON.stringify(readyOptions));
          sessionStorage.setItem(key, "open");
          resize();
          // A dedicated editor may restore focus on reload. In split view,
          // never take it from the chat composer or a neighbouring pane.
          if (
            document.activeElement === document.body ||
            (!el.closest("[data-pane-body]") &&
              !document.activeElement?.matches(
                "input, textarea, button, [contenteditable=true]",
              ))
          )
            focusEditor();
          else takeFocus();
        },
        onRedraw: (events) => {
          const flushed = renderer.redraw(events);
          overlay.redraw(events);
          if (!flushed) return;
          // Follow Neovim, not guessed mappings. Never reclaim focus from a
          // settings panel, the chat composer or another editor during redraw.
          const commands =
            /^(normal|visual|visual_select|operator)$/.test(
              renderer.modeName,
            ) && !overlay.getSnapshot().commands.length;
          if (commands !== (grid.tabIndex === 0)) {
            grid.tabIndex = commands ? 0 : -1;
            text.tabIndex = commands ? -1 : 0;
            if (
              document.activeElement === grid ||
              document.activeElement === text
            )
              focusEditor();
          }
        },
        onStatusline: (value) => {
          if (nativeBar) setMetadata(value);
        },
        onEligibility: (shareable) => {
          setCanShare(shareable);
          if (!shareable) setSharing("off");
        },
        onSharing: (mode, hasConflict) => {
          setSharing(mode);
          setConflict(hasConflict);
          if (!hasConflict && accessPanel.current) closePanel();
        },
        onPromptResult: (result) => {
          setNotice(t(result));
          window.clearTimeout(noticeTimer);
          noticeTimer = window.setTimeout(
            () => setNotice(""),
            result === "promptSent" ? 2000 : 4500,
          );
        },
        onDisconnected: () => {
          setCanShare(false);
          setSharing("off");
        },
        onEnd: (reason, cleanExit, wasReady) => {
          sessionStorage.removeItem(key);
          setStatus(reason);
          setPanel(null);
          start(null);
          if (wasReady && cleanExit) {
            // Thing views have no close callback. Use only this thing's tab,
            // never the currently focused pane (which may be another editor).
            const id = CSS.escape(`thing:${thing}`);
            const close = el.ownerDocument.querySelector<HTMLButtonElement>(
              `[data-pane-close="${id}"], [data-coding-chip-close="${id}"]`,
            );
            if (close) close.click();
            else if (!el.closest("[data-pane-body]"))
              links.replace({ kind: "workspace", workspace });
          }
        },
      },
    );

    const checkDisk = (event: Event) => {
      if (
        event instanceof FocusEvent &&
        (event.relatedTarget === grid || event.relatedTarget === text)
      )
        return;
      if (document.activeElement === text || document.activeElement === grid)
        client.send({ type: "focus" });
    };
    grid.addEventListener("focus", checkDisk);
    text.addEventListener("focus", checkDisk);
    window.addEventListener("focus", checkDisk);

    share.current = (mode) => client.setSharing(mode);

    const stopTheme = watchTheme(el, (value) => {
      scheme = value;
      syncTheme();
    });

    function syncTheme() {
      const mode = current.current.font.adaptive ? scheme : "native";
      if (!client.isReady || mode === sentTheme) return;
      client.send({ type: "theme", mode });
      sentTheme = mode;
    }

    function resize() {
      if (!el.clientWidth || !el.clientHeight) return;
      takeFocus();
      const cols = Math.max(
        PROTOCOL_LIMITS.minCols,
        Math.min(
          PROTOCOL_LIMITS.maxCols,
          Math.floor(el.clientWidth / renderer.cellWidth),
        ),
      );
      const rows = Math.max(
        PROTOCOL_LIMITS.minRows,
        Math.min(
          PROTOCOL_LIMITS.maxRows,
          Math.floor(el.clientHeight / renderer.cellHeight),
        ),
      );
      if (!client.isReady || (columns === cols && lines === rows)) return;
      columns = cols;
      lines = rows;
      client.send({ type: "resize", cols, rows });
    }

    function syncBar() {
      if (!client.isReady || nativeBar === current.current.font.nativeBar)
        return;
      nativeBar = current.current.font.nativeBar;
      setMetadata(undefined);
      client.send({ type: "statusline", enabled: nativeBar });
    }

    refresh.current = () => {
      syncBar();
      const f = current.current.font;
      const family = f.family.trim() || getComputedStyle(el).fontFamily;
      renderer.configure(family, f.size, Math.max(f.size, f.height));
      syncTheme();
      text.style.fontSize = f.size + "px";
      el.style.setProperty("--nvim-family", family);
      setCell({
        cellWidth: renderer.cellWidth,
        cellHeight: renderer.cellHeight,
      });
      resize();
    };
    refresh.current();

    const loaded = () => refresh.current();
    document.fonts.addEventListener("loadingdone", loaded);
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    const unbind = bindInput(
      el,
      text,
      grid,
      () => [renderer.cellWidth, renderer.cellHeight],
      (msg) => client.send(msg),
    );
    client.start();

    return () => {
      window.clearTimeout(noticeTimer);
      setNotice("");
      share.current = () => {};
      const token = client.dispose(!!sessionStorage.getItem(key));
      if (token) parked.set(binding, token);
      grid.removeEventListener("focus", checkDisk);
      text.removeEventListener("focus", checkDisk);
      window.removeEventListener("focus", checkDisk);
      observer.disconnect();
      document.removeEventListener("focus", takeFocus, true);
      document.fonts.removeEventListener("loadingdone", loaded);
      stopTheme();
      unbind();
      renderer.dispose();
      refresh.current = () => {};
    };
  }, [key, target, granted, workspace]);

  if (!granted) return <p>{t("denied")}</p>;
  if (autoOpen) return <p>{t("checking")}</p>;

  const preferences = (
    <StartupPreferences held={held} draft={draft} onChange={changeDraft} />
  );
  const machineName = options.label || options.machine;
  const machineControl = options.machine && (
    <button
      type="button"
      data-nvim-machine=""
      ref={machineButton}
      className={styles.machine}
      title={`${machineName} · ${options.cwd}`}
      aria-expanded={machineOpen}
      aria-haspopup="dialog"
      onClick={() => (machineOpen ? closePanel() : setPanel("machine"))}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      >
        <rect x="1.5" y="2.5" width="13" height="9" rx="1.5" />
        <path d="M8 12v2m-4 0h8" />
      </svg>
      <bdi>{machineName}</bdi>
    </button>
  );

  return (
    <section
      data-nvim-editor=""
      data-machine={!!target && !!options.machine}
      onKeyDownCapture={(e) => {
        if (
          syncConfig.current &&
          (e.metaKey || e.ctrlKey) &&
          e.shiftKey &&
          !e.altKey &&
          e.key.toLowerCase() === "u"
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) syncConfig.current();
        }
      }}
      data-sharing={sharing}
      data-statusline={!!(target && font.nativeBar && metadata)}
      data-ready={!!target && !status}
      data-main-foot={target ? "" : undefined}
      className={styles.editor}
    >
      {!target ? (
        <div className={styles.recovery}>
          <output>{status}</output>
          <button onClick={() => setAutoOpen(true)}>{t("reconnect")}</button>
          {preferences}
        </div>
      ) : (
        <>
          <div
            ref={host}
            className={styles.screen}
            onPointerDown={() => setPanel(null)}
          >
            <canvas ref={canvas} tabIndex={0} aria-label="Neovim commands" />
            <Overlays state={overlays} {...cell} />
            <textarea
              ref={area}
              tabIndex={-1}
              aria-label="Neovim input"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
          {font.nativeBar && metadata ? (
            <Statusline value={metadata}>{machineControl}</Statusline>
          ) : (
            machineControl
          )}
          {options.machine && !status && options.synced && (
            <ConfigSync
              key={options.machine}
              held={held}
              machine={options.machine}
              label={options.label ?? ""}
              running
              trigger={syncConfig}
            />
          )}
          {machineOpen && options.machine && (
            <div
              role="dialog"
              ref={machinePanel}
              tabIndex={-1}
              className={`${styles.settings} ${styles.machineInfo}`}
              aria-label={machineName}
              onKeyDown={(e) => {
                if (e.key === "Escape") closePanel();
              }}
            >
              <strong>{machineName}</strong>
              <bdi>{options.cwd}</bdi>
              {!status && options.synced && (
                <button
                  type="button"
                  aria-keyshortcuts="Meta+Shift+U Control+Shift+U"
                  title="⌘/Ctrl+Shift+U"
                  onClick={() => {
                    closePanel();
                    syncConfig.current?.();
                  }}
                >
                  {t("sync")}
                </button>
              )}
            </div>
          )}
          {(status || notice) && (
            <output className={styles.status}>{status || notice}</output>
          )}
          <button
            ref={agentButton}
            className={`${styles.chip} ${styles.badge}`}
            aria-label={accessLabel}
            title={accessLabel}
            aria-expanded={agent}
            aria-haspopup="dialog"
            onClick={() => (agent ? closePanel() : setPanel("agent"))}
            onKeyDown={(e) => {
              if (agent && e.key === "Escape") closePanel();
            }}
          >
            PI{sharing === "navigate" ? " ↗" : ""}
          </button>
          {agent && (
            <div
              ref={accessPanel}
              role="dialog"
              aria-label={t("agent")}
              className={`${styles.settings} ${styles.access}`}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") closePanel();
              }}
            >
              <strong>{t("agent")}</strong>
              {canShare ? (
                <>
                  <SessionName workspace={workspace} />
                  {(["off", "read", "navigate"] as const).map((mode) => (
                    <button
                      key={mode}
                      aria-pressed={sharing === mode}
                      onClick={() =>
                        sharing === mode ? closePanel() : share.current(mode)
                      }
                    >
                      <span aria-hidden="true">
                        {sharing === mode ? "✓" : ""}
                      </span>
                      {t(mode)}
                    </button>
                  ))}
                  {conflict && <p role="alert">{t("conflict")}</p>}
                  <p>{t("notice")}</p>
                  <small title={options.cwd}>{options.cwd}</small>
                  {preferences}
                </>
              ) : (
                <p>{t("outside")}</p>
              )}
            </div>
          )}
          <button
            aria-label={t("settings")}
            title={t("settings")}
            aria-expanded={settings}
            className={styles.trigger}
            onClick={() => (settings ? closePanel() : setPanel("settings"))}
          >
            <SettingsIcon />
          </button>
          {settings && (
            <SettingsPanel
              cwd={options.cwd}
              font={font}
              onFontChange={setFont}
              onDetach={() => {
                sessionStorage.removeItem(key);
                setStatus(t("detached"));
                setPanel(null);
                start(null);
              }}
              onClose={closePanel}
              preferences={preferences}
            />
          )}
        </>
      )}
    </section>
  );
}
