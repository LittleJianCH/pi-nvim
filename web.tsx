import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  plugin,
  SettingsIcon,
  thingPage,
  useAction,
  useLinks,
  useMessages,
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
import {
  SessionParts,
  sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { FileSetting, FileInterceptor } from "./src/roam-files.tsx";
import {
  onFileRequested,
  connectFiles,
  unavailable,
  fileResult,
} from "./src/file-opener.ts";
import { Editor, messages, view } from "./contract.ts";
import styles from "./editor.module.css";
import { EditorClient } from "./src/editor-client.ts";
import { bindInput } from "./src/input.ts";
import { OverlayState } from "./src/overlay-state.ts";
import { Overlays } from "./src/overlays.tsx";
import { PROTOCOL_LIMITS, type Options } from "./src/protocol.ts";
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
  // Unlike header items, side commands mount in both standalone and embedded
  // Coding session areas, even before the first editor exists.
  self.contribute(SessionParts, [
    sidePart({
      token: plugin("pinvim.editor").sidePart<undefined>("open-files"),
      title: messages.message("title"),
      icon: NeovimIcon,
      opens: "open",
      component: FileSetting,
      commands: FileInterceptor,
    }),
  ]);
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
      <FileSetting />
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
  const [panel, setPanel] = useState<"settings" | "machine" | null>(null);
  const settings = panel === "settings";
  const machineOpen = panel === "machine";
  const machineButton = useRef<HTMLButtonElement>(null);
  const machinePanel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!machineOpen) return;
    const button = machineButton;
    const menu = machinePanel;
    menu.current?.focus({ preventScroll: true });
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
  }, [machineOpen]);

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
    if (!granted) return onFileRequested(thing, () => unavailable(thing));
    if (!target && !autoOpen)
      return onFileRequested(thing, () => setAutoOpen(true));
  }, [thing, granted, target, autoOpen]);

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
      unavailable(thing);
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

    let disconnectFiles: (() => void) | undefined;
    let opening: number | undefined;
    let revealTimer: number | undefined;
    function reveal() {
      window.clearTimeout(revealTimer);
      revealTimer = undefined;
      renderer.deferPaint(false);
      setStatus("");
    }
    function showWhenReady() {
      if (
        revealTimer !== undefined &&
        opening === undefined &&
        sentTheme &&
        renderer.hasFrame(sentTheme)
      )
        reveal();
    }

    const client = new EditorClient(
      { resume: target.resume },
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
        onAttempt: (retrying) => {
          window.clearTimeout(revealTimer);
          revealTimer = undefined;
          opening = undefined;
          renderer.deferPaint(true);
          setStatus(t(retrying ? "retry" : "connecting"));
        },
        onFileResult: (id, ok) => {
          fileResult(thing, id, ok);
          if (opening === id) {
            opening = undefined;
            showWhenReady();
          }
        },
        onReady: (readyOptions) => {
          lines = columns = 0;
          sentTheme = undefined;
          syncTheme();
          nativeBar = undefined;
          syncBar();
          setOptions(readyOptions);
          localStorage.setItem(key, JSON.stringify(readyOptions));
          sessionStorage.setItem(key, "open");
          resize();
          // Send palette and geometry before opening a file (which can trigger
          // costly filetype hooks). Never hide a blocking startup prompt forever.
          revealTimer = window.setTimeout(reveal, 2000);
          disconnectFiles?.();
          disconnectFiles = connectFiles(thing, {
            machine: readyOptions.machine ?? "",
            send: (file) => {
              if (revealTimer !== undefined) opening = file.id;
              client.send(file);
            },
          });
          showWhenReady();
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
          showWhenReady();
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
        onPromptResult: (result) => {
          setNotice(t(result));
          window.clearTimeout(noticeTimer);
          noticeTimer = window.setTimeout(
            () => setNotice(""),
            result === "promptSent" ? 2000 : 4500,
          );
        },
        onEnd: (reason, cleanExit, wasReady) => {
          window.clearTimeout(revealTimer);
          disconnectFiles?.();
          unavailable(thing);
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
      window.clearTimeout(revealTimer);
      window.clearTimeout(noticeTimer);
      setNotice("");
      disconnectFiles?.();
      client.dispose();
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
  if (autoOpen)
    return <output className={styles.loading}>{t("checking")}</output>;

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
          {status ? (
            <output className={styles.loading}>{status}</output>
          ) : (
            notice && <output className={styles.status}>{notice}</output>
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
