import { Statusline } from "./src/statusline.tsx";
import type { EditorStatus } from "./src/status.ts";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  SettingsIcon,
  thingPage,
  useAction,
  useMessages,
  useWorkspace,
  type ThingViewProps,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { Editor, view, messages } from "./contract.ts";
import { OverlayState } from "./src/overlay-state.ts";
import { Overlays } from "./src/overlays.tsx";
import { watchTheme } from "./src/theme.ts";
import { Renderer } from "./src/renderer.ts";
import { bindInput } from "./src/input.ts";
import type { Frame, Options, Request, Sharing } from "./src/protocol.ts";
import styles from "./editor.module.css";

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
function Page(props: Props) {
  return <Workbench key={props.thing} {...props} />;
}
const defaults = { cwd: "~", binary: "nvim", clean: false };
const initialFont = {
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
function Workbench({ held, thing, workspace }: Props) {
  const { t } = useMessages(messages);
  const key = `pinvim.editor.${thing}`;
  const { overlap } = useAction(held);
  const use = held.can.use;
  const [options, setOptions] = useState(() => load(key, defaults));
  const [font, setFont] = useState(() =>
    load("pinvim.editor.font", initialFont),
  );
  const [overlays, setOverlays] = useState(() => new OverlayState());
  const [cell, setCell] = useState({ cellWidth: 8, cellHeight: 21 });
  const [metadata, setMetadata] = useState<EditorStatus>();
  const [canShare, setCanShare] = useState(false);
  const [sharing, setSharing] = useState<Sharing>("off");
  const [conflict, setConflict] = useState(false);
  const share = useRef<(mode: Sharing) => void>(() => {});
  const [panel, setPanel] = useState<"settings" | "agent" | null>(null);
  const settings = panel === "settings";
  const agent = panel === "agent";
  const accessLabel = `${t("agent")}: ${t(sharing)}`;
  const agentButton = useRef<HTMLButtonElement>(null);
  const accessPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!agent) return;
    accessPanel.current
      ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      ?.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Node &&
        !accessPanel.current?.contains(event.target) &&
        !agentButton.current?.contains(event.target)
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
  }, [agent]);
  const [status, setStatus] = useState("");
  const [target, start] = useState<(Options & { resume: boolean }) | null>(
    () => (sessionStorage.getItem(key) ? { ...options, resume: true } : null),
  );
  const host = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    area = useRef<HTMLTextAreaElement>(null);
  const refresh = useRef<() => void>(() => {});
  const current = useRef({ use, overlap, font });
  current.current = { use, overlap, font };
  useEffect(() => {
    localStorage.setItem("pinvim.editor.font", JSON.stringify(font));
    refresh.current();
  }, [font]);
  function closePanel() {
    setPanel(null);
    area.current?.focus({ preventScroll: true });
  }
  const granted = !!use;
  useEffect(() => {
    if (!granted || !target) return;
    setSharing("off");
    setCanShare(false);
    setConflict(false);
    const el = host.current!,
      text = area.current!;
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
        text.focus({ preventScroll: true });
    }
    document.addEventListener("focus", takeFocus, true);
    const binding = `${workspace}:${thing}`;
    let restore = target.resume ? parked.get(binding) : undefined;
    parked.delete(binding);
    let confirmed: Sharing = "off";
    let resume = target.resume,
      disposed = false,
      ready = false,
      retries = 0,
      ws: WebSocket | undefined,
      timer: number | undefined;
    function finish(reason: string) {
      if (disposed) return;
      disposed = true;
      sessionStorage.removeItem(key);
      setStatus(reason);
      setPanel(null);
      start(null);
    }
    const send = (msg: Request) => {
      if (ready && ws?.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify(msg));
    };
    share.current = (mode) => {
      if (ready && ws?.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: "sharing", mode }));
    };
    const renderer = new Renderer(canvas.current!, (x, y) => {
      text.style.left = `var(--nvim-ime-x, ${x}px)`;
      text.style.top = `var(--nvim-ime-y, ${y}px)`;
    });
    let nativeBar: boolean | undefined;
    let lines = 0,
      columns = 0;
    let palette: Parameters<Renderer["setPalette"]>[0];
    const stopTheme = watchTheme(el, (value) => {
      palette = value;
      if (current.current.font.adaptive) renderer.setPalette(value);
    });
    function resize() {
      if (!el.clientWidth || !el.clientHeight) return;
      takeFocus();
      const cols = Math.max(
        12,
        Math.min(600, Math.floor(el.clientWidth / renderer.cellWidth)),
      );
      const rows = Math.max(
        3,
        Math.min(300, Math.floor(el.clientHeight / renderer.cellHeight)),
      );
      if (!ready || (columns === cols && lines === rows)) return;
      columns = cols;
      lines = rows;
      send({ type: "resize", cols, rows });
    }
    function syncBar() {
      if (!ready || nativeBar === current.current.font.nativeBar) return;
      nativeBar = current.current.font.nativeBar;
      setMetadata(undefined);
      send({ type: "statusline", enabled: nativeBar });
    }
    refresh.current = () => {
      syncBar();
      const f = current.current.font;
      const family = f.family.trim() || getComputedStyle(el).fontFamily;
      renderer.configure(family, f.size, Math.max(f.size, f.height));
      renderer.setPalette(f.adaptive ? palette : undefined);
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
      () => [renderer.cellWidth, renderer.cellHeight],
      send,
    );
    async function connect() {
      setStatus(retries ? t("retry") : t("connecting"));
      const result = await current.current.overlap((ctx) =>
        current.current.use!.connect({ ...target!, resume }, ctx),
      );
      if (disposed) return;
      if (result.kind === "failed") {
        finish(result.error);
        return;
      }
      const url = new URL(result.value.url, location.href);
      url.protocol = url.protocol.replace("http", "ws");
      const overlay = new OverlayState();
      setOverlays(overlay);
      ws = new WebSocket(url);
      ws.onmessage = (e) => {
        if (disposed) return;
        const msg: Frame = JSON.parse(e.data);
        if (msg.type === "eligibility") {
          setCanShare(msg.canShare);
          if (!msg.canShare) {
            confirmed = "off";
            setSharing("off");
          }
        }
        if (msg.type === "sharing") {
          confirmed = msg.mode;
          setSharing(msg.mode);
          setConflict(!!msg.conflict);
          if (!msg.conflict && accessPanel.current) closePanel();
        }
        if (msg.type === "redraw") {
          renderer.redraw(msg.events);
          overlay.redraw(msg.events);
        }
        if (msg.type === "statusline" && nativeBar) setMetadata(msg.value);
        if (msg.type === "end") finish(msg.reason);
        if (msg.type === "ready") {
          lines = columns = 0;
          ready = true;
          nativeBar = undefined;
          syncBar();
          resume = true;
          retries = 0;
          setStatus("");
          setOptions(msg.options);
          setCanShare(msg.canShare);
          if (restore && msg.canShare)
            ws?.send(JSON.stringify({ type: "restore", token: restore }));
          restore = undefined;
          localStorage.setItem(key, JSON.stringify(msg.options));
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
            text.focus({ preventScroll: true });
          else takeFocus();
        }
      };
      ws.onclose = (e) => {
        if (disposed) return;
        ready = false;
        confirmed = "off";
        restore = undefined;
        setCanShare(false);
        setSharing("off");
        if ((e.code < 4000 || e.code === 4010) && retries++ < 3) {
          setStatus(t("retry"));
          timer = window.setTimeout(open, 500 * 2 ** retries);
          return;
        }
        finish(e.reason || "Connection closed");
      };
    }
    function open() {
      void connect().catch((err) => finish(String(err)));
    }
    open();
    return () => {
      disposed = true;
      share.current = () => {};
      window.clearTimeout(timer);
      if (
        ready &&
        confirmed !== "off" &&
        ws?.readyState === WebSocket.OPEN &&
        sessionStorage.getItem(key)
      ) {
        const token = Array.from(
          crypto.getRandomValues(new Uint8Array(32)),
          (n) => n.toString(16).padStart(2, "0"),
        ).join("");
        parked.set(binding, token);
        ws.send(JSON.stringify({ type: "park", token }));
      }
      ws?.close();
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
  return (
    <section
      data-nvim-editor=""
      data-sharing={sharing}
      data-statusline={!!(target && font.nativeBar && metadata)}
      data-ready={!!target && !status}
      data-main-foot={target ? "" : undefined}
      className={styles.editor}
    >
      {!target ? (
        <form
          className={styles.launch}
          onSubmit={(e) => {
            e.preventDefault();
            start({ ...options, resume: false });
          }}
        >
          <h2>Neovim</h2>
          <p>{t("device")}</p>
          <label>
            {t("cwd")}
            <input
              value={options.cwd}
              placeholder="~/Developer/project"
              onChange={(e) => setOptions({ ...options, cwd: e.target.value })}
            />
          </label>
          <label>
            {t("binary")}
            <input
              value={options.binary}
              placeholder="nvim or absolute path"
              onChange={(e) =>
                setOptions({ ...options, binary: e.target.value })
              }
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={options.clean}
              onChange={(e) =>
                setOptions({ ...options, clean: e.target.checked })
              }
            />{" "}
            {t("clean")}
          </label>
          <p>{t("note")}</p>
          {status && <output>{status}</output>}
          <button type="submit">{t("open")}</button>
        </form>
      ) : (
        <>
          <div
            ref={host}
            className={styles.screen}
            onPointerDown={() => setPanel(null)}
          >
            <canvas ref={canvas} />
            <Overlays state={overlays} {...cell} />
            <textarea
              ref={area}
              aria-label="Neovim input"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
          {font.nativeBar && metadata && <Statusline value={metadata} />}
          {status && <output className={styles.status}>{status}</output>}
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
            <div
              role="dialog"
              aria-label={t("settings")}
              className={styles.settings}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") closePanel();
              }}
            >
              <strong>{t("settings")}</strong>
              <small title={options.cwd}>{options.cwd}</small>
              <label>
                {t("nativeBar")}
                <input
                  type="checkbox"
                  checked={font.nativeBar}
                  onChange={(e) =>
                    setFont({ ...font, nativeBar: e.target.checked })
                  }
                />
              </label>
              <label>
                {t("adaptive")}
                <input
                  type="checkbox"
                  checked={font.adaptive}
                  onChange={(e) =>
                    setFont({ ...font, adaptive: e.target.checked })
                  }
                />
              </label>
              <label>
                {t("family")}
                <input
                  placeholder="Pi Roam"
                  value={font.family}
                  onChange={(e) => setFont({ ...font, family: e.target.value })}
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
                      setFont({ ...font, [k]: Number(e.target.value) })
                    }
                  />
                  <output>{font[k]}</output>
                </label>
              ))}
              <footer>
                <button
                  onClick={() => {
                    sessionStorage.removeItem(key);
                    setStatus(t("detached"));
                    setPanel(null);
                    start(null);
                  }}
                >
                  {t("detach")}
                </button>
                <button onClick={closePanel}>{t("done")}</button>
              </footer>
            </div>
          )}
        </>
      )}
    </section>
  );
}
