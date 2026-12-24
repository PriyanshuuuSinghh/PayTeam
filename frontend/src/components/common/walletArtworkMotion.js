// The image is static; only its composited transform animates. Stop motion
// when the card is offscreen or the document hidden, without React updates.
export function mountWalletArtworkMotion(element) {
  let disposed = false;
  let visible = typeof IntersectionObserver !== "function";
  const sync = () => {
    if (disposed) return;
    element.dataset.moving = String(visible && !document.hidden);
  };
  const observer =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
          sync();
        })
      : null;
  observer?.observe(element.parentElement);
  document.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    disposed = true;
    observer?.disconnect();
    document.removeEventListener("visibilitychange", sync);
    delete element.dataset.moving;
  };
}
