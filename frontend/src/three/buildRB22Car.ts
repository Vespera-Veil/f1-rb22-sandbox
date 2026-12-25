import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { ActiveAeroMode, Compound } from "../types/f1";

export interface RB22CarRig {
  root: THREE.Group;
  frontFlaps: THREE.Object3D[];
  rearFlap: THREE.Object3D | null;
  wheels: THREE.Object3D[];
  brakeDiscs: THREE.MeshStandardMaterial[];
  rainLight: THREE.MeshStandardMaterial;
  tireMaterials: {
    sidewall: THREE.MeshStandardMaterial[];
    tread: THREE.MeshStandardMaterial[];
  };
  bodyPaint: THREE.MeshPhysicalMaterial;
  setActiveAero: (mode: ActiveAeroMode, lerpAlpha?: number) => void;
  setCompound: (compound: Compound) => void;
  setTireWear: (wear: number) => void;
  setBrakeGlow: (glow: number) => void;
  spinWheels: (windSpeedKmh: number, dt: number) => void;
  pulseRainLight: (timeSec: number) => void;
  dispose: () => void;
}

const COMPOUND_COLOR: Record<Compound, string> = {
  SOFT: "#E10600",
  MEDIUM: "#FFD700",
  HARD: "#F2F4F8",
};

interface LoftStation {
  z: number;
  profile: [number, number][];
}

/**
 * Generates an oval/superellipse ring ordered CCW around +Z starting at bottom-center (0, yMin).
 * v=0 bottom, v=0.25 right flank (+X), v=0.5 top-center, v=0.75 left flank (-X), v=1 bottom.
 */
function superellipseRing(
  halfW: number,
  yBottom: number,
  yTop: number,
  powerTop = 2.0,
  powerBot = 2.4,
  segments = 28,
  centerX = 0,
  pinchTop = 1.0,
  pinchBot = 1.0
): [number, number][] {
  const cy = (yBottom + yTop) * 0.5;
  const hy = Math.max(0.004, (yTop - yBottom) * 0.5);
  const pts: [number, number][] = [];
  for (let i = 0; i <= segments; i++) {
    const theta = -Math.PI * 0.5 + (i / segments) * Math.PI * 2;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const p = st >= 0 ? powerTop : powerBot;
    const yShape = Math.sign(st) * Math.pow(Math.abs(st), 2 / p);
    const widthMod = st >= 0 ? 1 - (1 - pinchTop) * st : 1 - (1 - pinchBot) * (-st);
    const xShape = Math.sign(ct) * Math.pow(Math.abs(ct), 2 / p) * widthMod;
    pts.push([centerX + xShape * halfW, cy + yShape * hy]);
  }
  return pts;
}

/**
 * Builds an indexed, UV-mapped lofted BufferGeometry across longitudinal stations (z).
 * Automatically verifies outward triangle winding relative to station centroids.
 */
function createLoftedGeometry(
  stations: LoftStation[],
  closeFront = true,
  closeBack = true,
  flipX = false
): THREE.BufferGeometry {
  const n = stations.length;
  const m = stations[0].profile.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const zMin = stations[0].z;
  const zMax = stations[n - 1].z;
  const zSpan = Math.max(1e-5, zMax - zMin);

  const centroids: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const st = stations[i];
    const u = (st.z - zMin) / zSpan;
    let cx = 0;
    let cy = 0;
    for (let j = 0; j < m; j++) {
      const px = flipX ? -st.profile[j][0] : st.profile[j][0];
      const py = st.profile[j][1];
      positions.push(px, py, st.z);
      uvs.push(u, j / (m - 1));
      if (j < m - 1) {
        cx += px;
        cy += py;
      }
    }
    centroids.push(new THREE.Vector3(cx / Math.max(1, m - 1), cy / Math.max(1, m - 1), st.z));
  }

  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < m - 1; j++) {
      const a = i * m + j;
      const b = (i + 1) * m + j;
      const c = (i + 1) * m + (j + 1);
      const d = i * m + (j + 1);
      if (flipX) {
        indices.push(a, b, c, a, c, d);
      } else {
        indices.push(a, d, c, a, c, b);
      }
    }
  }

  // Verify outward winding against station centroid
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const norm = new THREE.Vector3();
  const mid = new THREE.Vector3();
  let outwardScore = 0;
  const sampleCount = Math.min(indices.length, 600);
  for (let k = 0; k < sampleCount; k += 3) {
    const ia = indices[k];
    const ib = indices[k + 1];
    const ic = indices[k + 2];
    vA.set(positions[ia * 3], positions[ia * 3 + 1], positions[ia * 3 + 2]);
    vB.set(positions[ib * 3], positions[ib * 3 + 1], positions[ib * 3 + 2]);
    vC.set(positions[ic * 3], positions[ic * 3 + 1], positions[ic * 3 + 2]);
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    norm.crossVectors(e1, e2);
    mid.addVectors(vA, vB).add(vC).multiplyScalar(1 / 3);
    const stIdx = Math.min(n - 1, Math.floor(ia / m));
    mid.sub(centroids[stIdx]);
    outwardScore += norm.dot(mid);
  }
  if (outwardScore < 0) {
    for (let k = 0; k < indices.length; k += 3) {
      const tmp = indices[k + 1];
      indices[k + 1] = indices[k + 2];
      indices[k + 2] = tmp;
    }
  }

  const addCap = (stationIdx: number, facePositiveZ: boolean) => {
    const centerIdx = positions.length / 3;
    const cent = centroids[stationIdx];
    positions.push(cent.x, cent.y, cent.z);
    uvs.push(stationIdx === 0 ? 0 : 1, 0.5);
    const base = stationIdx * m;
    for (let j = 0; j < m - 1; j++) {
      const a = base + j;
      const b = base + j + 1;
      vA.set(positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2]);
      vB.set(positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2]);
      e1.subVectors(vA, cent);
      e2.subVectors(vB, cent);
      norm.crossVectors(e1, e2);
      const wantsPos = facePositiveZ;
      if ((norm.z >= 0) === wantsPos) {
        indices.push(centerIdx, a, b);
      } else {
        indices.push(centerIdx, b, a);
      }
    }
  };

  if (closeFront) addCap(0, false);
  if (closeBack) addCap(n - 1, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createRB22BodyLiveryTexture(): THREE.CanvasTexture {
  const w = 2048;
  const h = 1024;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;

  // Glossy 2026 RB22 midnight navy -> rich electric cobalt blue base
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0.0, "#040E29");
  grad.addColorStop(0.28, "#0A226A");
  grad.addColorStop(0.55, "#0F3496");
  grad.addColorStop(0.82, "#092062");
  grad.addColorStop(1.0, "#040D24");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle vertical wrap shading so lower flank is deeper midnight navy
  const vShade = ctx.createLinearGradient(0, 0, 0, h);
  vShade.addColorStop(0.0, "rgba(0,0,0,0.45)");
  vShade.addColorStop(0.25, "rgba(30,91,255,0.14)");
  vShade.addColorStop(0.5, "rgba(56,145,255,0.18)");
  vShade.addColorStop(0.75, "rgba(30,91,255,0.14)");
  vShade.addColorStop(1.0, "rgba(0,0,0,0.45)");
  ctx.fillStyle = vShade;
  ctx.fillRect(0, 0, w, h);

  // Diagonal jacquard weave pattern (signature 2026 RB22 texture)
  ctx.save();
  ctx.strokeStyle = "rgba(85, 145, 255, 0.12)";
  ctx.lineWidth = 2;
  for (let i = -h; i < w + h; i += 22) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + h, h);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(255, 255, 255, 0.045)";
  for (let i = -h; i < w + h; i += 44) {
    ctx.beginPath();
    ctx.moveTo(i + h, 0);
    ctx.lineTo(i, h);
    ctx.stroke();
  }
  ctx.restore();

  // Heritage white framing stripes + racing crimson accent lines
  ctx.fillStyle = "#F4F7FC";
  ctx.fillRect(140, 145, 1780, 14);
  ctx.fillRect(140, h - 159, 1780, 14);
  ctx.fillStyle = "#E10600";
  ctx.fillRect(160, 159, 1720, 8);
  ctx.fillRect(160, h - 167, 1720, 8);

  // Yellow nosecone tip band (u = 0..0.065)
  ctx.fillStyle = "#FFD200";
  ctx.fillRect(0, 0, 118, h);
  ctx.fillStyle = "#E10600";
  ctx.fillRect(118, 0, 16, h);
  ctx.fillStyle = "#F4F7FC";
  ctx.fillRect(134, 0, 6, h);

  // Dorsal subtle white center pinstripe along top ridge (v = 0.5)
  ctx.fillStyle = "rgba(244, 247, 252, 0.92)";
  ctx.fillRect(140, h * 0.5 - 6, 1500, 12);
  ctx.fillStyle = "#E10600";
  ctx.fillRect(140, h * 0.5 - 2, 1480, 4);

  // Helper to paint crisp bull + golden sun on left & right engine cover flanks
  const drawEngineCoverBull = (cy: number, flipV: boolean) => {
    ctx.save();
    ctx.translate(1430, cy);
    if (flipV) ctx.scale(1, -1);

    const sunGrad = ctx.createRadialGradient(0, 0, 18, 0, 0, 112);
    sunGrad.addColorStop(0, "#FFE561");
    sunGrad.addColorStop(0.68, "#FFB800");
    sunGrad.addColorStop(1, "rgba(255,184,0,0)");
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(0, 0, 114, 0, Math.PI * 2);
    ctx.fill();

    // Stylized charging bull facing toward nose (-u)
    ctx.fillStyle = "#E10600";
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(-118, 10);
    ctx.quadraticCurveTo(-60, -40, -10, -24);
    ctx.quadraticCurveTo(45, -48, 102, -16);
    ctx.quadraticCurveTo(68, 16, 26, 18);
    ctx.quadraticCurveTo(-24, 38, -76, 36);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Subtle Ford / Oracle micro text
    ctx.fillStyle = "#F4F7FC";
    ctx.font = "700 26px 'Chakra Petch', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("FORD", -200, -18);
    ctx.fillStyle = "#93C5FD";
    ctx.font = "600 18px 'Inter', sans-serif";
    ctx.fillText("POWERTRAINS", -200, 6);
    ctx.restore();
  };

  drawEngineCoverBull(h * 0.25, false);
  drawEngineCoverBull(h * 0.75, true);

  // Max Verstappen #3 numeral on nose top & flanks
  ctx.save();
  ctx.translate(385, h * 0.5);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = "#FFFFFF";
  ctx.strokeStyle = "#E10600";
  ctx.lineWidth = 8;
  ctx.font = "900 118px 'Chakra Petch', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.strokeText("3", 0, 0);
  ctx.fillText("3", 0, 0);
  ctx.restore();

  // ORACLE lettering along mid-chassis flanks
  ctx.save();
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "800 42px 'Chakra Petch', sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("ORACLE", 900, h * 0.24);
  ctx.save();
  ctx.translate(900, h * 0.76);
  ctx.scale(1, -1);
  ctx.fillText("ORACLE", 0, 12);
  ctx.restore();
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createSidepodLiveryTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;

  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0.0, "#071B52");
  g.addColorStop(0.45, "#0F389E");
  g.addColorStop(0.85, "#0A2570");
  g.addColorStop(1.0, "#051131");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Jacquard diagonal micro-weave
  ctx.strokeStyle = "rgba(96,165,250,0.11)";
  ctx.lineWidth = 2;
  for (let i = -h; i < w + h; i += 24) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + h, h);
    ctx.stroke();
  }

  // Heritage white + red lower undercut accent line
  ctx.fillStyle = "#F4F7FC";
  ctx.fillRect(0, h * 0.14, w, 14);
  ctx.fillStyle = "#E10600";
  ctx.fillRect(0, h * 0.14 + 14, w, 9);
  ctx.fillStyle = "#F4F7FC";
  ctx.fillRect(0, h * 0.84, w, 12);
  ctx.fillStyle = "#E10600";
  ctx.fillRect(0, h * 0.84 - 9, w, 9);

  // Crisp sidepod ORACLE branding centered on the outer curved flank (oriented upright on both flanks)
  const drawFlank = (cy: number, flip: boolean) => {
    ctx.save();
    ctx.translate(460, cy);
    if (flip) ctx.scale(1, -1);
    ctx.fillStyle = "#E10600";
    ctx.font = "900 70px 'Chakra Petch', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 3;
    ctx.strokeText("ORACLE", 0, -6);
    ctx.fillText("ORACLE", 0, -6);

    ctx.fillStyle = "#FFD700";
    ctx.font = "700 24px 'Chakra Petch', sans-serif";
    ctx.fillText("RED BULL RACING", 0, 40);
    ctx.restore();
  };
  drawFlank(h * 0.36, true);
  drawFlank(h * 0.64, false);

  // Dark cooling louver gill graphic stripes along upper rear ramp
  ctx.fillStyle = "rgba(8,10,16,0.82)";
  for (let i = 0; i < 8; i++) {
    const gx = 520 + i * 32;
    ctx.fillRect(gx, h * 0.46, 12, 34);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createCarbonMaps(): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const s = 256;
  const cMap = document.createElement("canvas");
  const cBump = document.createElement("canvas");
  const cRough = document.createElement("canvas");
  cMap.width = cBump.width = cRough.width = s;
  cMap.height = cBump.height = cRough.height = s;
  const ctxM = cMap.getContext("2d")!;
  const ctxB = cBump.getContext("2d")!;
  const ctxR = cRough.getContext("2d")!;

  ctxM.fillStyle = "#121620";
  ctxM.fillRect(0, 0, s, s);
  ctxB.fillStyle = "#505050";
  ctxB.fillRect(0, 0, s, s);
  ctxR.fillStyle = "#888888";
  ctxR.fillRect(0, 0, s, s);

  const cell = 8;
  for (let y = 0; y < s; y += cell) {
    for (let x = 0; x < s; x += cell) {
      const twill = ((x / cell) + (y / cell)) % 4 < 2;
      ctxM.fillStyle = twill ? "#222938" : "#0D1017";
      ctxM.fillRect(x, y, cell - 1, cell - 1);
      ctxB.fillStyle = twill ? "#D0D0D0" : "#303030";
      ctxB.fillRect(x, y, cell - 1, cell - 1);
      ctxR.fillStyle = twill ? "#5C5C5C" : "#9E9E9E";
      ctxR.fillRect(x, y, cell - 1, cell - 1);
    }
  }

  const mk = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const t = new THREE.CanvasTexture(canvas);
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(10, 10);
    t.anisotropy = 4;
    return t;
  };
  return { map: mk(cMap, true), bumpMap: mk(cBump, false), roughnessMap: mk(cRough, false) };
}

function createBrakeRotorTexture(): THREE.CanvasTexture {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const cx = s / 2;
  ctx.fillStyle = "#1B1E24";
  ctx.fillRect(0, 0, s, s);

  // Swept friction ring
  const grad = ctx.createRadialGradient(cx, cx, 36, cx, cx, 118);
  grad.addColorStop(0.0, "#101216");
  grad.addColorStop(0.42, "#383C46");
  grad.addColorStop(0.75, "#5A5F6C");
  grad.addColorStop(1.0, "#24272F");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cx, 118, 0, Math.PI * 2);
  ctx.fill();

  // Cross-drilled ventilation holes
  ctx.fillStyle = "#080A0E";
  for (let a = 0; a < 24; a++) {
    const ang = (a / 24) * Math.PI * 2;
    for (const r of [64, 80, 96]) {
      const rx = cx + Math.cos(ang + r * 0.015) * r;
      const ry = cx + Math.sin(ang + r * 0.015) * r;
      ctx.beginPath();
      ctx.arc(rx, ry, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTireSidewallTexture(compound: Compound): THREE.CanvasTexture {
  const s = 512;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const cx = 256;
  const cy = 256;

  // Deep vulcanized matte tire rubber with subtle radial sheen
  ctx.fillStyle = "#0E1014";
  ctx.fillRect(0, 0, s, s);
  const bg = ctx.createRadialGradient(cx, cy, 120, cx, cy, 256);
  bg.addColorStop(0.0, "#0A0C10");
  bg.addColorStop(0.55, "#191C22");
  bg.addColorStop(0.85, "#12151B");
  bg.addColorStop(1.0, "#0B0D11");
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(cx, cy, 256, 0, Math.PI * 2);
  ctx.fill();

  const color = COMPOUND_COLOR[compound];
  // Outer iconic Pirelli stripe arcs
  ctx.strokeStyle = color;
  ctx.lineWidth = 17;
  ctx.beginPath();
  ctx.arc(cx, cy, 198, 0.24, Math.PI - 0.24);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 198, Math.PI + 0.24, Math.PI * 2 - 0.24);
  ctx.stroke();

  // Inner subtle bracket ring
  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, 166, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.font = "800 28px 'Chakra Petch', sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("PIRELLI", cx, 62);
  ctx.fillText("P ZERO", cx, 468);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createWingFlapGeometry(span: number, chord: number, thickness: number, sweep = 0): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-chord * 0.5, 0);
  shape.quadraticCurveTo(-chord * 0.08, thickness * 1.55, chord * 0.5, thickness * 0.08);
  shape.quadraticCurveTo(-chord * 0.05, -thickness * 0.42, -chord * 0.5, 0);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: span,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.004,
    bevelSegments: 2,
    curveSegments: 16,
  });
  geo.translate(0, 0, -span * 0.5);
  geo.rotateY(Math.PI / 2);

  if (sweep !== 0) {
    const pos = geo.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const t = Math.abs(x) / Math.max(0.001, span * 0.5);
      pos.setZ(i, pos.getZ(i) + t * t * sweep);
    }
    pos.needsUpdate = true;
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Rounded 18-inch F1 slick tire tread geometry generated via LatheGeometry.
 * Axis oriented along X; bottoms flush at y = -radius.
 */
function createRoundedTireTreadGeometry(radius: number, width: number, innerR: number): THREE.LatheGeometry {
  const hw = width * 0.5;
  const shoulder = 0.055;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(innerR, -hw + 0.02),
    new THREE.Vector2(radius * 0.80, -hw),
    new THREE.Vector2(radius * 0.94, -hw + 0.006),
    new THREE.Vector2(radius - 0.012, -hw + shoulder * 0.65),
    new THREE.Vector2(radius, -hw + shoulder),
    new THREE.Vector2(radius, hw - shoulder),
    new THREE.Vector2(radius - 0.012, hw - shoulder * 0.65),
    new THREE.Vector2(radius * 0.94, hw - 0.006),
    new THREE.Vector2(radius * 0.80, hw),
    new THREE.Vector2(innerR, hw - 0.02),
  ];
  const geo = new THREE.LatheGeometry(pts, 40);
  geo.rotateZ(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Procedural high-craft 2026 Oracle Red Bull Racing RB22 (#3)
 * Orientation: car nose points toward -Z (airflow travels -Z -> +Z)
 * Ground contact: wheel bottoms rest flush on y = 0.0
 */
export function buildRB22Car(): RB22CarRig {
  const root = new THREE.Group();
  root.name = "RB22_ROOT";

  const texturesToDispose: THREE.Texture[] = [];
  const geometriesToDispose: THREE.BufferGeometry[] = [];
  const materialsToDispose: THREE.Material[] = [];

  const bodyLiveryTex = createRB22BodyLiveryTexture();
  const sidepodLiveryTex = createSidepodLiveryTexture();
  const carbonMaps = createCarbonMaps();
  const brakeRotorTex = createBrakeRotorTexture();
  const sidewallTex: Record<Compound, THREE.CanvasTexture> = {
    SOFT: createTireSidewallTexture("SOFT"),
    MEDIUM: createTireSidewallTexture("MEDIUM"),
    HARD: createTireSidewallTexture("HARD"),
  };
  texturesToDispose.push(
    bodyLiveryTex,
    sidepodLiveryTex,
    carbonMaps.map,
    carbonMaps.bumpMap,
    carbonMaps.roughnessMap,
    brakeRotorTex,
    sidewallTex.SOFT,
    sidewallTex.MEDIUM,
    sidewallTex.HARD
  );

  // === MATERIALS ===
  const bodyPaint = new THREE.MeshPhysicalMaterial({
    map: bodyLiveryTex,
    color: 0xffffff,
    metalness: 0.42,
    roughness: 0.22,
    clearcoat: 0.92,
    clearcoatRoughness: 0.08,
    reflectivity: 0.95,
    envMapIntensity: 1.05,
  });

  const sidepodPaint = new THREE.MeshPhysicalMaterial({
    map: sidepodLiveryTex,
    color: 0xffffff,
    metalness: 0.42,
    roughness: 0.22,
    clearcoat: 0.92,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.05,
  });

  const glossBlueSolid = new THREE.MeshPhysicalMaterial({
    color: 0x0b2572,
    metalness: 0.46,
    roughness: 0.20,
    clearcoat: 0.95,
    clearcoatRoughness: 0.07,
    envMapIntensity: 1.1,
  });

  const heritageWhiteMat = new THREE.MeshPhysicalMaterial({
    color: 0xdbe2ee,
    metalness: 0.08,
    roughness: 0.28,
    clearcoat: 0.65,
    clearcoatRoughness: 0.14,
    envMapIntensity: 0.65,
  });

  const rbRedMat = new THREE.MeshPhysicalMaterial({
    color: 0xe10600,
    metalness: 0.28,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.4,
  });

  const rbYellowMat = new THREE.MeshPhysicalMaterial({
    color: 0xffd200,
    metalness: 0.36,
    roughness: 0.18,
    clearcoat: 0.95,
    clearcoatRoughness: 0.06,
  });

  const carbonMat = new THREE.MeshPhysicalMaterial({
    map: carbonMaps.map,
    bumpMap: carbonMaps.bumpMap,
    bumpScale: 0.008,
    roughnessMap: carbonMaps.roughnessMap,
    color: 0x2a3140,
    metalness: 0.38,
    roughness: 0.48,
    clearcoat: 0.35,
    clearcoatRoughness: 0.22,
    envMapIntensity: 1.15,
  });

  const darkCavityMat = new THREE.MeshStandardMaterial({
    color: 0x05070b,
    roughness: 0.9,
    metalness: 0.1,
  });

  const titaniumMat = new THREE.MeshStandardMaterial({
    color: 0xa4b0c2,
    metalness: 0.92,
    roughness: 0.22,
    envMapIntensity: 1.35,
  });

  const exhaustMat = new THREE.MeshStandardMaterial({
    color: 0x6f7c91,
    metalness: 0.95,
    roughness: 0.24,
    emissive: 0x3b2458,
    emissiveIntensity: 0.22,
  });

  const rimMat = new THREE.MeshStandardMaterial({
    color: 0x626e84,
    metalness: 0.88,
    roughness: 0.24,
    envMapIntensity: 1.25,
  });

  const caliperMat = new THREE.MeshPhysicalMaterial({
    color: 0xc2c9d4,
    metalness: 0.78,
    roughness: 0.26,
    clearcoat: 0.6,
  });

  const rainLight = new THREE.MeshStandardMaterial({
    color: 0xff1616,
    emissive: 0xff0000,
    emissiveIntensity: 2.2,
    roughness: 0.18,
  });

  const visorMat = new THREE.MeshPhysicalMaterial({
    color: 0x080d22,
    metalness: 0.95,
    roughness: 0.06,
    clearcoat: 1.0,
    iridescence: 0.85,
    iridescenceIOR: 1.4,
    envMapIntensity: 1.8,
  });

  const shiftLedMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });

  materialsToDispose.push(
    bodyPaint,
    sidepodPaint,
    glossBlueSolid,
    heritageWhiteMat,
    rbRedMat,
    rbYellowMat,
    carbonMat,
    darkCavityMat,
    titaniumMat,
    exhaustMat,
    rimMat,
    caliperMat,
    rainLight,
    visorMat,
    shiftLedMat
  );

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometriesToDispose.push(g);
    return g;
  };

  // === 1. SCULPTED MONOCOQUE, NOSECONE & ENGINE COVER (CONTINUOUS LOFT) ===
  const spineStations: LoftStation[] = [
    { z: -2.62, profile: superellipseRing(0.085, 0.155, 0.225, 2.2, 2.4, 28, 0, 0.9, 1.0) },
    { z: -2.38, profile: superellipseRing(0.145, 0.165, 0.295, 2.3, 2.6, 28, 0, 0.92, 1.0) },
    { z: -1.96, profile: superellipseRing(0.205, 0.185, 0.405, 2.4, 2.8, 28, 0, 0.92, 1.02) },
    { z: -1.48, profile: superellipseRing(0.255, 0.19, 0.505, 2.5, 3.0, 28, 0, 0.90, 1.04) },
    { z: -0.96, profile: superellipseRing(0.285, 0.155, 0.575, 2.5, 3.2, 28, 0, 0.88, 1.05) },
    { z: -0.45, profile: superellipseRing(0.305, 0.135, 0.585, 2.4, 3.2, 28, 0, 0.86, 1.05) },
    { z: -0.05, profile: superellipseRing(0.305, 0.135, 0.525, 2.2, 3.2, 28, 0, 0.88, 1.05) },
    { z: 0.28, profile: superellipseRing(0.315, 0.135, 0.68, 2.2, 3.2, 28, 0, 0.62, 1.06) },
    { z: 0.52, profile: superellipseRing(0.335, 0.135, 0.895, 2.1, 3.2, 28, 0, 0.44, 1.08) },
    { z: 0.98, profile: superellipseRing(0.32, 0.135, 0.855, 2.0, 3.2, 28, 0, 0.40, 1.04) },
    { z: 1.48, profile: superellipseRing(0.245, 0.145, 0.725, 2.0, 2.8, 28, 0, 0.42, 0.95) },
    { z: 1.98, profile: superellipseRing(0.155, 0.185, 0.535, 2.0, 2.5, 28, 0, 0.50, 0.88) },
    { z: 2.38, profile: superellipseRing(0.095, 0.235, 0.385, 2.1, 2.3, 28, 0, 0.70, 0.85) },
  ];
  const monocoque = new THREE.Mesh(trackGeo(createLoftedGeometry(spineStations, true, true)), bodyPaint);
  monocoque.castShadow = true;
  monocoque.receiveShadow = true;
  root.add(monocoque);

  // Airbox dark recessed intake throat + rim
  const airboxRim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.095, 0.018, 12, 24)), carbonMat);
  airboxRim.scale.set(1.12, 0.88, 1.0);
  airboxRim.position.set(0, 0.79, 0.42);
  root.add(airboxRim);
  const airboxInlet = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.088, 0.088, 0.12, 20)), darkCavityMat);
  airboxInlet.rotation.x = Math.PI / 2;
  airboxInlet.scale.set(1.1, 1.0, 0.84);
  airboxInlet.position.set(0, 0.79, 0.46);
  root.add(airboxInlet);

  // T-cam aero mast & yellow camera pod (#3)
  const tCamMast = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.032, 0.12, 0.12)), carbonMat);
  tCamMast.position.set(0, 0.94, 0.50);
  root.add(tCamMast);
  const tCamWing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.40, 0.028, 0.075)), rbYellowMat);
  tCamWing.position.set(0, 1.005, 0.50);
  tCamWing.castShadow = true;
  root.add(tCamWing);

  // Sculpted Shark Fin engine cover spine
  const finShape = new THREE.Shape();
  finShape.moveTo(0.56, 0.88);
  finShape.quadraticCurveTo(1.22, 0.87, 2.08, 0.64);
  finShape.lineTo(2.08, 0.46);
  finShape.quadraticCurveTo(1.40, 0.60, 0.56, 0.70);
  finShape.closePath();
  const finGeo = trackGeo(
    new THREE.ExtrudeGeometry(finShape, { depth: 0.018, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, curveSegments: 16 })
  );
  finGeo.translate(0, 0, -0.009);
  finGeo.rotateY(-Math.PI / 2);
  const sharkFin = new THREE.Mesh(finGeo, rbRedMat);
  sharkFin.castShadow = true;
  root.add(sharkFin);

  // === 2. SCULPTED UNDERCUT DOWNWASH SIDEPODS ===
  const sidepodStations: LoftStation[] = [
    // Overbite shark-mouth inlet edge at z = -0.68
    { z: -0.68, profile: superellipseRing(0.24, 0.25, 0.51, 2.4, 2.8, 22, 0.50, 0.86, 0.92) },
    { z: -0.35, profile: superellipseRing(0.32, 0.21, 0.56, 2.5, 2.9, 22, 0.58, 0.88, 0.85) },
    { z: 0.12, profile: superellipseRing(0.33, 0.18, 0.55, 2.4, 3.0, 22, 0.58, 0.82, 0.88) },
    { z: 0.62, profile: superellipseRing(0.29, 0.16, 0.48, 2.3, 2.8, 22, 0.52, 0.78, 0.92) },
    { z: 1.18, profile: superellipseRing(0.22, 0.145, 0.36, 2.2, 2.6, 22, 0.42, 0.74, 0.95) },
    { z: 1.72, profile: superellipseRing(0.14, 0.145, 0.255, 2.1, 2.4, 22, 0.27, 0.72, 0.92) },
    { z: 2.02, profile: superellipseRing(0.08, 0.165, 0.225, 2.0, 2.2, 22, 0.15, 0.78, 0.90) },
  ];
  const sidepodGeoR = trackGeo(createLoftedGeometry(sidepodStations, true, true, false));
  const sidepodGeoL = trackGeo(createLoftedGeometry(sidepodStations, true, true, true));

  const podR = new THREE.Mesh(sidepodGeoR, sidepodPaint);
  podR.castShadow = true;
  podR.receiveShadow = true;
  root.add(podR);
  const podL = new THREE.Mesh(sidepodGeoL, sidepodPaint);
  podL.castShadow = true;
  podL.receiveShadow = true;
  root.add(podL);

  for (const s of [-1, 1]) {
    // Dark recessed cooling inlet cavity + overbite carbon lip
    const inletCavity = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.36, 0.16, 0.16)), darkCavityMat);
    inletCavity.position.set(s * 0.50, 0.38, -0.63);
    root.add(inletCavity);

    const lip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.42, 0.022, 0.14)), carbonMat);
    lip.position.set(s * 0.50, 0.48, -0.68);
    lip.rotation.x = 0.08;
    root.add(lip);

    // Sculpted cannon cooling shoulder bulge flanking the engine cover
    const cannonGeo = trackGeo(new THREE.CylinderGeometry(0.06, 0.095, 1.38, 16));
    cannonGeo.rotateX(Math.PI / 2);
    cannonGeo.scale(1.15, 0.78, 1.0);
    const cannon = new THREE.Mesh(cannonGeo, glossBlueSolid);
    cannon.position.set(s * 0.24, 0.57, 1.25);
    cannon.rotation.y = s * -0.07;
    cannon.rotation.x = 0.10;
    cannon.castShadow = true;
    root.add(cannon);

    // Aero wing mirror + curved carbon stalk
    const stalkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * 0.31, 0.52, -0.44),
      new THREE.Vector3(s * 0.48, 0.58, -0.49),
      new THREE.Vector3(s * 0.61, 0.59, -0.50),
    ]);
    const stalk = new THREE.Mesh(trackGeo(new THREE.TubeGeometry(stalkCurve, 12, 0.014, 8, false)), carbonMat);
    root.add(stalk);
    const mirror = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.06, 16, 12)), heritageWhiteMat);
    mirror.scale.set(1.35, 0.55, 0.78);
    mirror.position.set(s * 0.63, 0.60, -0.50);
    mirror.castShadow = true;
    root.add(mirror);
  }

  // === 3. RECESSED COCKPIT, DRIVER, STEERING WHEEL & HALO ===
  const cockpitWell = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.42, 0.16, 0.74)), darkCavityMat);
  cockpitWell.position.set(0, 0.49, -0.08);
  root.add(cockpitWell);

  // Driver shoulders / Nomex suit & HANS collar
  const shoulders = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.16, 0.19, 0.16, 16)), darkCavityMat);
  shoulders.scale.set(1.18, 0.85, 0.82);
  shoulders.position.set(0, 0.51, 0.06);
  root.add(shoulders);

  // F1 butterfly steering wheel with shift LEDs
  const sw = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.24, 0.11, 0.025)), carbonMat);
  sw.position.set(0, 0.525, -0.34);
  sw.rotation.x = -0.35;
  root.add(sw);
  const swLeds = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.12, 0.014, 0.028)), shiftLedMat);
  swLeds.position.set(0, 0.568, -0.35);
  root.add(swLeds);

  // Max Verstappen #3 helmet (white + blue/red stripes + curved dark iridium visor)
  const helmet = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.132, 28, 22)), heritageWhiteMat);
  helmet.scale.set(0.94, 0.99, 1.13);
  helmet.position.set(0, 0.635, -0.01);
  helmet.castShadow = true;
  root.add(helmet);

  const visorGeo = trackGeo(new THREE.SphereGeometry(0.136, 22, 14, -Math.PI * 0.82, Math.PI * 0.64, Math.PI * 0.30, Math.PI * 0.28));
  const visor = new THREE.Mesh(visorGeo, visorMat);
  visor.scale.set(0.95, 0.99, 1.14);
  visor.position.set(0, 0.635, -0.012);
  root.add(visor);

  const helmetCrown = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.134, 18, 12, -Math.PI * 0.65, Math.PI * 0.30, 0.06, Math.PI * 0.32)), rbRedMat);
  helmetCrown.scale.set(0.95, 1.0, 1.13);
  helmetCrown.position.set(0, 0.638, -0.008);
  root.add(helmetCrown);

  // Swept teardrop-feel carbon Halo hoop & central fairing pillar
  const haloCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.295, 0.56, 0.28),
    new THREE.Vector3(-0.285, 0.725, -0.14),
    new THREE.Vector3(-0.14, 0.755, -0.39),
    new THREE.Vector3(0.0, 0.76, -0.46),
    new THREE.Vector3(0.14, 0.755, -0.39),
    new THREE.Vector3(0.285, 0.725, -0.14),
    new THREE.Vector3(0.295, 0.56, 0.28),
  ]);
  const haloTube = new THREE.Mesh(trackGeo(new THREE.TubeGeometry(haloCurve, 40, 0.032, 14, false)), carbonMat);
  haloTube.castShadow = true;
  root.add(haloTube);

  const haloPillar = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.024, 0.038, 0.24, 12)), carbonMat);
  haloPillar.scale.set(0.85, 1.0, 1.55);
  haloPillar.position.set(0, 0.645, -0.495);
  haloPillar.rotation.x = 0.44;
  haloPillar.castShadow = true;
  root.add(haloPillar);

  // === 4. MULTI-LAYER VENTURI FLOOR, FENCES, EDGE-WING & DIFFUSER ===
  const floorShape = new THREE.Shape();
  floorShape.moveTo(-0.32, -1.26);
  floorShape.lineTo(0.32, -1.26);
  floorShape.lineTo(0.92, -0.78);
  floorShape.lineTo(0.95, 1.28);
  floorShape.lineTo(0.62, 2.02);
  floorShape.lineTo(0.50, 2.26);
  floorShape.lineTo(-0.50, 2.26);
  floorShape.lineTo(-0.62, 2.02);
  floorShape.lineTo(-0.95, 1.28);
  floorShape.lineTo(-0.92, -0.78);
  floorShape.closePath();

  const floorGeo = trackGeo(
    new THREE.ExtrudeGeometry(floorShape, { depth: 0.038, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.010, bevelSegments: 2 })
  );
  floorGeo.rotateX(Math.PI / 2);
  const floorMesh = new THREE.Mesh(floorGeo, carbonMat);
  floorMesh.position.y = 0.095;
  floorMesh.castShadow = true;
  floorMesh.receiveShadow = true;
  root.add(floorMesh);

  // Venturi tunnel entry fences + sculpted floor edge wings
  for (const s of [-1, 1]) {
    // Edge wing blade
    const edgeWing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.055, 0.022, 1.88)), carbonMat);
    edgeWing.position.set(s * 0.945, 0.115, 0.25);
    edgeWing.rotation.z = s * -0.18;
    edgeWing.castShadow = true;
    root.add(edgeWing);

    // Heritage white floor-edge highlight strip
    const floorStripe = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.016, 0.012, 1.72)), heritageWhiteMat);
    floorStripe.position.set(s * 0.96, 0.132, 0.22);
    root.add(floorStripe);

    // Venturi entry strakes
    for (const xf of [0.42, 0.58, 0.74]) {
      const fence = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.014, 0.145, 0.42)), carbonMat);
      fence.position.set(s * xf, 0.125, -0.76);
      fence.rotation.y = s * -0.16;
      root.add(fence);
    }
  }

  // Upswept Rear Diffuser + vertical strakes
  const diffDeck = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.96, 0.032, 0.78)), carbonMat);
  diffDeck.position.set(0, 0.215, 2.28);
  diffDeck.rotation.x = -0.32;
  diffDeck.castShadow = true;
  root.add(diffDeck);

  for (let i = -3; i <= 3; i++) {
    const strake = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.016, 0.19, 0.58)), carbonMat);
    strake.position.set(i * 0.135, 0.165, 2.28);
    root.add(strake);
  }

  // Titanium central exhaust tailpipe + twin wastegates
  const exhaust = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.062, 0.072, 0.34, 20)), exhaustMat);
  exhaust.rotation.x = Math.PI / 2 - 0.08;
  exhaust.position.set(0, 0.34, 2.38);
  root.add(exhaust);
  const exhaustInner = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.052, 0.052, 0.06, 16)), darkCavityMat);
  exhaustInner.rotation.x = Math.PI / 2 - 0.08;
  exhaustInner.position.set(0, 0.352, 2.54);
  root.add(exhaustInner);

  for (const s of [-1, 1]) {
    const wg = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.022, 0.024, 0.22, 12)), titaniumMat);
    wg.rotation.x = Math.PI / 2 - 0.06;
    wg.position.set(s * 0.082, 0.31, 2.40);
    root.add(wg);
  }

  // Pulsing central FIA LED rear rain light
  const rainBar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.068, 0.115, 0.065)), rainLight);
  rainBar.position.set(0, 0.255, 2.66);
  root.add(rainBar);

  // === 5. 2026 ACTIVE AERODYNAMICS: FRONT WING (SWEPT MULTI-ELEMENT) ===
  const frontWingGroup = new THREE.Group();
  frontWingGroup.position.set(0, 0.115, -2.52);
  root.add(frontWingGroup);

  // Twin nose pylons
  for (const s of [-1, 1]) {
    const py = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.022, 0.11, 0.22)), carbonMat);
    py.position.set(s * 0.072, 0.065, 0.05);
    frontWingGroup.add(py);
  }

  const fwMain = new THREE.Mesh(trackGeo(createWingFlapGeometry(1.94, 0.28, 0.026, 0.16)), carbonMat);
  fwMain.position.set(0, 0.012, 0.02);
  fwMain.rotation.x = 0.14;
  fwMain.castShadow = true;
  frontWingGroup.add(fwMain);

  const frontFlaps: THREE.Object3D[] = [];
  for (let i = 0; i < 2; i++) {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.068 + i * 0.062, 0.14 + i * 0.12);
    const flapMesh = new THREE.Mesh(
      trackGeo(createWingFlapGeometry(1.90 - i * 0.05, 0.165, 0.020, 0.14)),
      i === 0 ? glossBlueSolid : heritageWhiteMat
    );
    flapMesh.castShadow = true;
    pivot.add(flapMesh);
    frontWingGroup.add(pivot);
    frontFlaps.push(pivot);
  }

  // Sculpted curved Front Wing Endplates + footplates + diveplanes
  const fwEpShape = new THREE.Shape();
  fwEpShape.moveTo(-0.24, 0.0);
  fwEpShape.lineTo(0.32, 0.0);
  fwEpShape.quadraticCurveTo(0.36, 0.14, 0.24, 0.29);
  fwEpShape.lineTo(-0.14, 0.25);
  fwEpShape.quadraticCurveTo(-0.26, 0.14, -0.24, 0.0);
  const fwEpGeo = trackGeo(
    new THREE.ExtrudeGeometry(fwEpShape, { depth: 0.022, bevelEnabled: true, bevelSize: 0.005, bevelThickness: 0.005, curveSegments: 14 })
  );
  fwEpGeo.translate(0, 0, -0.011);
  fwEpGeo.rotateY(-Math.PI / 2);

  for (const s of [-1, 1]) {
    const ep = new THREE.Mesh(fwEpGeo, glossBlueSolid);
    ep.position.set(s * 0.975, 0.005, 0.20);
    ep.castShadow = true;
    frontWingGroup.add(ep);

    const epRed = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.030, 0.036, 0.42)), rbRedMat);
    epRed.position.set(s * 0.975, 0.22, 0.22);
    frontWingGroup.add(epRed);

    const diveplane = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.068, 0.014, 0.26)), carbonMat);
    diveplane.position.set(s * 1.005, 0.10, 0.18);
    diveplane.rotation.x = 0.24;
    frontWingGroup.add(diveplane);
  }

  // === 6. 2026 ACTIVE AERODYNAMICS: REAR WING + SWAN-NECK PYLONS + BEAM WING ===
  const rearWingGroup = new THREE.Group();
  rearWingGroup.position.set(0, 0.85, 2.48);
  root.add(rearWingGroup);

  const pylonShape = new THREE.Shape();
  pylonShape.moveTo(-0.18, -0.50);
  pylonShape.quadraticCurveTo(-0.16, -0.10, -0.08, 0.06);
  pylonShape.lineTo(0.06, 0.04);
  pylonShape.quadraticCurveTo(-0.04, -0.22, -0.06, -0.50);
  pylonShape.closePath();
  const pylonGeo = trackGeo(new THREE.ExtrudeGeometry(pylonShape, { depth: 0.022, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004 }));
  pylonGeo.translate(0, 0, -0.011);
  pylonGeo.rotateY(-Math.PI / 2);

  for (const s of [-1, 1]) {
    const pylon = new THREE.Mesh(pylonGeo, carbonMat);
    pylon.position.set(s * 0.135, 0, 0.02);
    pylon.castShadow = true;
    rearWingGroup.add(pylon);
  }

  // Central DRS / Active-Aero actuator pod
  const actuator = new THREE.Mesh(trackGeo(new THREE.CapsuleGeometry(0.028, 0.14, 6, 12)), carbonMat);
  actuator.rotation.x = Math.PI / 2;
  actuator.position.set(0, 0.06, 0.02);
  rearWingGroup.add(actuator);

  // Dual-element lower Beam Wing
  const beamUpper = new THREE.Mesh(trackGeo(createWingFlapGeometry(0.94, 0.16, 0.020, 0.04)), carbonMat);
  beamUpper.position.set(0, -0.39, 0.06);
  beamUpper.rotation.x = 0.25;
  rearWingGroup.add(beamUpper);
  const beamLower = new THREE.Mesh(trackGeo(createWingFlapGeometry(0.92, 0.13, 0.018, 0.04)), carbonMat);
  beamLower.position.set(0, -0.49, 0.00);
  beamLower.rotation.x = 0.18;
  rearWingGroup.add(beamLower);

  // Rear Wing Mainplane
  const rwMain = new THREE.Mesh(trackGeo(createWingFlapGeometry(0.99, 0.25, 0.026)), glossBlueSolid);
  rwMain.position.set(0, -0.03, -0.03);
  rwMain.rotation.x = 0.24;
  rwMain.castShadow = true;
  rearWingGroup.add(rwMain);

  // Animated upper Active Aero Flap
  const rearFlapPivot = new THREE.Group();
  rearFlapPivot.position.set(0, 0.105, 0.08);
  const rwFlap = new THREE.Mesh(trackGeo(createWingFlapGeometry(0.99, 0.22, 0.023)), heritageWhiteMat);
  rwFlap.castShadow = true;
  rearFlapPivot.add(rwFlap);
  const gurney = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.97, 0.024, 0.028)), rbRedMat);
  gurney.position.set(0, 0.016, 0.10);
  rearFlapPivot.add(gurney);
  rearWingGroup.add(rearFlapPivot);

  // Sculpted curved Rear Wing Endplates
  const rwEpShape = new THREE.Shape();
  rwEpShape.moveTo(-0.20, -0.26);
  rwEpShape.quadraticCurveTo(-0.24, 0.04, -0.14, 0.20);
  rwEpShape.lineTo(0.24, 0.20);
  rwEpShape.quadraticCurveTo(0.28, 0.02, 0.20, -0.26);
  rwEpShape.closePath();
  const rwEpGeo = trackGeo(
    new THREE.ExtrudeGeometry(rwEpShape, { depth: 0.022, bevelEnabled: true, bevelSize: 0.005, bevelThickness: 0.005, curveSegments: 14 })
  );
  rwEpGeo.translate(0, 0, -0.011);
  rwEpGeo.rotateY(-Math.PI / 2);

  for (const s of [-1, 1]) {
    const ep = new THREE.Mesh(rwEpGeo, glossBlueSolid);
    ep.position.set(s * 0.505, -0.01, 0.04);
    ep.castShadow = true;
    rearWingGroup.add(ep);
    const epStripe = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.028, 0.042, 0.36)), rbRedMat);
    epStripe.position.set(s * 0.505, 0.125, 0.04);
    rearWingGroup.add(epStripe);
  }

  // === 7. SCULPTED 18-INCH PIRELLI WHEELS, RIMS, ROTORS & AERO WISHBONES ===
  const wheelRadius = 0.365;
  const wheels: THREE.Object3D[] = [];
  const brakeDiscs: THREE.MeshStandardMaterial[] = [];
  const sidewallMats: THREE.MeshStandardMaterial[] = [];
  const treadMats: THREE.MeshStandardMaterial[] = [];

  const wheelDefs = [
    { x: -0.92, z: -1.62, width: 0.335, isFront: true },
    { x: 0.92, z: -1.62, width: 0.335, isFront: true },
    { x: -0.91, z: 1.72, width: 0.415, isFront: false },
    { x: 0.91, z: 1.72, width: 0.415, isFront: false },
  ];

  for (const wd of wheelDefs) {
    const side = Math.sign(wd.x);
    const wheelPivot = new THREE.Group();
    wheelPivot.position.set(wd.x, wheelRadius, wd.z);

    const treadMat = new THREE.MeshStandardMaterial({
      color: 0x07090d,
      roughness: 0.90,
      metalness: 0.0,
      envMapIntensity: 0.22,
    });
    const sideMat = new THREE.MeshStandardMaterial({
      map: sidewallTex.MEDIUM,
      roughness: 0.76,
      metalness: 0.04,
      envMapIntensity: 0.35,
    });
    treadMats.push(treadMat);
    sidewallMats.push(sideMat);
    materialsToDispose.push(treadMat, sideMat);

    const rimRadius = wheelRadius * 0.61;
    const tireTread = new THREE.Mesh(trackGeo(createRoundedTireTreadGeometry(wheelRadius, wd.width, rimRadius)), treadMat);
    tireTread.castShadow = true;
    tireTread.receiveShadow = true;
    wheelPivot.add(tireTread);

    // Sidewall discs with Pirelli P-Zero graphics (outer + inner)
    const swDiscGeo = trackGeo(new THREE.RingGeometry(rimRadius * 0.96, wheelRadius * 0.935, 36));
    const outerSw = new THREE.Mesh(swDiscGeo, sideMat);
    outerSw.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    outerSw.position.x = side * (wd.width * 0.5 + 0.002);
    wheelPivot.add(outerSw);

    const innerSw = new THREE.Mesh(swDiscGeo, sideMat);
    innerSw.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    innerSw.position.x = -side * (wd.width * 0.5 + 0.002);
    wheelPivot.add(innerSw);

    // Recessed metallic 10-spoke aero wheel rim & lip (visible inside sidewall aperture)
    const barrelGeo = trackGeo(new THREE.CylinderGeometry(rimRadius * 0.98, rimRadius * 0.98, wd.width * 0.80, 32));
    barrelGeo.rotateZ(Math.PI / 2);
    const barrel = new THREE.Mesh(barrelGeo, darkCavityMat);
    wheelPivot.add(barrel);

    const lipGeo = trackGeo(new THREE.TorusGeometry(rimRadius * 0.96, 0.017, 10, 32));
    lipGeo.rotateY(Math.PI / 2);
    const lip = new THREE.Mesh(lipGeo, rimMat);
    lip.position.x = side * (wd.width * 0.48);
    wheelPivot.add(lip);

    // 10 crisp metallic spokes sitting flush inside the outer dish
    for (let k = 0; k < 10; k++) {
      const ang = (k / 10) * Math.PI * 2;
      const spoke = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.020, rimRadius * 1.02, 0.026)), rimMat);
      spoke.position.set(
        side * (wd.width * 0.44),
        Math.cos(ang) * rimRadius * 0.47,
        Math.sin(ang) * rimRadius * 0.47
      );
      spoke.rotation.x = ang;
      wheelPivot.add(spoke);
    }

    // Center-lock anodized wheel nut
    const nutGeo = trackGeo(new THREE.CylinderGeometry(0.048, 0.056, 0.065, 16));
    nutGeo.rotateZ(Math.PI / 2);
    const nut = new THREE.Mesh(nutGeo, side < 0 ? rbRedMat : rbYellowMat);
    nut.position.x = side * (wd.width * 0.48);
    wheelPivot.add(nut);

    root.add(wheelPivot);
    wheels.push(wheelPivot);

    // Ventilated glowing carbon-ceramic brake rotor
    const brakeMat = new THREE.MeshStandardMaterial({
      map: brakeRotorTex,
      emissiveMap: brakeRotorTex,
      color: 0x3b3f48,
      emissive: 0xff4500,
      emissiveIntensity: 0.0,
      roughness: 0.34,
      metalness: 0.52,
    });
    brakeDiscs.push(brakeMat);
    materialsToDispose.push(brakeMat);

    const discGeo = trackGeo(new THREE.CylinderGeometry(0.195, 0.195, 0.042, 32));
    discGeo.rotateZ(Math.PI / 2);
    const discMesh = new THREE.Mesh(discGeo, brakeMat);
    discMesh.position.set(wd.x - side * (wd.width * 0.5 + 0.022), wheelRadius, wd.z);
    root.add(discMesh);

    // Brake caliper + carbon brake duct scoop
    const caliper = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.065, 0.14, 0.095)), caliperMat);
    caliper.position.set(wd.x - side * (wd.width * 0.5 + 0.024), wheelRadius + 0.06, wd.z + (wd.isFront ? 0.12 : -0.12));
    root.add(caliper);

    const duct = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.06, 0.22, 0.18)), carbonMat);
    duct.position.set(wd.x - side * (wd.width * 0.5 + 0.058), wheelRadius + 0.04, wd.z - 0.06);
    root.add(duct);

    // Flattened aerodynamic carbon double-wishbone arms + pushrod
    const addAeroArm = (a: THREE.Vector3, b: THREE.Vector3, thickness = 0.022) => {
      const dir = new THREE.Vector3().subVectors(b, a);
      const len = dir.length();
      const arm = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(thickness * 0.85, thickness, len, 10)), carbonMat);
      arm.scale.set(1.0, 1.0, 2.1); // flattened aero chord
      arm.position.copy(a).addScaledVector(dir, 0.5);
      arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      arm.castShadow = true;
      root.add(arm);
    };

    const inboardX = wd.isFront ? side * 0.22 : side * 0.18;
    const hubX = wd.x - side * (wd.width * 0.5 + 0.05);
    addAeroArm(new THREE.Vector3(inboardX, wheelRadius + 0.105, wd.z - 0.22), new THREE.Vector3(hubX, wheelRadius + 0.11, wd.z), 0.015);
    addAeroArm(new THREE.Vector3(inboardX, wheelRadius + 0.105, wd.z + 0.20), new THREE.Vector3(hubX, wheelRadius + 0.11, wd.z), 0.015);
    addAeroArm(new THREE.Vector3(inboardX, wheelRadius - 0.11, wd.z - 0.20), new THREE.Vector3(hubX, wheelRadius - 0.10, wd.z), 0.015);
    addAeroArm(new THREE.Vector3(inboardX, wheelRadius - 0.11, wd.z + 0.22), new THREE.Vector3(hubX, wheelRadius - 0.10, wd.z), 0.015);
    // Angled pullrod/pushrod
    addAeroArm(new THREE.Vector3(inboardX, wheelRadius + 0.17, wd.z + 0.02), new THREE.Vector3(hubX, wheelRadius - 0.07, wd.z - 0.02), 0.012);
  }

  let currentFrontAngle = 0.34;
  let currentRearAngle = 0.62;

  return {
    root,
    frontFlaps,
    rearFlap: rearFlapPivot,
    wheels,
    brakeDiscs,
    rainLight,
    tireMaterials: { sidewall: sidewallMats, tread: treadMats },
    bodyPaint,
    setActiveAero(mode: ActiveAeroMode, lerpAlpha = 0.12) {
      const targetFront = mode === "straight" ? 0.05 : 0.36;
      const targetRear = mode === "straight" ? 0.04 : 0.64;
      currentFrontAngle += (targetFront - currentFrontAngle) * lerpAlpha;
      currentRearAngle += (targetRear - currentRearAngle) * lerpAlpha;
      frontFlaps.forEach((p, idx) => {
        p.rotation.x = currentFrontAngle * (idx === 0 ? 0.8 : 1.15);
      });
      rearFlapPivot.rotation.x = currentRearAngle;
    },
    setCompound(compound: Compound) {
      const tex = sidewallTex[compound];
      for (const m of sidewallMats) {
        m.map = tex;
        m.needsUpdate = true;
      }
    },
    setTireWear(wear: number) {
      const w = Math.max(0, Math.min(1, wear));
      for (const m of treadMats) {
        m.roughness = 0.86 + w * 0.12;
        m.color.setRGB(0.028 + w * 0.025, 0.032 + w * 0.022, 0.042 + w * 0.018);
      }
    },
    setBrakeGlow(glow: number) {
      const g = Math.max(0, Math.min(1, glow));
      for (const m of brakeDiscs) {
        m.emissiveIntensity = g * 4.8;
        m.emissive.setHSL(0.035 + (1 - g) * 0.025, 1.0, 0.5);
      }
    },
    spinWheels(windSpeedKmh: number, dt: number) {
      const mps = windSpeedKmh / 3.6;
      const omega = mps / wheelRadius;
      for (const w of wheels) {
        w.rotation.x -= omega * dt;
      }
    },
    pulseRainLight(timeSec: number) {
      rainLight.emissiveIntensity = 1.5 + 2.0 * Math.pow(0.5 + 0.5 * Math.sin(timeSec * 8.5), 2);
    },
    dispose() {
      geometriesToDispose.forEach((g) => g.dispose());
      materialsToDispose.forEach((m) => m.dispose());
      texturesToDispose.forEach((t) => t.dispose());
    },
  };
}

/** Hot-swap helper: loads an external .glb car model, normalizes scale to 5.4m, and rests on y = 0. */
export async function loadCustomCarGLB(url: string): Promise<THREE.Group> {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(url);
  const group = new THREE.Group();
  const model = gltf.scene;

  const box = new THREE.Box3().setFromObject(model);
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.z, 0.001);
  const scale = 5.4 / maxDim;
  model.scale.setScalar(scale);

  if (size.x > size.z * 1.25) {
    model.rotation.y = Math.PI / 2;
  }

  model.updateMatrixWorld(true);
  const scaledBox = new THREE.Box3().setFromObject(model);
  const center = new THREE.Vector3();
  scaledBox.getCenter(center);
  model.position.set(-center.x, -scaledBox.min.y, -center.z);

  model.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
  });

  group.add(model);
  return group;
}
