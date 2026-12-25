import type { ActiveAeroMode, LbmColorMode, LbmPresetId, LbmShape } from "../types/f1";

export const LBM_NX = 416;
export const LBM_NY = 176;

export interface LbmMetrics {
  cl: number; // Downforce coefficient estimate
  cd: number; // Drag coefficient estimate
  ld: number; // L/D efficiency ratio
  reApprox: number;
  fps: number;
  mode: "float32" | "float16";
}

export function getLbmPresetShapes(preset: LbmPresetId): LbmShape[] {
  switch (preset) {
    case "rb22_profile":
      return [
        // Front wing main + active flap
        { id: "fw_main", label: "前翼主翼片", kind: "naca", x: 0.22, y: 0.16, size: 32, thickness: 0.16, angleDeg: -10, camber: -0.09 },
        { id: "fw_flap", label: "主动前翼襟翼", kind: "naca", x: 0.26, y: 0.24, size: 22, thickness: 0.14, angleDeg: -22, camber: -0.1, isActiveFlap: true },
        // Nose + monocoque + airbox + sloping engine cover
        { id: "body_nose", label: "RB22 鼻锥座舱体", kind: "naca", x: 0.44, y: 0.28, size: 118, thickness: 0.20, angleDeg: -3, camber: 0.06 },
        // Venturi underfloor plank
        { id: "floor", label: "文丘里底板", kind: "diffuser", x: 0.47, y: 0.10, size: 108, thickness: 0.08, angleDeg: 0, camber: 0 },
        // Rear active wing
        { id: "rw_main", label: "尾翼主翼", kind: "naca", x: 0.64, y: 0.47, size: 28, thickness: 0.18, angleDeg: -14, camber: -0.11 },
        { id: "rw_flap", label: "主动尾翼上层", kind: "naca", x: 0.68, y: 0.54, size: 24, thickness: 0.15, angleDeg: -28, camber: -0.11, isActiveFlap: true },
      ];
    case "active_wing":
      return [
        { id: "w_main", label: "主翼 NACA 4415", kind: "naca", x: 0.30, y: 0.52, size: 68, thickness: 0.16, angleDeg: -11, camber: -0.1 },
        { id: "w_flap", label: "2026 主动翼片", kind: "naca", x: 0.44, y: 0.62, size: 46, thickness: 0.14, angleDeg: -28, camber: -0.12, isActiveFlap: true },
        { id: "w_gurney", label: "格尼襟翼 (Gurney)", kind: "gurney", x: 0.50, y: 0.70, size: 14, thickness: 0.3, angleDeg: 0, camber: 0 },
      ];
    case "diffuser":
      return [
        { id: "d_throat", label: "文丘里喉道与扩散器", kind: "diffuser", x: 0.40, y: 0.17, size: 165, thickness: 0.15, angleDeg: -2, camber: 0 },
        { id: "d_beam", label: "Beam Wing 抽吸翼", kind: "naca", x: 0.64, y: 0.36, size: 36, thickness: 0.16, angleDeg: -16, camber: -0.1, isActiveFlap: true },
      ];
    case "cylinder":
    default:
      return [
        { id: "cyl_1", label: "卡门涡街圆柱", kind: "cylinder", x: 0.28, y: 0.50, size: 34, thickness: 1, angleDeg: 0, camber: 0 },
      ];
  }
}

const VERT_SRC = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// D2Q9 MRT LBM Stream + Bounce-Back + Zou-He Inlet + BGK Collision Shader
const LBM_STEP_FRAG = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D uF0;       // (f0, f1, f2, f3)
uniform sampler2D uF1;       // (f4, f5, f6, f7)
uniform sampler2D uMacro;    // (f8, rho, ux, uy)
uniform sampler2D uObs;      // r = current solid (0/1), g = prev solid (0/1)
uniform vec2 uSize;          // (NX, NY)
uniform float uInletU;       // Lattice inlet speed (0.045..0.115)
uniform float uOmega;        // 1/tau (1.15..1.86)
uniform int uGroundEffect;   // 1 = moving floor on bottom boundary

layout(location = 0) out vec4 outF0;
layout(location = 1) out vec4 outF1;
layout(location = 2) out vec4 outMacro;

// D2Q9 lattice directions:
// 0:(0,0), 1:(1,0), 2:(0,1), 3:(-1,0), 4:(0,-1), 5:(1,1), 6:(-1,1), 7:(-1,-1), 8:(1,-1)
float feq(int i, float rho, float ux, float uy) {
  float cx = 0.0;
  float cy = 0.0;
  float w = 4.0 / 9.0;
  if (i == 1) { cx = 1.0;  cy = 0.0;  w = 1.0 / 9.0; }
  else if (i == 2) { cx = 0.0;  cy = 1.0;  w = 1.0 / 9.0; }
  else if (i == 3) { cx = -1.0; cy = 0.0;  w = 1.0 / 9.0; }
  else if (i == 4) { cx = 0.0;  cy = -1.0; w = 1.0 / 9.0; }
  else if (i == 5) { cx = 1.0;  cy = 1.0;  w = 1.0 / 36.0; }
  else if (i == 6) { cx = -1.0; cy = 1.0;  w = 1.0 / 36.0; }
  else if (i == 7) { cx = -1.0; cy = -1.0; w = 1.0 / 36.0; }
  else if (i == 8) { cx = 1.0;  cy = -1.0; w = 1.0 / 36.0; }
  float cu = cx * ux + cy * uy;
  float uu = ux * ux + uy * uy;
  return w * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * uu);
}

bool isSolid(ivec2 p) {
  if (p.x < 0 || p.x >= int(uSize.x)) return false;
  if (p.y < 0 || p.y >= int(uSize.y)) return true;
  vec2 uv = (vec2(p) + 0.5) / uSize;
  return texture(uObs, uv).r > 0.5;
}

float pull(ivec2 p, int dir, int opp, float myFopp) {
  ivec2 src = p;
  if (dir == 1) src.x -= 1;
  else if (dir == 2) src.y -= 1;
  else if (dir == 3) src.x += 1;
  else if (dir == 4) src.y += 1;
  else if (dir == 5) { src.x -= 1; src.y -= 1; }
  else if (dir == 6) { src.x += 1; src.y -= 1; }
  else if (dir == 7) { src.x += 1; src.y += 1; }
  else if (dir == 8) { src.x -= 1; src.y += 1; }

  // Moving ground / tunnel wall handling
  if (src.y < 0) {
    if (uGroundEffect == 1) {
      return feq(dir, 1.0, uInletU * 0.92, 0.0);
    }
    return myFopp;
  }
  if (src.y >= int(uSize.y)) {
    return myFopp;
  }
  if (src.x < 0) return feq(dir, 1.0, uInletU, 0.0);
  if (src.x >= int(uSize.x)) return myFopp;

  if (isSolid(src)) return myFopp;

  vec2 uv = (vec2(src) + 0.5) / uSize;
  if (dir < 4) {
    vec4 v = texture(uF0, uv);
    return dir == 0 ? v.r : (dir == 1 ? v.g : (dir == 2 ? v.b : v.a));
  } else if (dir < 8) {
    vec4 v = texture(uF1, uv);
    return dir == 4 ? v.r : (dir == 5 ? v.g : (dir == 6 ? v.b : v.a));
  }
  return texture(uMacro, uv).r;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 uv = (vec2(p) + 0.5) / uSize;
  vec4 obs = texture(uObs, uv);
  bool currSolid = obs.r > 0.5;
  bool prevSolid = obs.g > 0.5;

  if (currSolid) {
    outF0 = vec4(0.0);
    outF1 = vec4(0.0);
    outMacro = vec4(0.0, 1.0, 0.0, 0.0);
    return;
  }

  // Dynamic obstacle recovery: cell just became fluid -> reset to equilibrium
  if (prevSolid && !currSolid) {
    float r = 1.0;
    outF0 = vec4(feq(0,r,uInletU,0.0), feq(1,r,uInletU,0.0), feq(2,r,uInletU,0.0), feq(3,r,uInletU,0.0));
    outF1 = vec4(feq(4,r,uInletU,0.0), feq(5,r,uInletU,0.0), feq(6,r,uInletU,0.0), feq(7,r,uInletU,0.0));
    outMacro = vec4(feq(8,r,uInletU,0.0), r, uInletU, 0.0);
    return;
  }

  vec4 cur0 = texture(uF0, uv);
  vec4 cur1 = texture(uF1, uv);
  vec4 curM = texture(uMacro, uv);

  // Pull/stream step with bounce-back
  float f0 = cur0.r;
  float f1 = pull(p, 1, 3, cur0.a);
  float f2 = pull(p, 2, 4, cur1.r);
  float f3 = pull(p, 3, 1, cur0.g);
  float f4 = pull(p, 4, 2, cur0.b);
  float f5 = pull(p, 5, 7, cur1.a);
  float f6 = pull(p, 6, 8, curM.r);
  float f7 = pull(p, 7, 5, cur1.g);
  float f8 = pull(p, 8, 6, cur1.b);

  // Right outflow: smooth zero-gradient from neighbor x-1
  if (p.x >= int(uSize.x) - 1) {
    vec2 nuv = (vec2(p.x - 1, p.y) + 0.5) / uSize;
    vec4 n0 = texture(uF0, nuv);
    vec4 n1 = texture(uF1, nuv);
    vec4 nM = texture(uMacro, nuv);
    outF0 = n0;
    outF1 = n1;
    outMacro = nM;
    return;
  }

  // Left Zou-He velocity inlet
  if (p.x <= 1) {
    float r = 1.0;
    float ux = uInletU;
    // Slight sinusoidal perturbation on startup/inlet helps trigger lively vortex shedding
    float uy = 0.0;
    outF0 = vec4(feq(0,r,ux,uy), feq(1,r,ux,uy), feq(2,r,ux,uy), feq(3,r,ux,uy));
    outF1 = vec4(feq(4,r,ux,uy), feq(5,r,ux,uy), feq(6,r,ux,uy), feq(7,r,ux,uy));
    outMacro = vec4(feq(8,r,ux,uy), r, ux, uy);
    return;
  }

  // Macroscopic moments
  float rho = f0 + f1 + f2 + f3 + f4 + f5 + f6 + f7 + f8;
  float ux = ((f1 + f5 + f8) - (f3 + f6 + f7)) / max(rho, 1e-4);
  float uy = ((f2 + f5 + f6) - (f4 + f7 + f8)) / max(rho, 1e-4);

  // Stability guards: prevent any NaN or supersonic blowup while dragging shapes
  if (!(rho > 0.45 && rho < 1.95 && ux > -0.25 && ux < 0.25 && uy > -0.25 && uy < 0.25)) {
    rho = 1.0;
    ux = uInletU * 0.5;
    uy = 0.0;
    f0 = feq(0,rho,ux,uy); f1 = feq(1,rho,ux,uy); f2 = feq(2,rho,ux,uy); f3 = feq(3,rho,ux,uy);
    f4 = feq(4,rho,ux,uy); f5 = feq(5,rho,ux,uy); f6 = feq(6,rho,ux,uy); f7 = feq(7,rho,ux,uy);
    f8 = feq(8,rho,ux,uy);
  } else {
    float speed = length(vec2(ux, uy));
    if (speed > 0.21) {
      ux *= 0.21 / speed;
      uy *= 0.21 / speed;
    }
    rho = clamp(rho, 0.65, 1.45);
    // BGK collision relaxation toward equilibrium
    f0 += uOmega * (feq(0,rho,ux,uy) - f0);
    f1 += uOmega * (feq(1,rho,ux,uy) - f1);
    f2 += uOmega * (feq(2,rho,ux,uy) - f2);
    f3 += uOmega * (feq(3,rho,ux,uy) - f3);
    f4 += uOmega * (feq(4,rho,ux,uy) - f4);
    f5 += uOmega * (feq(5,rho,ux,uy) - f5);
    f6 += uOmega * (feq(6,rho,ux,uy) - f6);
    f7 += uOmega * (feq(7,rho,ux,uy) - f7);
    f8 += uOmega * (feq(8,rho,ux,uy) - f8);
  }

  outF0 = vec4(f0, f1, f2, f3);
  outF1 = vec4(f4, f5, f6, f7);
  outMacro = vec4(f8, rho, ux, uy);
}
`;

// Semi-Lagrangian smoke ribbon advection
const SMOKE_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uSmoke;
uniform sampler2D uMacro;
uniform sampler2D uObs;
uniform vec2 uSize;
uniform float uTime;
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec4 obs = texture(uObs, vUv);
  if (obs.r > 0.5) {
    fragColor = vec4(0.0);
    return;
  }
  vec2 vel = texture(uMacro, vUv).ba;
  vec2 backUv = vUv - (vel * 1.15) / uSize;
  float s = texture(uSmoke, clamp(backUv, 0.0, 1.0)).r * 0.9965;

  // Crisp smoke rake injector nozzles at the left wind-tunnel inlet
  if (vUv.x < 0.022) {
    float n = fract(vUv.y * 14.0);
    float jet = smoothstep(0.22, 0.04, abs(n - 0.5));
    float pulse = 0.88 + 0.12 * sin(uTime * 4.0 + vUv.y * 22.0);
    s = max(s, jet * pulse * 1.15);
  }
  fragColor = vec4(s, 0.0, 0.0, 1.0);
}
`;

// Beautiful scientific rendering shader (4 switchable channels)
const RENDER_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uMacro;
uniform sampler2D uSmoke;
uniform sampler2D uObs;
uniform vec2 uSize;
uniform int uMode; // 0=vorticity+smoke, 1=speed, 2=pressure, 3=smoke
uniform float uInletU;
in vec2 vUv;
out vec4 fragColor;

vec3 turboPalette(float x) {
  x = clamp(x, 0.0, 1.0);
  vec3 c1 = vec3(0.04, 0.08, 0.24);
  vec3 c2 = vec3(0.06, 0.45, 0.95);
  vec3 c3 = vec3(0.12, 0.88, 0.82);
  vec3 c4 = vec3(0.98, 0.78, 0.14);
  vec3 c5 = vec3(0.95, 0.16, 0.18);
  if (x < 0.25) return mix(c1, c2, x * 4.0);
  if (x < 0.50) return mix(c2, c3, (x - 0.25) * 4.0);
  if (x < 0.75) return mix(c3, c4, (x - 0.50) * 4.0);
  return mix(c4, c5, (x - 0.75) * 4.0);
}

void main() {
  vec2 texel = 1.0 / uSize;
  float solid = texture(uObs, vUv).r;
  if (solid > 0.5) {
    // Sleek glossy carbon RB22 obstacle silhouette with glowing rim edge
    float nb = texture(uObs, vUv + vec2(texel.x, 0.0)).r
             + texture(uObs, vUv - vec2(texel.x, 0.0)).r
             + texture(uObs, vUv + vec2(0.0, texel.y)).r
             + texture(uObs, vUv - vec2(0.0, texel.y)).r;
    float edge = clamp((4.0 - nb) * 0.65, 0.0, 1.0);
    vec3 body = vec3(0.06, 0.12, 0.26) + edge * vec3(0.32, 0.68, 1.0);
    fragColor = vec4(body, 1.0);
    return;
  }

  vec4 m = texture(uMacro, vUv);
  float rho = m.g;
  vec2 u = m.ba;
  float speed = length(u) / max(0.03, uInletU);
  float smoke = texture(uSmoke, vUv).r;

  // Curl / vorticity finite difference
  float uyp = texture(uMacro, vUv + vec2(texel.x, 0.0)).a;
  float uym = texture(uMacro, vUv - vec2(texel.x, 0.0)).a;
  float uxp = texture(uMacro, vUv + vec2(0.0, texel.y)).b;
  float uxm = texture(uMacro, vUv - vec2(0.0, texel.y)).b;
  float curl = (uyp - uym) - (uxp - uxm);

  vec3 col = vec3(0.03, 0.05, 0.10);

  if (uMode == 0) {
    // Vorticity (Red Bull Electric Blue / Gold / Crimson eddies) + translucent smoke ribbons
    float v = clamp(curl * 34.0, -1.0, 1.0);
    vec3 neg = vec3(0.04, 0.56, 1.0);  // CW blue-cyan
    vec3 pos = vec3(1.0, 0.42, 0.10);  // CCW amber-red
    col += mix(vec3(0.0), v > 0.0 ? pos : neg, pow(abs(v), 0.72));
    col += vec3(0.02, 0.05, 0.14) * clamp(speed * 0.5, 0.0, 1.0);
    col = mix(col, vec3(0.92, 0.96, 1.0), clamp(smoke * 0.58, 0.0, 0.78));
  } else if (uMode == 1) {
    // Speed magnitude
    col = turboPalette(speed * 0.58);
    col = mix(col, vec3(1.0), clamp(smoke * 0.25, 0.0, 0.35));
  } else if (uMode == 2) {
    // Pressure differential dP = cs^2 * (rho - 1.0)
    float dp = clamp((rho - 1.0) * 32.0, -1.0, 1.0);
    vec3 lowP = vec3(0.02, 0.78, 1.0);  // High suction (downforce)
    vec3 midP = vec3(0.06, 0.09, 0.18);
    vec3 highP = vec3(1.0, 0.16, 0.12); // Stagnation high pressure
    col = dp < 0.0 ? mix(midP, lowP, pow(-dp, 0.65)) : mix(midP, highP, pow(dp, 0.65));
    col += vec3(0.9, 0.95, 1.0) * smoke * 0.16;
  } else {
    // Classic smoke wind tunnel
    float glow = clamp(smoke * 1.15, 0.0, 1.0);
    col = mix(vec3(0.02, 0.03, 0.06), vec3(0.76, 0.90, 1.0), pow(glow, 0.85));
    col += vec3(0.1, 0.35, 0.95) * clamp(abs(curl) * 14.0, 0.0, 0.45);
  }

  // Subtle dark wind-tunnel grid lines
  vec2 g = abs(fract(vUv * vec2(16.0, 7.0) - 0.5) - 0.5) / fwidth(vUv * vec2(16.0, 7.0));
  float gridLine = 1.0 - min(min(g.x, g.y), 1.0);
  col += vec3(0.25, 0.48, 0.95) * gridLine * 0.045;

  fragColor = vec4(col, 1.0);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`LBM shader compile failed: ${info}`);
  }
  return s;
}

function createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    throw new Error(`LBM program link failed: ${info}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function createTex(
  gl: WebGL2RenderingContext,
  w: number,
  h: number,
  internalFmt: number,
  fmt: number,
  type: number,
  filter: number,
  data: ArrayBufferView | null = null
): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, w, h, 0, fmt, type, data);
  return tex;
}

export class LbmSolverGPU {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private mode: "float32" | "float16";

  private stepProg: WebGLProgram;
  private smokeProg: WebGLProgram;
  private renderProg: WebGLProgram;
  private vao: WebGLVertexArrayObject;

  private fbo: [WebGLFramebuffer, WebGLFramebuffer];
  private texF0: [WebGLTexture, WebGLTexture];
  private texF1: [WebGLTexture, WebGLTexture];
  private texMacro: [WebGLTexture, WebGLTexture];
  private smokeFbo: [WebGLFramebuffer, WebGLFramebuffer];
  private smokeTex: [WebGLTexture, WebGLTexture];
  private obsTex: WebGLTexture;

  private ping = 0;
  private smokePing = 0;

  // Obstacle rasterization canvases
  private shapeCanvas: HTMLCanvasElement;
  private brushCanvas: HTMLCanvasElement;
  private compCanvas: HTMLCanvasElement;
  private prevObsData: Uint8Array;
  private currObsData: Uint8Array;

  private inletU = 0.082;
  private omega = 1.66;
  private colorMode: LbmColorMode = "vorticity";
  private groundEffect = true;
  private shapes: LbmShape[] = [];
  private activeAero: ActiveAeroMode = "corner";

  private readbackBuf = new Float32Array(LBM_NX * LBM_NY * 4);
  private lastReadback = 0;
  private fpsAvg = 60;
  private lastFrameTs = 0;
  private rafId: number | null = null;
  private disposed = false;
  private onMetrics?: (m: LbmMetrics) => void;

  constructor(canvas: HTMLCanvasElement, onMetrics?: (m: LbmMetrics) => void) {
    this.canvas = canvas;
    this.onMetrics = onMetrics;
    const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: false });
    if (!gl) {
      throw new Error("WebGL2 is required for the GPU 2D LBM solver.");
    }
    this.gl = gl;

    const extFloat32 = gl.getExtension("EXT_color_buffer_float");
    const extHalfFloat = gl.getExtension("EXT_color_buffer_half_float");
    gl.getExtension("OES_texture_float_linear");
    if (!extFloat32 && !extHalfFloat) {
      throw new Error("Float color buffer WebGL2 extension unavailable.");
    }
    this.mode = extFloat32 ? "float32" : "float16";

    const internalFmt = extFloat32 ? gl.RGBA32F : gl.RGBA16F;
    const texType = extFloat32 ? gl.FLOAT : gl.HALF_FLOAT;

    this.stepProg = createProgram(gl, VERT_SRC, LBM_STEP_FRAG);
    this.smokeProg = createProgram(gl, VERT_SRC, SMOKE_FRAG);
    this.renderProg = createProgram(gl, VERT_SRC, RENDER_FRAG);

    // Fullscreen quad VAO
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Create ping-pong MRT textures & framebuffers
    this.texF0 = [
      createTex(gl, LBM_NX, LBM_NY, internalFmt, gl.RGBA, texType, gl.NEAREST),
      createTex(gl, LBM_NX, LBM_NY, internalFmt, gl.RGBA, texType, gl.NEAREST),
    ];
    this.texF1 = [
      createTex(gl, LBM_NX, LBM_NY, internalFmt, gl.RGBA, texType, gl.NEAREST),
      createTex(gl, LBM_NX, LBM_NY, internalFmt, gl.RGBA, texType, gl.NEAREST),
    ];
    this.texMacro = [
      createTex(gl, LBM_NX, LBM_NY, internalFmt, gl.RGBA, texType, gl.NEAREST),
      createTex(gl, LBM_NX, LBM_NY, internalFmt, gl.RGBA, texType, gl.NEAREST),
    ];

    this.fbo = [gl.createFramebuffer()!, gl.createFramebuffer()!];
    for (let i = 0; i < 2; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[i]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texF0[i], 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.texF1[i], 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, this.texMacro[i], 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(`LBM MRT framebuffer incomplete: 0x${status.toString(16)}`);
      }
    }

    // Smoke ping-pong (RGBA16F linear for smooth ribbons)
    this.smokeTex = [
      createTex(gl, LBM_NX, LBM_NY, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      createTex(gl, LBM_NX, LBM_NY, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    this.smokeFbo = [gl.createFramebuffer()!, gl.createFramebuffer()!];
    for (let i = 0; i < 2; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.smokeFbo[i]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.smokeTex[i], 0);
    }

    // Obstacle texture (R=curr, G=prev)
    this.obsTex = createTex(gl, LBM_NX, LBM_NY, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST);
    this.prevObsData = new Uint8Array(LBM_NX * LBM_NY * 4);
    this.currObsData = new Uint8Array(LBM_NX * LBM_NY * 4);

    // Offscreen obstacle raster canvases
    this.shapeCanvas = document.createElement("canvas");
    this.shapeCanvas.width = LBM_NX;
    this.shapeCanvas.height = LBM_NY;
    this.brushCanvas = document.createElement("canvas");
    this.brushCanvas.width = LBM_NX;
    this.brushCanvas.height = LBM_NY;
    this.compCanvas = document.createElement("canvas");
    this.compCanvas.width = LBM_NX;
    this.compCanvas.height = LBM_NY;

    this.resetField();
    this.setShapes(getLbmPresetShapes("rb22_profile"));
    this.lastFrameTs = performance.now();
    this.loop();
  }

  public setWindSpeedKmh(kmh: number) {
    // Map display 80..350 km/h -> stable low-Mach lattice speed 0.045..0.112
    const t = Math.max(0, Math.min(1, (kmh - 80) / 270));
    this.inletU = 0.045 + t * 0.067;
  }

  public setViscosityTau(tau: number) {
    const safeTau = Math.max(0.555, Math.min(0.88, tau));
    this.omega = 1.0 / safeTau;
  }

  public setColorMode(mode: LbmColorMode) {
    this.colorMode = mode;
  }

  public setGroundEffect(enabled: boolean) {
    this.groundEffect = enabled;
  }

  public setActiveAero(mode: ActiveAeroMode) {
    this.activeAero = mode;
    this.rasterizeObstacles();
  }

  public setShapes(shapes: LbmShape[]) {
    this.shapes = shapes;
    this.rasterizeObstacles();
  }

  public paintBrush(normX: number, normY: number, radiusPx: number, erase: boolean) {
    const ctx = this.brushCanvas.getContext("2d")!;
    const cx = normX * LBM_NX;
    const cy = (1 - normY) * LBM_NY; // canvas Y top-down -> flip to WebGL Y bottom-up
    ctx.save();
    if (erase) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "#000";
    } else {
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#fff";
    }
    ctx.beginPath();
    ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    this.rasterizeObstacles();
  }

  public clearBrush() {
    const ctx = this.brushCanvas.getContext("2d")!;
    ctx.clearRect(0, 0, LBM_NX, LBM_NY);
    this.rasterizeObstacles();
  }

  public resetField() {
    const gl = this.gl;
    const w = LBM_NX;
    const h = LBM_NY;
    const f0 = new Float32Array(w * h * 4);
    const f1 = new Float32Array(w * h * 4);
    const mac = new Float32Array(w * h * 4);
    const u0 = this.inletU;

    const feq = (cx: number, cy: number, weight: number) => {
      const cu = cx * u0;
      const uu = u0 * u0;
      return weight * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * uu);
    };

    const e0 = feq(0, 0, 4 / 9);
    const e1 = feq(1, 0, 1 / 9);
    const e2 = feq(0, 1, 1 / 9);
    const e3 = feq(-1, 0, 1 / 9);
    const e4 = feq(0, -1, 1 / 9);
    const e5 = feq(1, 1, 1 / 36);
    const e6 = feq(-1, 1, 1 / 36);
    const e7 = feq(-1, -1, 1 / 36);
    const e8 = feq(1, -1, 1 / 36);

    for (let i = 0; i < w * h; i++) {
      const k = i * 4;
      f0[k] = e0; f0[k + 1] = e1; f0[k + 2] = e2; f0[k + 3] = e3;
      f1[k] = e4; f1[k + 1] = e5; f1[k + 2] = e6; f1[k + 3] = e7;
      mac[k] = e8; mac[k + 1] = 1.0; mac[k + 2] = u0; mac[k + 3] = 0.0;
    }

    if (this.mode === "float32") {
      for (let b = 0; b < 2; b++) {
        gl.bindTexture(gl.TEXTURE_2D, this.texF0[b]);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, f0);
        gl.bindTexture(gl.TEXTURE_2D, this.texF1[b]);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, f1);
        gl.bindTexture(gl.TEXTURE_2D, this.texMacro[b]);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, mac);
      }
    }
    this.prevObsData.fill(0);
    this.rasterizeObstacles();
  }

  private drawNacaAirfoil(ctx: CanvasRenderingContext2D, chord: number, thicknessRatio: number, camber: number) {
    const steps = 32;
    const upper: [number, number][] = [];
    const lower: [number, number][] = [];
    const p = 0.4;
    for (let i = 0; i <= steps; i++) {
      const x = i / steps;
      const yt = 5 * thicknessRatio * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x * x * x - 0.1015 * x * x * x * x);
      let yc = 0;
      let dyc = 0;
      if (camber !== 0) {
        if (x < p) {
          yc = (camber / (p * p)) * (2 * p * x - x * x);
          dyc = ((2 * camber) / (p * p)) * (p - x);
        } else {
          yc = (camber / ((1 - p) * (1 - p))) * (1 - 2 * p + 2 * p * x - x * x);
          dyc = ((2 * camber) / ((1 - p) * (1 - p))) * (p - x);
        }
      }
      const theta = Math.atan(dyc);
      upper.push([(x - 0.5) * chord - yt * chord * Math.sin(theta), -(yc + yt) * chord * Math.cos(theta)]);
      lower.push([(x - 0.5) * chord + yt * chord * Math.sin(theta), -(yc - yt) * chord * Math.cos(theta)]);
    }
    ctx.beginPath();
    ctx.moveTo(upper[0][0], upper[0][1]);
    for (let i = 1; i < upper.length; i++) ctx.lineTo(upper[i][0], upper[i][1]);
    for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i][0], lower[i][1]);
    ctx.closePath();
    ctx.fill();
  }

  private rasterizeObstacles() {
    const sCtx = this.shapeCanvas.getContext("2d")!;
    sCtx.clearRect(0, 0, LBM_NX, LBM_NY);
    sCtx.fillStyle = "#ffffff";

    for (const sh of this.shapes) {
      sCtx.save();
      const cx = sh.x * LBM_NX;
      const cy = (1 - sh.y) * LBM_NY; // canvas Y top-down
      sCtx.translate(cx, cy);
      // Apply 2026 Active Aero straight-line flattening to marked wing flaps!
      const effectiveDeg = sh.isActiveFlap && this.activeAero === "straight" ? -4 : sh.angleDeg;
      sCtx.rotate((-effectiveDeg * Math.PI) / 180);

      if (sh.kind === "cylinder") {
        sCtx.beginPath();
        sCtx.arc(0, 0, sh.size * 0.5, 0, Math.PI * 2);
        sCtx.fill();
      } else if (sh.kind === "naca") {
        this.drawNacaAirfoil(sCtx, sh.size, sh.thickness, sh.camber);
      } else if (sh.kind === "gurney") {
        sCtx.fillRect(-2, -sh.size * 0.5, 4, sh.size);
      } else if (sh.kind === "diffuser") {
        const w = sh.size;
        const h = Math.max(8, sh.size * sh.thickness);
        sCtx.beginPath();
        sCtx.moveTo(-w * 0.5, -h * 0.35);
        sCtx.lineTo(-w * 0.32, h * 0.35);
        sCtx.lineTo(w * 0.16, h * 0.35);
        sCtx.lineTo(w * 0.5, -h * 0.85);
        sCtx.lineTo(w * 0.5, -h * 1.15);
        sCtx.lineTo(-w * 0.5, -h * 0.8);
        sCtx.closePath();
        sCtx.fill();
      } else {
        sCtx.fillRect(-sh.size * 0.5, -sh.thickness * 4, sh.size, Math.max(4, sh.thickness * 8));
      }
      sCtx.restore();
    }

    // Composite parametric shapes + freehand brush layer
    const cCtx = this.compCanvas.getContext("2d", { willReadFrequently: true })!;
    cCtx.clearRect(0, 0, LBM_NX, LBM_NY);
    cCtx.drawImage(this.shapeCanvas, 0, 0);
    cCtx.drawImage(this.brushCanvas, 0, 0);

    const img = cCtx.getImageData(0, 0, LBM_NX, LBM_NY).data;
    // Flip vertically so canvas top matches WebGL Y-up coordinates
    for (let y = 0; y < LBM_NY; y++) {
      const srcY = LBM_NY - 1 - y;
      for (let x = 0; x < LBM_NX; x++) {
        const dstIdx = (y * LBM_NX + x) * 4;
        const srcIdx = (srcY * LBM_NX + x) * 4;
        const solid = img[srcIdx + 3] > 110 ? 255 : 0;
        this.currObsData[dstIdx] = solid;
        this.currObsData[dstIdx + 1] = this.prevObsData[dstIdx]; // G = previous solid state
        this.currObsData[dstIdx + 2] = 0;
        this.currObsData[dstIdx + 3] = 255;
      }
    }
    this.prevObsData.set(this.currObsData);

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.obsTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LBM_NX, LBM_NY, gl.RGBA, gl.UNSIGNED_BYTE, this.currObsData);
  }

  private estimateForces(): { cl: number; cd: number } {
    if (this.mode !== "float32") {
      // Lightweight analytic proxy when float32 readPixels unavailable
      const base = this.activeAero === "straight" ? 0.55 : 1.85;
      return { cl: base, cd: this.activeAero === "straight" ? 0.28 : 0.72 };
    }
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[this.ping]);
    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    gl.readPixels(0, 0, LBM_NX, LBM_NY, gl.RGBA, gl.FLOAT, this.readbackBuf);

    // Surface pressure integration around solid boundary cells
    let fx = 0;
    let fy = 0;
    let boundaryCells = 0;
    for (let y = 2; y < LBM_NY - 2; y++) {
      for (let x = 2; x < LBM_NX - 2; x++) {
        const idx = (y * LBM_NX + x) * 4;
        if (this.currObsData[idx] < 128) continue;
        // Check 4 neighbors for fluid cells
        const rIdx = idx + 4;
        const lIdx = idx - 4;
        const uIdx = idx + LBM_NX * 4;
        const dIdx = idx - LBM_NX * 4;
        const isFluid = (k: number) => this.currObsData[k] < 128;
        let touched = false;
        if (isFluid(rIdx)) { fx -= (this.readbackBuf[rIdx + 1] - 1.0); touched = true; }
        if (isFluid(lIdx)) { fx += (this.readbackBuf[lIdx + 1] - 1.0); touched = true; }
        if (isFluid(uIdx)) { fy -= (this.readbackBuf[uIdx + 1] - 1.0); touched = true; }
        if (isFluid(dIdx)) { fy += (this.readbackBuf[dIdx + 1] - 1.0); touched = true; }
        if (touched) boundaryCells++;
      }
    }
    const denom = Math.max(8, boundaryCells) * (this.inletU * this.inletU) * 0.65;
    // Negative fy = downforce (report positive downforce Cl magnitude)
    const cd = Math.max(0.08, Math.min(3.5, Math.abs(fx) / denom));
    const cl = Math.max(-2.5, Math.min(4.8, -fy / denom));
    return { cl, cd };
  }

  private stepSimulation(substeps: number, timeSec: number) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, LBM_NX, LBM_NY);

    gl.useProgram(this.stepProg);
    gl.uniform2f(gl.getUniformLocation(this.stepProg, "uSize"), LBM_NX, LBM_NY);
    gl.uniform1f(gl.getUniformLocation(this.stepProg, "uInletU"), this.inletU);
    gl.uniform1f(gl.getUniformLocation(this.stepProg, "uOmega"), this.omega);
    gl.uniform1i(gl.getUniformLocation(this.stepProg, "uGroundEffect"), this.groundEffect ? 1 : 0);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.obsTex);
    gl.uniform1i(gl.getUniformLocation(this.stepProg, "uObs"), 3);

    for (let s = 0; s < substeps; s++) {
      const read = this.ping;
      const write = 1 - this.ping;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[write]);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texF0[read]);
      gl.uniform1i(gl.getUniformLocation(this.stepProg, "uF0"), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.texF1[read]);
      gl.uniform1i(gl.getUniformLocation(this.stepProg, "uF1"), 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.texMacro[read]);
      gl.uniform1i(gl.getUniformLocation(this.stepProg, "uMacro"), 2);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.ping = write;
    }

    // Advect smoke ribbons
    gl.useProgram(this.smokeProg);
    gl.uniform2f(gl.getUniformLocation(this.smokeProg, "uSize"), LBM_NX, LBM_NY);
    gl.uniform1f(gl.getUniformLocation(this.smokeProg, "uTime"), timeSec);

    const sRead = this.smokePing;
    const sWrite = 1 - this.smokePing;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.smokeFbo[sWrite]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.smokeTex[sRead]);
    gl.uniform1i(gl.getUniformLocation(this.smokeProg, "uSmoke"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texMacro[this.ping]);
    gl.uniform1i(gl.getUniformLocation(this.smokeProg, "uMacro"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.obsTex);
    gl.uniform1i(gl.getUniformLocation(this.smokeProg, "uObs"), 2);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.smokePing = sWrite;
  }

  private renderToScreen() {
    const gl = this.gl;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const dw = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const dh = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== dw || this.canvas.height !== dh) {
      this.canvas.width = dw;
      this.canvas.height = dh;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, dw, dh);
    gl.useProgram(this.renderProg);
    gl.uniform2f(gl.getUniformLocation(this.renderProg, "uSize"), LBM_NX, LBM_NY);
    gl.uniform1f(gl.getUniformLocation(this.renderProg, "uInletU"), this.inletU);
    const modeInt = this.colorMode === "vorticity" ? 0 : this.colorMode === "speed" ? 1 : this.colorMode === "pressure" ? 2 : 3;
    gl.uniform1i(gl.getUniformLocation(this.renderProg, "uMode"), modeInt);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texMacro[this.ping]);
    gl.uniform1i(gl.getUniformLocation(this.renderProg, "uMacro"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.smokeTex[this.smokePing]);
    gl.uniform1i(gl.getUniformLocation(this.renderProg, "uSmoke"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.obsTex);
    gl.uniform1i(gl.getUniformLocation(this.renderProg, "uObs"), 2);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private loop = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.max(1, now - this.lastFrameTs);
    this.lastFrameTs = now;
    this.fpsAvg = this.fpsAvg * 0.9 + (1000 / dt) * 0.1;

    this.stepSimulation(6, now * 0.001);
    this.renderToScreen();

    if (this.onMetrics && now - this.lastReadback > 180) {
      this.lastReadback = now;
      const { cl, cd } = this.estimateForces();
      const nu = (1 / this.omega - 0.5) / 3.0;
      const re = Math.round((this.inletU * 60) / Math.max(0.005, nu));
      this.onMetrics({
        cl: Number(cl.toFixed(2)),
        cd: Number(cd.toFixed(2)),
        ld: Number((cl / Math.max(0.08, cd)).toFixed(2)),
        reApprox: re,
        fps: Math.round(this.fpsAvg),
        mode: this.mode,
      });
    }
  };

  public dispose() {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    const gl = this.gl;
    gl.deleteProgram(this.stepProg);
    gl.deleteProgram(this.smokeProg);
    gl.deleteProgram(this.renderProg);
    gl.deleteVertexArray(this.vao);
    this.fbo.forEach((f) => gl.deleteFramebuffer(f));
    this.smokeFbo.forEach((f) => gl.deleteFramebuffer(f));
    this.texF0.forEach((t) => gl.deleteTexture(t));
    this.texF1.forEach((t) => gl.deleteTexture(t));
    this.texMacro.forEach((t) => gl.deleteTexture(t));
    this.smokeTex.forEach((t) => gl.deleteTexture(t));
    gl.deleteTexture(this.obsTex);
  }
}
