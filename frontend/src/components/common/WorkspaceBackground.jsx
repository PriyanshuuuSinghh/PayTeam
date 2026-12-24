import { memo, useEffect, useRef } from "react";
import { backgroundFallback } from "./backgroundPresets.js";
import { mountBackgroundMotion } from "./backgroundMotion.js";
import "./workspaceBackground.css";

// Captured still + native looping media retain the original decoration without a live rendering loop.
function WorkspaceBackground({ preset = "customer", theme = "light" }) {
  const palette = theme === "dark" ? "dark" : "light";
  const name = "/decorations/background-" + preset + "-" + palette;
  const video = useRef(null);
  useEffect(() => mountBackgroundMotion(video.current, name), [name]);
  return (
    <div className="pt-workspace-background" aria-hidden="true"
      style={{ background: backgroundFallback(preset, palette) }}>
      <picture>
        <source media="(orientation: portrait)" srcSet={name + "-tall.webp"} />
        <img src={name + "-wide.webp"} alt="" draggable="false" />
      </picture>
      <video key={name} ref={video} muted loop playsInline preload="none" />
    </div>
  );
}

export default memo(WorkspaceBackground);
