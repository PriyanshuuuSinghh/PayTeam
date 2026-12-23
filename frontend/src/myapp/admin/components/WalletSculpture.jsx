import { useEffect, useRef } from "react";

// Original braided torus: three smoothly joined lobes twist around a
// constant circular centerline. The regular pitch keeps the opening round.
function point(u, v) {
  const braid = 3 * v - 10 * u;
  const profile = 0.155 * (1 + 0.29 * Math.cos(braid));
  const radius = 0.83 + profile * Math.cos(v);
  return [radius * Math.cos(u), radius * Math.sin(u), profile * Math.sin(v)];
}

let cachedMesh;
function mesh() {
  if (cachedMesh) return cachedMesh;
  const vertices = [],
    indices = [];
  const around = 192,
    cross = 40,
    step = 0.001;
  for (let i = 0; i <= around; i++) {
    const u = (2 * Math.PI * i) / around;
    for (let j = 0; j <= cross; j++) {
      const v = (2 * Math.PI * j) / cross;
      const p = point(u, v),
        q = point(u + step, v),
        r = point(u, v + step);
      const a = q.map((x, k) => x - p[k]),
        b = r.map((x, k) => x - p[k]);
      const n = [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
      ];
      const length = Math.hypot(...n) || 1;
      vertices.push(...p, ...n.map((x) => x / length));
      if (i < around && j < cross) {
        const k = i * (cross + 1) + j,
          l = k + cross + 1;
        indices.push(k, l, k + 1, l, l + 1, k + 1);
      }
    }
  }
  cachedMesh = {
    vertices: new Float32Array(vertices),
    indices: new Uint16Array(indices),
  };
  return cachedMesh;
}

const vertexSource = `
attribute vec3 position;
attribute vec3 normal;
uniform float angle;
varying vec3 surfaceNormal;
varying vec3 surfacePoint;
vec3 turn(vec3 p) {
  float c = cos(angle), s = sin(angle);
  p = vec3(c*p.x+s*p.z, p.y, -s*p.x+c*p.z);
  return vec3(p.x, .985*p.y-.174*p.z, .174*p.y+.985*p.z);
}
void main() {
  vec3 p = turn(position);
  surfacePoint = p;
  surfaceNormal = turn(normal);
  gl_Position = vec4(p.xy*.87, -p.z*.35, 1.0-p.z*.12);
}`;

const fragmentSource = `
precision mediump float;
varying vec3 surfaceNormal;
varying vec3 surfacePoint;
void main() {
  vec3 N = normalize(surfaceNormal);
  vec3 V = normalize(vec3(0.,0.,5.) - surfacePoint);
  vec3 R = reflect(-V,N);
  // Procedural studio reflection bands, cool shadows and bright ice-blue
  // softboxes give the curved ribbon a polished chrome appearance.
  float band = .5 + .5*sin(R.y*9. + R.x*3. + .5*sin(R.z*5.));
  float chrome = smoothstep(.30,.7,band);
  vec3 color = mix(vec3(.045,.16,.32), vec3(.47,.78,.97), chrome);
  float light = pow(max(dot(R,normalize(vec3(-.5,.7,.5))),0.),20.);
  float fill = pow(max(dot(R,normalize(vec3(.8,-.35,.35))),0.),14.);
  color = mix(color,vec3(.92,.98,1.), clamp(light + .65*fill,0.,1.));
  float rim = pow(1.-abs(dot(N,V)),3.);
  color += vec3(.11,.24,.38)*rim;
  gl_FragColor = vec4(clamp(color,0.,1.),1.);
}`;

function createRenderer(gl) {
  const shaders = [],
    buffers = [];
  const program = gl.createProgram();
  if (!program) return null;
  const dispose = () => {
    buffers.forEach((buffer) => gl.deleteBuffer(buffer));
    shaders.forEach((shader) => gl.deleteShader(shader));
    gl.deleteProgram(program);
  };
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Shader unavailable");
    shaders.push(shader);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error("Shader unavailable");
    gl.attachShader(program, shader);
  };
  try {
    compile(gl.VERTEX_SHADER, vertexSource);
    compile(gl.FRAGMENT_SHADER, fragmentSource);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error("Program unavailable");
    gl.useProgram(program);
    const { vertices, indices } = mesh();
    const buffer = (target, data) => {
      const result = gl.createBuffer();
      if (!result) throw new Error("Buffer unavailable");
      buffers.push(result);
      gl.bindBuffer(target, result);
      gl.bufferData(target, data, gl.STATIC_DRAW);
    };
    buffer(gl.ARRAY_BUFFER, vertices);
    for (const [name, offset] of [
      ["position", 0],
      ["normal", 12],
    ]) {
      const attribute = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(attribute);
      gl.vertexAttribPointer(attribute, 3, gl.FLOAT, false, 24, offset);
    }
    buffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    const angle = gl.getUniformLocation(program, "angle");
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    return {
      draw(rotation) {
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform1f(angle, rotation);
        gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
      },
      dispose,
    };
  } catch {
    dispose();
    return null;
  }
}

export default function WalletSculpture() {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let dispose;
    let cancelled = false;
    let idle;
    function initialize() {
      if (cancelled) return;
      dispose = mountSculpture(canvas);
    }
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === "function") {
        idle = window.requestIdleCallback(initialize, { timeout: 1000 });
      } else {
        initialize();
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      dispose?.();
    };
  }, []);
  return (
    <div className="wallet-ring-scene wallet-sculpture" aria-hidden="true">
      <span className="wallet-sculpture-fallback" />
      <canvas ref={ref} width={384} height={384} />
    </div>
  );
}

function mountSculpture(canvas) {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let gl;
  try {
    gl = canvas.getContext("webgl", {
      alpha: true,
      antialias: true,
      powerPreference: "low-power",
    });
  } catch {
    return; // Browser or device policy blocked WebGL; keep the fallback.
  }
  if (!gl) return;
  let renderer = createRenderer(gl);
  if (!renderer) return;
  let frame = 0,
    previous = 0,
    lastDraw = 0,
    angle = -0.3;
  let visible = true;
  const render = () => {
    if (!renderer) return;
    renderer.draw(angle);
    canvas.dataset.ready = "true";
  };
  const tick = (now) => {
    if (previous)
      angle += (Math.min(now - previous, 100) * 2 * Math.PI) / 42000;
    previous = now;
    if (now - lastDraw >= 48) {
      render();
      lastDraw = now;
    }
    frame = requestAnimationFrame(tick);
  };
  const update = () => {
    cancelAnimationFrame(frame);
    previous = 0;
    if (renderer && visible && !document.hidden && !motion.matches) {
      frame = requestAnimationFrame(tick);
    }
  };
  const observer =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
          update();
        })
      : null;
  observer?.observe(canvas);
  const onLost = (event) => {
    event.preventDefault();
    cancelAnimationFrame(frame);
    renderer = null;
    delete canvas.dataset.ready;
  };
  const onRestored = () => {
    renderer = createRenderer(gl);
    render();
    update();
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  motion.addEventListener("change", update);
  document.addEventListener("visibilitychange", update);
  render();
  update();
  return () => {
    cancelAnimationFrame(frame);
    observer?.disconnect();
    canvas.removeEventListener("webglcontextlost", onLost);
    canvas.removeEventListener("webglcontextrestored", onRestored);
    motion.removeEventListener("change", update);
    document.removeEventListener("visibilitychange", update);
    renderer?.dispose();
    delete canvas.dataset.ready;
  };
}
