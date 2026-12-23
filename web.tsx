import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  CodeIcon,
  thingPage,
  useAction,
  useMessages,
  type ThingViewProps,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { Editor, view, messages } from "./contract.ts";
import { Renderer } from "./src/renderer.ts";
import { bindInput } from "./src/input.ts";
import type { Frame, Options, Request } from "./src/protocol.ts";
import styles from "./editor.module.css";

export default defineFacet((_host, self) => {
  thingPage(self, Editor, {
    title: messages.message("title"),
    icon: CodeIcon,
    views: [
      {
        id: view,
        title: messages.message("title"),
        area: "main",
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
const initialFont = { family: "Menlo, Consolas", size: 15, height: 22 };
function load<T>(key: string, initial: T): T {
  try {
    return { ...initial, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
  } catch {
    return initial;
  }
}
function Workbench({ held, thing }: Props) {
  const { t } = useMessages(messages);
  const key = `jian.nvim.${thing}`;
  const { overlap } = useAction(held);
  const use = held.can.use;
  const [options, setOptions] = useState(() => load(key, defaults));
  const [font, setFont] = useState(() => load("jian.nvim.font", initialFont));
  const [settings, setSettings] = useState(false);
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
    localStorage.setItem("jian.nvim.font", JSON.stringify(font));
    refresh.current();
  }, [font]);
  const granted = !!use;
  useEffect(() => {
    if (!granted || !target) return;
    const el = host.current!,
      text = area.current!;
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
      start(null);
    }
    const send = (msg: Request) => {
      if (ready && ws?.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify(msg));
    };
    const renderer = new Renderer(canvas.current!, (x, y) => {
      text.style.left = `${x}px`;
      text.style.top = `${y}px`;
    });
    function resize() {
      if (!el.clientWidth || !el.clientHeight) return;
      send({
        type: "resize",
        cols: Math.min(
          600,
          Math.max(12, Math.floor(el.clientWidth / renderer.cellWidth)),
        ),
        rows: Math.min(
          300,
          Math.max(3, Math.floor(el.clientHeight / renderer.cellHeight)),
        ),
      });
    }
    refresh.current = () => {
      const f = current.current.font;
      renderer.configure(f.family, f.size, Math.max(f.size, f.height));
      text.style.fontSize = f.size + "px";
      resize();
    };
    refresh.current();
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
      ws = new WebSocket(url);
      ws.onmessage = (e) => {
        if (disposed) return;
        const msg: Frame = JSON.parse(e.data);
        if (msg.type === "redraw") renderer.redraw(msg.events);
        if (msg.type === "end") finish(msg.reason);
        if (msg.type === "ready") {
          ready = true;
          resume = true;
          retries = 0;
          setStatus("");
          setOptions(msg.options);
          localStorage.setItem(key, JSON.stringify(msg.options));
          sessionStorage.setItem(key, "open");
          resize();
          text.focus({ preventScroll: true });
        }
      };
      ws.onclose = (e) => {
        if (disposed) return;
        ready = false;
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
      window.clearTimeout(timer);
      ws?.close();
      observer.disconnect();
      unbind();
      renderer.dispose();
      refresh.current = () => {};
    };
  }, [key, target, granted]);
  if (!granted) return <p>{t("denied")}</p>;
  return (
    <section className={styles.editor}>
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
          <div className={styles.bar}>
            <strong>NVIM</strong>
            <span>{status || options.cwd}</span>
            <button
              onClick={() => {
                setSettings(!settings);
                if (settings) area.current?.focus();
              }}
            >
              {t("font")}{" "}
            </button>
            <button
              onClick={() => {
                sessionStorage.removeItem(key);
                setStatus(t("detached"));
                start(null);
              }}
            >
              {t("detach")}{" "}
            </button>
          </div>
          {settings && (
            <div className={styles.bar}>
              <label>
                {t("family")}
                <input
                  value={font.family}
                  onChange={(e) => setFont({ ...font, family: e.target.value })}
                />
              </label>
              {(["size", "height"] as const).map((k) => (
                <label key={k}>
                  {t(k)}{" "}
                  <input
                    type="number"
                    min="10"
                    max="48"
                    value={font[k]}
                    onChange={(e) =>
                      setFont({
                        ...font,
                        [k]: Math.min(48, Math.max(10, Number(e.target.value))),
                      })
                    }
                  />
                </label>
              ))}
            </div>
          )}
          <div ref={host} className={styles.screen}>
            <canvas ref={canvas} />
            <textarea
              ref={area}
              aria-label="Neovim input"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
        </>
      )}
    </section>
  );
}
