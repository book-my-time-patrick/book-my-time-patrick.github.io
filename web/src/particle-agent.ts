/*! Adapted from Particle Agent by @movin (MIT). See /particle-agent-license.txt. */

export type AgentState = 'idle' | 'listening' | 'thinking' | 'error';
export interface ParticleAgent {
  animated: boolean;
  setPaused(value: boolean): void;
  setState(state: AgentState): void;
  ripple(): void;
  destroy(): void;
}

function mulberry(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function smoothMax(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
}

// One unit is a head height. The shoulders flatten into superellipses.
function section(y: number) {
  const t = (y - 0.5) * 2;
  const c = Math.sqrt(Math.max(0, 1 - t * t));
  const slope = 0.16 + (-0.1 - y) * 1.9;
  const bx = y < 0.3 ? -smoothMax(-smoothMax(0.16, slope, 0.16), -1, 0.3) : 0;
  const bz = y < 0.3 ? 0.16 + 0.14 * smooth(-0.1, -0.6, y) : 0;
  return {
    rx: smoothMax(0.37 * c * (1 + 0.3 * t), bx, 0.03),
    rz: smoothMax(0.42 * c * (1 + 0.2 * t), bz, 0.03),
    cz: -0.03 + 0.07 * smooth(-0.1, 0.25, y),
    exponent: 2 / (2 + 0.6 * smooth(-0.15, -0.65, y)),
  };
}

// Sample strips in proportion to their surface area. Attribute data stays
// on the GPU for the lifetime of the gate, including during arrival.
function buildBust(count: number) {
  const random = mulberry(7);
  const data = new Float32Array(count * 6);
  const steps = 600;
  const dy = 2.05 / steps;
  const cdf = new Float32Array(steps);
  let total = 0;
  for (let i = 0; i < steps; i++) {
    const a = section(1 - i * dy);
    const b = section(1 - (i + 1) * dy);
    total += (a.rx + a.rz + b.rx + b.rz) * Math.hypot(dy, (b.rx + b.rz - a.rx - a.rz) / 2);
    cdf[i] = total;
  }

  for (let i = 0; i < data.length; i += 6) {
    const pick = random() * total;
    let lo = 0, hi = steps - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < pick) lo = mid + 1;
      else hi = mid;
    }
    const y = 1 - (lo + random()) * dy;
    const { rx, rz, cz, exponent } = section(y);
    let c, s;
    do {
      const theta = random() * Math.PI * 2;
      c = Math.cos(theta);
      s = Math.sin(theta);
    } while (random() * Math.max(rx, rz) > Math.hypot(rx * s, rz * c));

    const x = Math.sign(c) * Math.abs(c) ** exponent;
    const z = Math.sign(s) * Math.abs(s) ** exponent;
    data[i] = rx * x;
    data[i + 1] = y;
    data[i + 2] = cz + rz * z;
    // Gradient of the cross-section, perpendicular to the vertical tangent.
    const nx = c * Math.abs(c) ** (1 - exponent) / rx;
    const nz = s * Math.abs(s) ** (1 - exponent) / rz;
    const a = section(y + dy), b = section(y - dy);
    const ny = -(nx * x * (a.rx - b.rx) + nz * (z * (a.rz - b.rz) + a.cz - b.cz)) / (2 * dy);
    const length = Math.hypot(nx, ny, nz);
    data[i + 3] = nx / length;
    data[i + 4] = ny / length;
    data[i + 5] = nz / length;
  }
  return data;
}

const vertex = `
attribute vec3 position;
attribute vec3 normal;
attribute vec3 seed;
uniform vec2 center, scale;
uniform vec3 pointer;
uniform vec2 look;
uniform vec3 state; // listening, thinking, error
uniform float time, age, dpr, size, density;
varying vec4 tint;

vec3 turn(vec3 v, vec2 a) {
  vec2 c = cos(a), s = sin(a);
  vec3 p = vec3(c.x*v.x + s.x*v.z, v.y, -s.x*v.x + c.x*v.z);
  return vec3(p.x, c.y*p.y - s.y*p.z, s.y*p.y + c.y*p.z);
}

void main() {
  float t = time * 0.35;
  if (position.z < -1.0) {
    // Sparse, quiet ambient specks kept above the lower entry text area.
    float spark = pow(seed.z, 10.0);
    vec2 pos = seed.xy * 2.0 - 1.0;
    pos.y += 0.015 * sin(t + seed.z * 40.0);
    gl_Position = vec4(pos, 0.0, 1.0);
    gl_PointSize = dpr * (0.75 + 1.0 * spark);
    tint = vec4(0.96, 0.97, 0.99, (0.04 + 0.24*spark) * (0.78 + 0.22*sin(time + seed.x*87.0))
      * smoothstep(-0.25, 0.35, pos.y));
    return;
  }
  if (position.z == -1.0) {
    // Whisper-light monochrome ribbons framing the shoulders without clutter.
    float x = seed.x * 2.0 - 1.0;
    float side = sign(x);
    float u = abs(x);
    float strand = floor(seed.y * 64.0) / 63.0;
    float phase = strand * 3.14159;
    float dust = fract(seed.y * 64.0) - 0.5;
    float mist = pow(abs(dust)*2.0, 4.0);
    float sweep = 7.5*u - 4.0 + 0.24*sin(t + side) - 0.32*side;
    float y = -0.10 + 0.25*sin(sweep) + side*0.04
      + 0.19*sin(8.6*u + phase + 0.5*cos(t + side))
      + 0.15*strand*sin(10.0*u + phase*0.73 + t + side);
    y += dust * (0.009 + 0.72 * mist) + 0.015 * sin(17.0*x + phase*4.0 + t);
    float shimmer = 0.82 + 0.18 * sin(19.0*u + phase - time);
    float bright = (0.28 + 0.56*pow(seed.z, 5.0)) * (1.0 - 0.88*mist) * shimmer;
    float space = u / scale.x;
    bright *= (0.55 + 0.45*strand) * smoothstep(0.45, 1.15, space) * smoothstep(0.08, 0.34, u) * smoothstep(1.05, 0.55, u);
    gl_Position = vec4(x, center.y + y * scale.y, 0.0, 1.0);
    gl_PointSize = dpr * (1.0 + 0.65*seed.z*seed.z + mist*0.4);
    tint = vec4(mix(vec3(0.55,0.57,0.60), vec3(0.95,0.96,0.98), strand), bright * 0.28);
    return;
  }

  float head = smoothstep(-0.05, 0.3, position.y);
  float listen = state.x, think = state.y, error = state.z;
  vec2 pose = mix(look, vec2(0.0, 0.19), listen);
  pose = mix(pose, vec2(0.34,-0.16), think);
  vec2 body = look*0.18 + vec2(0.11*sin(t), 0.025*cos(t));
  vec3 n = turn(turn(normal, pose*head), body);
  vec3 p = position;
  float around = atan(p.x,p.z);
  float band = floor(p.y*10.0);
  float streak = pow(0.5 + 0.5*sin(around*2.0 + time*3.2*sin(band*7.3) + band*2.8), 5.0);
  float climb = pow(0.5 + 0.5*sin(p.y*7.0 - time*4.5), 10.0);
  float reach = length(p - vec3(0.0,0.5,0.35)) - age*1.7;
  float ripple = exp(-reach*reach*64.0 - age*2.2);
  float glow = think*mix(climb*0.6, streak, head) + listen*head*0.21 + 0.83*ripple;
  vec3 drift = sin(time*(0.48 + seed) + seed.yzx*6.283);
  float flight = 1.0 - smoothstep(0.0, 0.25 + 0.38*seed.z, time);
  float dust = pow(seed.x, 18.0);
  p += normal * (0.04*glow + dust*(0.025 + 0.11*seed.y));
  p += drift * (0.004 + 0.035*dust);
  p = turn(turn(p, pose*head), body);
  p += (seed - 0.5) * 0.72 * flight;
  float persp = 5.0/(5.0 - p.z);
  vec2 screen = p.xy*persp;
  vec2 delta = screen - pointer.xy;
  float push = exp(-dot(delta,delta)*14.0) * pointer.z;
  screen += normalize(delta + 0.0001)*push*0.083;
  gl_Position = vec4(center + screen*scale, 0.0, 1.0);

  float facing = dot(n,normalize(vec3(-p.xy, 5.0 - p.z)));
  float rim = pow(max(0.0, 1.0 - abs(facing)), 2.2);
  float key = max(dot(n,normalize(vec3(-0.58, 0.78, 0.48))),0.0);
  float bounce = max(dot(n,normalize(vec3(0.12,-0.88,0.46))),0.0);
  float light = 0.11 + 0.72*key*key + 1.55*rim + 0.65*pow(bounce,3.0);
  light += glow + push*0.55;
  light *= mix(0.08, 1.0, smoothstep(-0.18, 0.12, facing));
  light *= smoothstep(-0.96, -0.32, position.y);
  light *= (0.89 + 0.11*drift.x) * (1.0 - dust*0.62) * (1.0 - flight*0.55);
  vec3 color = mix(vec3(0.62,0.64,0.68), vec3(0.97,0.98,1.0), 0.5 - 0.5*n.x);
  color = mix(color, vec3(1.0,1.0,1.0), min(1.0, key*0.9 + rim*0.65 + seed.z*0.16 + glow));
  color = mix(color, vec3(0.96,0.44,0.49), error*0.55);
  gl_PointSize = max(1.0,dpr*size*(0.86 + 0.48*light)*persp*(0.76 + seed.y*0.48));
  tint = vec4(color, min(1.0,light*density));
}
`;

const fragment = `
precision mediump float;
varying vec4 tint;
void main() {
  float a = (1.0 - smoothstep(0.18, 0.5, length(gl_PointCoord - 0.5))) * tint.a;
  gl_FragColor = vec4(tint.rgb*a, a);
}
`;

interface Frame { width: number; height: number; cx: number; cy: number; unit: number; dpr: number }

function createRenderer(canvas: HTMLCanvasElement, bust: Float32Array) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false });
  if (!gl) return;
  const program = gl.createProgram();
  if (!program) return;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) { gl.deleteProgram(program); return; }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  gl.useProgram(program);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const stars = 160;
  const waves = canvas.clientWidth < 640 ? 12000 : 30000;
  const count = stars + waves + bust.length / 6;
  const data = new Float32Array(count * 6);
  const seeds = new Float32Array(count * 3);
  const random = mulberry(83);
  for (let i = 0; i < seeds.length; i++) seeds[i] = random();
  // The figure is entirely within |z| < 0.5. Reserve -1 and -2 for the background.
  for (let i = 0; i < stars + waves; i++) data[i * 6 + 2] = i < stars ? -2 : -1;
  data.set(bust, (stars + waves) * 6);
  const attributes = (values: Float32Array, names: string[]) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
    names.forEach((name, i) => {
      const index = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, 3, gl.FLOAT, false, names.length * 12, i * 12);
    });
    return buffer;
  };
  const geometry = attributes(data, ['position', 'normal']);
  const noise = attributes(seeds, ['seed']);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const center = uniform('center'), scale = uniform('scale'), dpr = uniform('dpr'), size = uniform('size'), density = uniform('density');
  const pointer = uniform('pointer'), look = uniform('look'), state = uniform('state'), time = uniform('time'), age = uniform('age');
  return {
    resize(frame: Frame) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(center, frame.cx * 2 / frame.width - 1, 1 - frame.cy * 2 / frame.height);
      gl.uniform2f(scale, frame.unit * 2 / frame.width, frame.unit * 2 / frame.height);
      gl.uniform1f(dpr, frame.dpr);
      gl.uniform1f(size, Math.max(1.15, frame.unit * 0.0068));
      gl.uniform1f(density, Math.min(1.15, frame.unit / 145));
    },
    draw(seconds: number, elapsed: number, x: number, y: number, presence: number, yaw: number, pitch: number, weights: number[]) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(time, seconds);
      gl.uniform1f(age, elapsed);
      gl.uniform3f(pointer, x, y, presence);
      gl.uniform2f(look, yaw, pitch);
      gl.uniform3fv(state, weights);
      gl.drawArrays(gl.POINTS, 0, count);
    },
    destroy() {
      gl.useProgram(null);
      gl.deleteBuffer(geometry);
      gl.deleteBuffer(noise);
      gl.deleteProgram(program);
    },
  };
}

// A static rendering from the same surface when WebGL is unavailable.
function still(canvas: HTMLCanvasElement, bust: Float32Array, frame: Frame) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { unit, dpr, cx, cy } = frame;
  ctx.setTransform(dpr, 0, 0, dpr, cx * dpr, cy * dpr);
  const random = mulberry(32);
  for (let i = 0; i < Math.min(52000, cx * 88); i++) {
    const x = random() * 2 - 1, u = Math.abs(x), strand = random() * Math.PI;
    const y = -0.1 + 0.29 * Math.sin(7.5*u - 4 - 0.32*Math.sign(x)) + 0.23 * Math.sin(8.6*u + strand)
      + 0.12*Math.sin(10*u+strand*0.73) + (random() - 0.5) ** 3 * 2;
    ctx.fillStyle = '#a4aab6';
    ctx.globalAlpha = (0.08 + random() * 0.34) * smooth(0.42, 1.18, u * cx / unit);
    ctx.fillRect(x * cx, -y * unit, 1.1, 1.1);
  }
  const size = Math.max(0.8, unit * 0.005);
  for (let i = 0; i < bust.length; i += 6) {
    const x = bust[i], y = bust[i+1], z = bust[i+2], nx = bust[i+3], ny = bust[i+4], nz = bust[i+5];
    const scale = unit * 5 / (5 - z);
    const face = nz - (nx*x + ny*y) / (5 - z);
    const light = 0.1 + (1 - Math.abs(face)) ** 2 + 0.58 * Math.max(0, -nx*0.62 + ny*0.78 + nz*0.44) ** 2;
    ctx.fillStyle = nx < 0 ? '#f4f5f7' : '#b2b7c2';
    ctx.globalAlpha = Math.min(1, light) * smooth(-0.18, 0.11, face) * smooth(-0.98, -0.3, y);
    ctx.fillRect(x * scale, -y * scale, size, size);
  }
}

export function createAgent(canvas: HTMLCanvasElement, portrait: HTMLElement, stage: HTMLElement, state: AgentState, paused: boolean, onFallback: () => void): ParticleAgent {
  const bust = buildBust(canvas.clientWidth < 640 ? 34000 : 76000);
  let renderer = createRenderer(canvas, bust);
  const motion = ['listening', 'thinking', 'error'] as const;
  const weights = motion.map(key => Number(key === state));
  let frame: Frame;
  let seconds = paused ? 2 : 0;
  let elapsed = 10, previous = 0, raf = 0;
  let x = 0, y = 0, targetX = 0, targetY = 0, presence = 0, yaw = 0, pitch = 0;
  let over = false, visible = true;

  function draw() {
    if (renderer) renderer.draw(seconds, elapsed, x, y, presence, yaw, pitch, weights);
    else still(canvas, bust, frame);
  }
  function tick(now: number) {
    raf = requestAnimationFrame(tick);
    if (now - previous < 1000 / 45) return;
    const dt = Math.min((now - previous) / 1000, 0.25);
    previous = now;
    elapsed += dt;
    seconds += dt;
    const approach = (v: number, to: number, rate: number) => v + (to - v) * (1 - Math.exp(-dt * rate));
    const follow = over && state === 'idle';
    x = approach(x, targetX, 12);
    y = approach(y, targetY, 12);
    presence = approach(presence, Number(follow), 6);
    yaw = approach(yaw, follow ? 0.52 * Math.tanh(x / 2.4) : 0, 3);
    pitch = approach(pitch, follow ? -0.24 * Math.tanh(y / 1.8) : 0, 3);
    motion.forEach((key, i) => { weights[i] = approach(weights[i], Number(state === key), 4); });
    draw();
  }
  function sync() {
    cancelAnimationFrame(raf);
    if (renderer && !paused && visible && stage.isConnected && !document.hidden) {
      previous = performance.now();
      raf = requestAnimationFrame(tick);
    }
  }
  function measure() {
    const rect = canvas.getBoundingClientRect(), slot = portrait.getBoundingClientRect();
    const { width, height } = rect;
    if (!width || !height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const unit = slot.height / 2.16;
    frame = { width, height, cx: width / 2, cy: slot.top - rect.top + unit * 1.09, unit, dpr };
    canvas.width = Math.round(width*dpr);
    canvas.height = Math.round(height*dpr);
    renderer?.resize(frame);
    draw();
  }
  function fallback() {
    renderer?.destroy();
    renderer = undefined;
    sync();
    const replacement = canvas.cloneNode(false) as HTMLCanvasElement;
    canvas.replaceWith(replacement);
    canvas = replacement;
    onFallback();
    measure();
  }
  function point(event: PointerEvent) {
    if (paused || event.pointerType === 'touch' || !frame) return;
    const rect = canvas.getBoundingClientRect();
    targetX = (event.clientX - rect.left - frame.cx) / frame.unit;
    targetY = (rect.top + frame.cy - event.clientY) / frame.unit;
    over = true;
  }
  const leave = () => { over = false; };
  const resize = new ResizeObserver(measure);
  resize.observe(stage);
  resize.observe(portrait);
  const intersection = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
  intersection.observe(stage);
  const controller = new AbortController();
  const { signal } = controller;
  if (!renderer) fallback();
  else {
    canvas.addEventListener('webglcontextlost', fallback, { signal });
    document.addEventListener('visibilitychange', sync, { signal });
    stage.addEventListener('pointermove', point, { signal });
    stage.addEventListener('pointerleave', leave, { signal });
    measure();
    sync();
  }
  return {
    animated: Boolean(renderer),
    setPaused(value) {
      if (paused === value) return;
      paused = value;
      if (paused) {
        seconds = Math.max(2, seconds);
        elapsed = 10;
        presence = yaw = pitch = 0;
        motion.forEach((key, i) => { weights[i] = Number(key === state); });
        draw();
      }
      sync();
    },
    setState(next) {
      state = next;
      if (paused && renderer) {
        motion.forEach((key, i) => { weights[i] = Number(key === state); });
        draw();
      }
    },
    ripple() { if (!paused) elapsed = 0; },
    destroy() {
      controller.abort();
      resize.disconnect();
      intersection.disconnect();
      cancelAnimationFrame(raf);
      renderer?.destroy();
    },
  };
}
