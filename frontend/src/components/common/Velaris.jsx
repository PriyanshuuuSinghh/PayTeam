import { memo, useEffect, useMemo, useRef } from "react";
import {
  fallbackStyle,
  getVelarisConfig,
  mountVelaris,
} from "./velarisRenderer";
import "./velaris.css";

// Decorative background only: no wrapper around page content, no layout changes.
function Velaris({ preset = "customer", theme = "light" }) {
  const canvas = useRef(null);
  const renderer = useRef(null);
  const config = useMemo(
    () => getVelarisConfig(preset, theme),
    [preset, theme],
  );
  useEffect(() => {
    if (!canvas.current) return;
    if (renderer.current) renderer.current.updateConfig(config);
    else renderer.current = mountVelaris(canvas.current, config);
  }, [config]);
  useEffect(() => () => {
    renderer.current?.dispose();
    renderer.current = null;
  }, []);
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

export default memo(Velaris);
