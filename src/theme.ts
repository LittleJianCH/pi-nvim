export function watchTheme(
  el: HTMLElement,
  fn: (scheme: "light" | "dark") => void,
): () => void {
  const root = el.ownerDocument.documentElement;
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  const update = () => {
    const mode = root.dataset.colorScheme;
    fn(
      mode === "light" || mode === "dark"
        ? mode
        : scheme.matches
          ? "dark"
          : "light",
    );
  };
  const observer = new MutationObserver(update);
  update();
  observer.observe(root, {
    attributes: true,
    attributeFilter: ["data-color-scheme"],
  });
  scheme.addEventListener("change", update);
  return () => {
    observer.disconnect();
    scheme.removeEventListener("change", update);
  };
}
