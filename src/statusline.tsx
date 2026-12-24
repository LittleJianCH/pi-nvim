import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { messages } from "../contract.ts";
import { modeName, type EditorStatus } from "./status.ts";
import styles from "../editor.module.css";
import css from "./statusline.module.css";

export function Statusline({
  value: s,
  children,
}: {
  value: EditorStatus;
  children?: import("react").ReactNode;
}) {
  const { t } = useMessages(messages);
  const mode = modeName(s.mode);
  return (
    <div className={css.bar} data-nvim-status="">
      <span className={`${css.mode} ${styles.chip}`} data-mode={mode}>
        {mode}
      </span>
      {s.branch && (
        <span className={css.branch} title={s.branch}>
          ⑂ {s.branch}
        </span>
      )}
      <span className={css.name} title={s.path}>
        {s.name || t("untitled")}
      </span>
      {s.modified && (
        <span className={css.dot} title={t("modified")}>
          ●
        </span>
      )}
      {s.readonly && <span title={t("readonly")}>RO</span>}
      <span className={css.space} />
      {s.selected > 0 && <span className={css.selected}>{s.selected}L</span>}
      {s.errors > 0 && (
        <span className={css.error} title={t("errors")}>
          × {s.errors}
        </span>
      )}
      {s.warnings > 0 && (
        <span className={css.warning} title={t("warnings")}>
          △ {s.warnings}
        </span>
      )}
      <span className={css.filetype}>{s.filetype}</span>
      <span className={css.encoding}>{s.encoding.toUpperCase()}</span>
      {children}
      <span title={`${s.line} / ${s.total}`}>
        {s.line}:{s.column}
      </span>
      <span className={css.progress}>
        {Math.floor((100 * s.line) / Math.max(1, s.total))}%
      </span>
    </div>
  );
}
