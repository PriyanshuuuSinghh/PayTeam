// Adapted from the supplied Velaris simplex-noise shader. No additional dependencies.
const vertexSource = `
attribute vec2 position;
varying vec2 vUv;
void main() {
  vUv = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const fragmentSource = `
precision highp float;
varying vec2 vUv;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_intensity;
uniform vec3 u_colors[4];
uniform vec3 u_bg;
vec3 permute(vec3 x) { return mod(((x*34.0)+1.0)*x, 289.0); }
float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439,
    -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0))
    + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy),
    dot(x12.zw,x12.zw)), 0.0);
  m = m*m; m = m*m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
  vec3 g;
  g.x = a0.x*x0.x + h.x*x0.y;
  g.yz = a0.yz*x12.xz + h.yz*x12.yw;
  return 130.0 * dot(m, g);
}
void main() {
  vec2 p = vUv - 0.5;
  p.x *= u_resolution.x / max(u_resolution.y, 1.0);
  float t = u_time * 0.1;
  float n1 = snoise(p * 0.4 + vec2(t * 0.2, -t * 0.3));
  float n2 = snoise(p * 0.55 + vec2(-t * 0.15, t * 0.25) + n1 * 0.25);
  float n3 = snoise(p * 0.75 + vec2(t * 0.1, -t * 0.2) + n2 * 0.2);
  vec3 col = u_bg;
  col = mix(col, u_colors[0], smoothstep(-0.2, 0.5, n1) * 0.85);
  col = mix(col, u_colors[1], smoothstep(-0.1, 0.6, n2) * 0.7);
  col = mix(col, u_colors[2], smoothstep(-0.3, 0.4, n3) * 0.6);
  col = mix(col, u_colors[3], smoothstep(0.0, 0.7, n1 * n2) * 0.5);
  // No dark vignette, additive glow or animated grain in a financial workspace.
  gl_FragColor = vec4(mix(u_bg, col, u_intensity), 1.0);
}`;

export const VELARIS_PRESETS = Object.freeze({
  auth: Object.freeze({
    intensity: 0.85,
    speed: 0.65,
    fps: 30,
    maxPixels: 520000,
  }),
  kyc: Object.freeze({
    intensity: 0.75,
    speed: 0.45,
    fps: 24,
    maxPixels: 360000,
  }),
  customer: Object.freeze({
    intensity: 0.4,
    speed: 0.22,
    fps: 18,
    maxPixels: 260000,
  }),
  admin: Object.freeze({
    intensity: 0.3,
    speed: 0.16,
    fps: 15,
    maxPixels: 230000,
  }),
  quiet: Object.freeze({
    intensity: 0.23,
    speed: 0.1,
    fps: 12,
    maxPixels: 200000,
  }),
});
const PALETTES = {
  light: {
    bg: "#d8e6f9",
    colors: ["#a5c7f2", "#a7cbfb", "#6fabef", "#bdd1eb"],
  },
  dark: { bg: "#13233b", colors: ["#25466c", "#304d77", "#1b3555", "#29466a"] },
};
const rgb = (hex) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export function selectWorkspacePreset(
  path,
  { admin = false, kyc = false } = {},
) {
  if (kyc) return "kyc";
  if (
    /^\/(?:admin\/(?:reports|analytics|wallet|withdrawals|refunds|reconciliation)|user\/(?:payments|wallet|transactions))(?:\/|$)/i.test(
      path,
    )
  )
    return "quiet";
  return admin ? "admin" : "customer";
}
export function getVelarisConfig(preset, theme) {
  return {
    ...(VELARIS_PRESETS[preset] || VELARIS_PRESETS.customer),
    ...PALETTES[theme === "dark" ? "dark" : "light"],
  };
}
export function fallbackStyle(config) {
  const base = rgb(config.bg);
  const tint = (hex) =>
    `rgb(${rgb(hex)
      .map((v, i) =>
        Math.round(255 * (base[i] + (v - base[i]) * config.intensity)),
      )
      .join(", ")})`;
  return `radial-gradient(ellipse at 20% 15%, ${tint(config.colors[0])}, transparent 65%), radial-gradient(ellipse at 85% 75%, ${tint(config.colors[1])}, transparent 68%), ${config.bg}`;
}
export function renderSize(width, height, maxPixels) {
  const scale = Math.min(1, Math.sqrt(maxPixels / Math.max(1, width * height)));
  return [
    Math.max(1, Math.floor(width * scale)),
    Math.max(1, Math.floor(height * scale)),
  ];
}

// Owns one context, one animation loop and all GPU resources. CSS remains underneath.
export function mountVelaris(canvas, initialConfig) {
  let config = initialConfig;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const forced = window.matchMedia("(forced-colors: active)");
  const contrast = window.matchMedia("(prefers-contrast: more)");
  const transparency = window.matchMedia(
    "(prefers-reduced-transparency: reduce)",
  );
  const media = [reduced, forced, contrast, transparency];
  const disabled = () => media.some((query) => query.matches);
  let gl,
    program,
    buffer,
    shaders = [],
    locations,
    observer;
  let frame = 0,
    last = null,
    lastDraw = -Infinity,
    elapsed = 12,
    disposed = false,
    lost = false,
    sizeDirty = true,
    paletteDirty = true,
    resolution = null;
  canvas.style.opacity = "0";
  function stop() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    last = null;
    lastDraw = -Infinity;
  }
  function release() {
    stop();
    if (gl && !gl.isContextLost()) {
      if (buffer) gl.deleteBuffer(buffer);
      if (program) gl.deleteProgram(program);
      for (const shader of shaders) gl.deleteShader(shader);
    }
    program = buffer = locations = null;
    shaders = [];
    resolution = null;
    sizeDirty = paletteDirty = true;
    canvas.style.opacity = "0";
  }
  function compile(type, source) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Shader allocation failed");
    shaders.push(shader);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error("Shader compilation failed");
    return shader;
  }
  function initialize() {
    try {
      gl = canvas.getContext("webgl", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: "low-power",
        failIfMajorPerformanceCaveat: true,
      });
      if (!gl || gl.isContextLost()) return false;
      program = gl.createProgram();
      if (!program) throw new Error("Program allocation failed");
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error("Program linking failed");
      gl.useProgram(program);
      buffer = gl.createBuffer();
      if (!buffer) throw new Error("Buffer allocation failed");
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW,
      );
      const position = gl.getAttribLocation(program, "position");
      if (position < 0) throw new Error("Position attribute missing");
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      locations = Object.fromEntries(
        ["u_resolution", "u_time", "u_intensity", "u_bg", "u_colors[0]"].map(
          (name) => [name, gl.getUniformLocation(program, name)],
        ),
      );
      sizeDirty = paletteDirty = true;
      return true;
    } catch {
      release();
      return false;
    }
  }
  // ResizeObserver may run after animation callbacks. Never clear the
  // visible drawing buffer here: keep the last frame until we can resize
  // and draw together, and coalesce multiple notifications into one frame.
  function resize() {
    sizeDirty = true;
  }
  function applySize() {
    if (!sizeDirty) return false;
    sizeDirty = false;
    const [width, height] = renderSize(
      canvas.clientWidth,
      canvas.clientHeight,
      config.maxPixels,
    );
    if (resolution?.[0] === width && resolution?.[1] === height)
      return false;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    gl.viewport(0, 0, width, height);
    gl.uniform2f(locations.u_resolution, width, height);
    resolution = [width, height];
    return true;
  }
  function applyPalette() {
    if (!paletteDirty) return false;
    paletteDirty = false;
    gl.uniform1f(locations.u_intensity, config.intensity);
    gl.uniform3fv(locations.u_bg, rgb(config.bg));
    gl.uniform3fv(
      locations["u_colors[0]"],
      new Float32Array(config.colors.flatMap(rgb)),
    );
    return true;
  }
  function tick(now) {
    frame = 0;
    if (disposed || lost || disabled() || document.hidden || !program) return;
    if (last !== null)
      elapsed += Math.min(0.1, (now - last) / 1000) * config.speed;
    last = now;
    const resized = applySize();
    const recolored = applyPalette();
    if (resized || recolored || now - lastDraw >= 1000 / config.fps - 1) {
      gl.uniform1f(locations.u_time, elapsed);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (canvas.style.opacity !== "1") canvas.style.opacity = "1";
      lastDraw = now;
    }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    if (disposed || lost) return;
    if (disabled()) {
      release();
      return;
    }
    if (document.hidden) {
      stop();
      return;
    }
    if (!program) {
      if (!initialize()) return;
    }
    if (!frame) frame = requestAnimationFrame(tick);
  }
  function onLost(event) {
    event.preventDefault();
    lost = true;
    release();
  }
  function onRestored() {
    lost = false;
    sync();
  }
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  document.addEventListener("visibilitychange", sync);
  for (const query of media) query.addEventListener("change", sync);
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(resize);
    observer.observe(canvas);
  } else window.addEventListener("resize", resize);
  sync();
  function dispose() {
    disposed = true;
    release();
    observer?.disconnect();
    window.removeEventListener("resize", resize);
    canvas.removeEventListener("webglcontextlost", onLost);
    canvas.removeEventListener("webglcontextrestored", onRestored);
    document.removeEventListener("visibilitychange", sync);
    for (const query of media) query.removeEventListener("change", sync);
  }
  function updateConfig(nextConfig) {
    if (disposed || config === nextConfig) return;
    config = nextConfig;
    sizeDirty = paletteDirty = true;
    // Keep the existing context, program, geometry and animation phase.
    // If WebGL was unavailable, allow the normal fallback/retry path.
    sync();
  }
  return { dispose, updateConfig };
}
