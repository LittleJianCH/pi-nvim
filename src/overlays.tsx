import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { byteIndex, menuWindow, type OverlayState } from "./overlay-state.ts";
import styles from "./overlays.module.css";

export function Overlays({
  state,
  cellWidth,
  cellHeight,
}: {
  state: OverlayState;
  cellWidth: number;
  cellHeight: number;
}) {
  const snapshot = useSyncExternalStore(state.subscribe, state.getSnapshot);
  const { commands, block, popup } = snapshot;
  const line = commands.at(-1);
  const host = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLSpanElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const [bounds, setBounds] = useState({ width: 0, height: 0, x: 0 });
  const external = popup?.grid === -1;
  useLayoutEffect(() => {
    const root = host.current;
    if (!root) return;
    const measure = () => {
      const caret = cursor.current;
      const input = caret?.parentElement;
      if (caret && input) {
        const x = caret.offsetLeft;
        const margin = Math.min(20, input.clientWidth / 4);
        if (
          x < input.scrollLeft + margin ||
          x > input.scrollLeft + input.clientWidth - margin
        ) {
          input.scrollLeft = x - input.clientWidth / 2;
        }
      }
      // The hidden input belongs to the screen, not the canvas. Override its
      // IME anchor while the external command line owns the insertion point.
      if (caret) {
        const rect = caret.getBoundingClientRect(),
          parent = root.getBoundingClientRect();
        root.parentElement?.style.setProperty(
          "--nvim-ime-x",
          `${rect.left - parent.left}px`,
        );
        root.parentElement?.style.setProperty(
          "--nvim-ime-y",
          `${rect.top - parent.top}px`,
        );
      }
      if (popup) {
        const width = root.clientWidth;
        const height = panel.current?.offsetTop ?? root.clientHeight;
        const x = anchor.current
          ? anchor.current.getBoundingClientRect().left -
            root.getBoundingClientRect().left
          : 0;
        setBounds((old) =>
          old.width === width && old.height === height && old.x === x
            ? old
            : { width, height, x },
        );
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    if (panel.current) observer.observe(panel.current);
    const screen = root.parentElement;
    return () => {
      observer.disconnect();
      screen?.style.removeProperty("--nvim-ime-x");
      screen?.style.removeProperty("--nvim-ime-y");
    };
  }, [snapshot, cellWidth, cellHeight]);
  if (!line && !block.length && !popup) return null;

  function command() {
    if (!line) return null;
    const { text, pos, prefix, special } = line;
    const at = byteIndex(text, pos);
    const menuAt = external ? byteIndex(text, popup.col) : at;
    const after = text.slice(at);
    const skip =
      special && !special.shift
        ? (after.codePointAt(0) ?? 0) > 65535
          ? 2
          : 1
        : 0;
    const mark = <span ref={anchor} />;
    return (
      <div className={styles.input}>
        <strong>{prefix}</strong>
        {text.slice(0, Math.min(at, menuAt))}
        {menuAt <= at && mark}
        {text.slice(menuAt, at)}
        <span ref={cursor} className={styles.cursor}>
          {special?.char}
        </span>
        {menuAt > at && (
          <>
            {text.slice(at + skip, menuAt)}
            {mark}
          </>
        )}
        {text.slice(Math.max(at + skip, menuAt))}
      </div>
    );
  }

  function completions() {
    if (!popup?.items.length || !bounds.height || (external && !line))
      return null;
    const rowHeight = 24;
    const top = external
      ? bounds.height
      : Math.min(bounds.height, Math.max(0, popup.row * cellHeight));
    const bottom = external ? top : Math.min(bounds.height, top + cellHeight);
    const { up, start, visible } = menuWindow(
      popup,
      top,
      bounds.height - bottom,
      rowHeight,
    );
    const width = Math.min(bounds.width, 340);
    const height = Math.min(bounds.height, visible * rowHeight);
    const x = external ? bounds.x : popup.col * cellWidth;
    return (
      <div
        className={styles.menu}
        role="listbox"
        style={{
          width,
          height,
          top: Math.max(
            0,
            Math.min(bounds.height - height, up ? top - height : bottom),
          ),
          left: Math.max(0, Math.min(x - 10, bounds.width - width)),
        }}
      >
        {popup.items
          .slice(start, start + visible)
          .map(([word, kind, menu], i) => (
            <div
              key={start + i}
              role="option"
              aria-selected={start + i === popup.selected}
              aria-posinset={start + i + 1}
              aria-setsize={popup.items.length}
              style={{ height: rowHeight }}
            >
              <span>{word}</span>
              {kind && <strong>{kind}</strong>}
              {menu && <small>{menu}</small>}
            </div>
          ))}
      </div>
    );
  }
  return (
    <div className={styles.host} ref={host}>
      {(line || block.length > 0) && (
        <div ref={panel} className={styles.panel}>
          {block.slice(-6).map((text, i) => (
            <div key={i}>{text}</div>
          ))}
          {commands.slice(0, -1).map((cmd) => (
            <div key={"level" + cmd.level}>
              {cmd.prefix}
              {cmd.text}
            </div>
          ))}
          {command()}
        </div>
      )}
      {completions()}
    </div>
  );
}
