// The original dock motion curve and precision; avoid rewriting the same style.
export function dockScale(pointerY, rect) {
  const distance = Math.abs(pointerY - rect.top - rect.height / 2);
  const influence = Math.max(0, 1 - distance / 85);
  return (1 + 0.20 * Math.pow(influence, 1.8)).toFixed(4);
}

export function applyDockScales(previous, updates) {
  const next = new Map(updates);
  for (const icon of previous.keys()) {
    if (!next.has(icon)) {
      icon.style.removeProperty("--pt-dock-scale");
      icon.style.removeProperty("--pt-dock-shift");
    }
  }
  for (const [icon, scale] of next) {
    if (previous.get(icon) !== scale)
      icon.style.setProperty("--pt-dock-scale", scale);
  }
  return next;
}
