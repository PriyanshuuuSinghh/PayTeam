// Native looping media: no per-frame JavaScript, drawing buffer or resize work.
// Only a change in orientation (not individual resize events) selects a new file.
export function mountBackgroundMotion(video, name) {
  const portrait = window.matchMedia("(orientation: portrait)");
  const accessibility = [
    "(prefers-reduced-motion: reduce)", "(forced-colors: active)",
    "(prefers-contrast: more)", "(prefers-reduced-transparency: reduce)",
  ].map((query) => window.matchMedia(query));
  const media = [portrait, ...accessibility];
  let source = null, failed = false, disposed = false;
  const disabled = () => accessibility.some((query) => query.matches);

  function sync() {
    if (disposed) return;
    if (document.hidden || disabled()) {
      video.pause();
      if (disabled()) delete video.dataset.ready;
      return;
    }
    const next = name + (portrait.matches ? "-tall.webm" : "-wide.webm");
    if (source !== next) {
      video.pause();
      delete video.dataset.ready;
      source = next;
      failed = false;
      video.src = source;
    }
    if (!failed && video.paused) void video.play().catch(() => {
      // The poster remains visible when media cannot play.
    });
  }
  function onPlaying() {
    if (disposed || failed || document.hidden || disabled()) {
      video.pause();
      return;
    }
    if (video.readyState >= 2) video.dataset.ready = "true";
  }
  function onError() {
    failed = true;
    video.pause();
    delete video.dataset.ready;
  }
  video.addEventListener("playing", onPlaying);
  video.addEventListener("error", onError);
  document.addEventListener("visibilitychange", sync);
  for (const query of media) query.addEventListener("change", sync);
  sync();
  return () => {
    disposed = true;
    for (const query of media) query.removeEventListener("change", sync);
    document.removeEventListener("visibilitychange", sync);
    video.removeEventListener("playing", onPlaying);
    video.removeEventListener("error", onError);
    video.pause();
    video.removeAttribute("src");
    video.load();
    delete video.dataset.ready;
  };
}
