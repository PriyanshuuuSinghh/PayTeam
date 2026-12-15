import { useEffect, useMemo, useRef } from "react";
import {
  fallbackStyle,
  getVelarisConfig,
  mountVelaris,
} from "./velarisRenderer";
import "./velaris.css";

// Decorative background only: no wrapper around page content, no layout changes.
export default function Velaris({ preset = "customer", theme = "light" }) {
  const canvas = useRef(null);
  const config = useMemo(
    () => getVelarisConfig(preset, theme),
    [preset, theme],
  );
  useEffect(() => {
    if (canvas.current) return mountVelaris(canvas.current, config);
  }, [config]);
  return (
    <div
      className="pt-velaris"
      aria-hidden="true"
      style={{ background: fallbackStyle(config) }}
    >
      <canvas ref={canvas} className="pt-velaris-canvas" />
    </div>
  );
}
