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

function createRB22LiveryTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 1024;
  const ctx = c.getContext("2d")!;

  // Base glossy midnight -> electric blue gradient (2026 RB22 return to gloss!)
  const grad = ctx.createLinearGradient(0, 0, 1024, 1024);
  grad.addColorStop(0, "#05102E");
  grad.addColorStop(0.45, "#0B246D");
  grad.addColorStop(0.75, "#10379B");
  grad.addColorStop(1, "#06153D");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 1024);

  // Subtle diagonal jacquard weave pattern inspired by 2026 RB22 livery
  ctx.save();
  ctx.strokeStyle = "rgba(70, 130, 255, 0.14)";
  ctx.lineWidth = 2;
  for (let i = -1024; i < 2048; i += 24) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 1024, 1024);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
  for (let i = -1024; i < 2048; i += 48) {
    ctx.beginPath();
    ctx.moveTo(i, 1024);
    ctx.lineTo(i + 1024, 0);
    ctx.stroke();
  }
  ctx.restore();

  // Heritage white framing accent bands (2026 RB22 signature contrast lines)
  ctx.fillStyle = "#F4F7FC";
  ctx.fillRect(0, 118, 1024, 18);
  ctx.fillRect(0, 888, 1024, 14);

  // Racing crimson & golden accent trim
  ctx.fillStyle = "#E10600";
  ctx.fillRect(0, 136, 1024, 10);
  ctx.fillStyle = "#FFD700";
  ctx.fillRect(0, 146, 1024, 4);

  // Golden sun disc & charging bull motif
  ctx.save();
  ctx.translate(512, 470);
  const sunGrad = ctx.createRadialGradient(0, 0, 20, 0, 0, 150);
  sunGrad.addColorStop(0, "#FFE45E");
  sunGrad.addColorStop(0.65, "#FFB800");
  sunGrad.addColorStop(1, "rgba(255, 184, 0, 0)");
  ctx.fillStyle = sunGrad;
  ctx.beginPath();
  ctx.arc(0, 0, 155, 0, Math.PI * 2);
  ctx.fill();

  // Stylized white outline bull silhouette
  ctx.fillStyle = "#E10600";
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-140, 28);
  ctx.quadraticCurveTo(-70, -45, 0, -24);
  ctx.quadraticCurveTo(60, -56, 135, -18);
  ctx.quadraticCurveTo(86, 20, 38, 16);
  ctx.quadraticCurveTo(-20, 46, -85, 52);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Bold #3 Max Verstappen 2026 numeral + Oracle / Ford graphics
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "900 130px 'Chakra Petch', sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("3", 230, 360);
  ctx.fillText("3", 794, 360);

  ctx.fillStyle = "#E10600";
  ctx.font = "800 58px 'Chakra Petch', sans-serif";
  ctx.fillText("ORACLE", 512, 742);
  ctx.fillStyle = "#F4F7FC";
  ctx.font = "600 32px 'Inter', sans-serif";
  ctx.fillText("RED BULL  •  FORD POWERTRAINS", 512, 792);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function createSideLogoTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 256;
  const ctx = c.getContext("2d")!;

  const g = ctx.createLinearGradient(0, 0, 1024, 0);
  g.addColorStop(0, "#081C54");
  g.addColorStop(0.55, "#11399E");
  g.addColorStop(1, "#061233");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 1024, 256);

  // Subtle heritage white frame stripe
  ctx.fillStyle = "#F4F7FC";
  ctx.fillRect(0, 206, 1024, 14);
  ctx.fillStyle = "#E10600";
  ctx.fillRect(0, 220, 1024, 10);

  ctx.fillStyle = "#FFD700";
  ctx.beginPath();
  ctx.arc(210, 120, 56, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#E10600";
  ctx.font = "900 92px 'Chakra Petch', sans-serif";
  ctx.fillText("Red Bull", 295, 134);

  ctx.fillStyle = "#F4F7FC";
  ctx.font = "700 44px 'Chakra Petch', sans-serif";
  ctx.fillText("ORACLE", 710, 120);
  ctx.fillStyle = "#60A5FA";
  ctx.font = "700 32px 'Inter', sans-serif";
  ctx.fillText("Ford  #3", 710, 166);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createCarbonTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#10131A";
  ctx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y += 8) {
    for (let x = 0; x < 256; x += 8) {
      const diag = ((x + y) / 8) % 2 === 0;
      ctx.fillStyle = diag ? "#1C212E" : "#0B0E14";
      ctx.fillRect(x, y, 7, 7);
      if (diag) {
        ctx.fillStyle = "rgba(255,255,255,0.06)";
        ctx.fillRect(x, y, 3, 2);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  return tex;
}

function createTireSidewallTexture(compound: Compound): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  const cx = 256;
  const cy = 256;

  ctx.fillStyle = "#111317";
  ctx.fillRect(0, 0, 512, 512);

  // Subtle radial sidewall rings
  ctx.strokeStyle = "rgba(255,255,255,0.05)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 224, 0, Math.PI * 2);
  ctx.stroke();

  // Iconic Pirelli P-Zero colored sidewall arcs
  const color = COMPOUND_COLOR[compound];
  ctx.strokeStyle = color;
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.arc(cx, cy, 186, 0.25, Math.PI - 0.25);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 186, Math.PI + 0.25, Math.PI * 2 - 0.25);
  ctx.stroke();

  // Thin crisp inner ring
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.beginPath();
  ctx.arc(cx, cy, 146, 0, Math.PI * 2);
  ctx.stroke();

  // Top/bottom lettering
  ctx.fillStyle = color;
  ctx.font = "700 28px 'Chakra Petch', sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("P ZERO", cx, 62);
  ctx.fillText(compound, cx, 468);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createWingFlapGeometry(span: number, chord: number, thickness: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-chord * 0.5, 0);
  shape.quadraticCurveTo(0, thickness * 1.45, chord * 0.5, thickness * 0.1);
  shape.quadraticCurveTo(0, -thickness * 0.35, -chord * 0.5, 0);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: span,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.005,
    bevelSegments: 2,
    curveSegments: 14,
  });
  geo.translate(0, 0, -span * 0.5);
  // Orient span along X axis, chord along Z axis
  geo.rotateY(Math.PI / 2);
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

  const liveryTex = createRB22LiveryTexture();
  const sideLogoTex = createSideLogoTexture();
  const carbonTex = createCarbonTexture();
  const sidewallTex: Record<Compound, THREE.CanvasTexture> = {
    SOFT: createTireSidewallTexture("SOFT"),
    MEDIUM: createTireSidewallTexture("MEDIUM"),
    HARD: createTireSidewallTexture("HARD"),
  };
  texturesToDispose.push(liveryTex, sideLogoTex, carbonTex, sidewallTex.SOFT, sidewallTex.MEDIUM, sidewallTex.HARD);

  // Materials
  const bodyPaint = new THREE.MeshPhysicalMaterial({
    map: liveryTex,
    color: 0xffffff,
    metalness: 0.42,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    reflectivity: 1.0,
    envMapIntensity: 1.45,
  });

  const sidepodPaint = new THREE.MeshPhysicalMaterial({
    map: sideLogoTex,
    metalness: 0.38,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.4,
  });

  const glossBlueSolid = new THREE.MeshPhysicalMaterial({
    color: 0x0b256e,
    metalness: 0.48,
    roughness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.5,
  });

  const heritageWhiteMat = new THREE.MeshPhysicalMaterial({
    color: 0xf4f7fc,
    metalness: 0.15,
    roughness: 0.18,
    clearcoat: 0.9,
    clearcoatRoughness: 0.08,
  });

  const rbRedMat = new THREE.MeshPhysicalMaterial({
    color: 0xe10600,
    metalness: 0.25,
    roughness: 0.18,
    clearcoat: 0.95,
    clearcoatRoughness: 0.07,
  });

  const rbYellowMat = new THREE.MeshPhysicalMaterial({
    color: 0xffd000,
    metalness: 0.35,
    roughness: 0.22,
    clearcoat: 0.9,
  });

  const carbonMat = new THREE.MeshStandardMaterial({
    map: carbonTex,
    color: 0x202530,
    metalness: 0.35,
    roughness: 0.48,
    envMapIntensity: 0.95,
  });

  const titaniumMat = new THREE.MeshStandardMaterial({
    color: 0x9aa6b8,
    metalness: 0.88,
    roughness: 0.25,
  });

  const rainLight = new THREE.MeshStandardMaterial({
    color: 0xff1111,
    emissive: 0xff0000,
    emissiveIntensity: 2.0,
    roughness: 0.2,
  });

  materialsToDispose.push(bodyPaint, sidepodPaint, glossBlueSolid, heritageWhiteMat, rbRedMat, rbYellowMat, carbonMat, titaniumMat, rainLight);

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometriesToDispose.push(g);
    return g;
  };

  // === 1. VENTURI GROUND-EFFECT FLOOR & DIFFUSER ===
  const floorShape = new THREE.Shape();
  floorShape.moveTo(-0.46, -1.32);
  floorShape.lineTo(0.46, -1.32);
  floorShape.lineTo(0.92, -0.82);
  floorShape.lineTo(0.92, 1.38);
  floorShape.lineTo(0.56, 2.08);
  floorShape.lineTo(-0.56, 2.08);
  floorShape.lineTo(-0.92, 1.38);
  floorShape.lineTo(-0.92, -0.82);
  floorShape.closePath();

  const floorGeo = trackGeo(
    new THREE.ExtrudeGeometry(floorShape, { depth: 0.045, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.012 })
  );
  floorGeo.rotateX(Math.PI / 2);
  const floorMesh = new THREE.Mesh(floorGeo, carbonMat);
  floorMesh.position.y = 0.09;
  floorMesh.castShadow = true;
  floorMesh.receiveShadow = true;
  root.add(floorMesh);

  // Floor edge vortex blades (left & right)
  for (const s of [-1, 1]) {
    const edgeBlade = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.03, 0.055, 2.15)), carbonMat);
    edgeBlade.position.set(s * 0.92, 0.105, 0.28);
    edgeBlade.castShadow = true;
    root.add(edgeBlade);

    // Heritage white floor-edge highlight strip
    const stripe = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.016, 0.014, 1.85)), heritageWhiteMat);
    stripe.position.set(s * 0.935, 0.125, 0.22);
    root.add(stripe);
  }

  // Rear diffuser ramp + vertical strakes
  const diffuserMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.98, 0.04, 0.72)), carbonMat);
  diffuserMesh.position.set(0, 0.20, 2.26);
  diffuserMesh.rotation.x = -0.26;
  diffuserMesh.castShadow = true;
  root.add(diffuserMesh);

  for (let i = -3; i <= 3; i++) {
    const strake = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.018, 0.17, 0.56)), carbonMat);
    strake.position.set(i * 0.135, 0.155, 2.26);
    root.add(strake);
  }

  // Central pulsing rear rain light
  const rainBox = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.075, 0.11, 0.08)), rainLight);
  rainBox.position.set(0, 0.29, 2.66);
  root.add(rainBox);

  // === 2. SCULPTED MONOCOQUE & NOSECONE ===
  const spineShape = new THREE.Shape();
  // Side profile in (z -> x, y -> y)
  spineShape.moveTo(-2.55, 0.16);   // Nose tip
  spineShape.quadraticCurveTo(-2.05, 0.34, -1.25, 0.46); // Upper nosecone
  spineShape.lineTo(-0.55, 0.56);   // Front bulkhead / cockpit lip
  spineShape.lineTo(-0.32, 0.56);
  spineShape.lineTo(-0.20, 0.48);   // Cockpit cutout dip
  spineShape.lineTo(0.28, 0.52);    // Headrest
  spineShape.lineTo(0.42, 0.88);    // Airbox roll-hoop peak
  spineShape.quadraticCurveTo(1.25, 0.82, 2.25, 0.38); // Sloping engine cover
  spineShape.lineTo(2.42, 0.24);
  spineShape.lineTo(2.42, 0.12);
  spineShape.lineTo(-2.45, 0.12);
  spineShape.closePath();

  const spineGeo = trackGeo(
    new THREE.ExtrudeGeometry(spineShape, { depth: 0.44, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.055, bevelSegments: 4 })
  );
  spineGeo.translate(0, 0, -0.22);
  spineGeo.rotateY(-Math.PI / 2);
  spineGeo.computeVertexNormals();
  const monocoque = new THREE.Mesh(spineGeo, bodyPaint);
  monocoque.castShadow = true;
  monocoque.receiveShadow = true;
  root.add(monocoque);

  // Sleek tapered nosecone fairing + RB22 yellow tip accent
  const noseGeo = trackGeo(new THREE.CylinderGeometry(0.11, 0.25, 1.48, 18));
  noseGeo.rotateX(Math.PI / 2);
  noseGeo.scale(1.08, 0.58, 1.0);
  const noseMesh = new THREE.Mesh(noseGeo, glossBlueSolid);
  noseMesh.position.set(0, 0.32, -1.78);
  noseMesh.rotation.x = 0.13;
  noseMesh.castShadow = true;
  root.add(noseMesh);

  const noseTip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.19, 0.045, 0.36)), rbYellowMat);
  noseTip.position.set(0, 0.195, -2.52);
  root.add(noseTip);

  // White heritage accent ridge along nose
  const noseStripe = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.055, 0.015, 1.75)), heritageWhiteMat);
  noseStripe.position.set(0, 0.465, -1.45);
  noseStripe.rotation.x = 0.16;
  root.add(noseStripe);

  // === 3. SHARK FIN & AIRBOX INTAKE ===
  const finShape = new THREE.Shape();
  finShape.moveTo(0.45, 0.86);
  finShape.quadraticCurveTo(1.25, 0.85, 2.18, 0.62);
  finShape.lineTo(2.18, 0.36);
  finShape.lineTo(0.45, 0.62);
  finShape.closePath();
  const finGeo = trackGeo(new THREE.ExtrudeGeometry(finShape, { depth: 0.032, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.006 }));
  finGeo.translate(0, 0, -0.016);
  finGeo.rotateY(-Math.PI / 2);
  const sharkFin = new THREE.Mesh(finGeo, rbRedMat);
  sharkFin.castShadow = true;
  root.add(sharkFin);

  // Airbox camera T-cam on top
  const tCamStem = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.04, 0.14, 0.12)), carbonMat);
  tCamStem.position.set(0, 0.99, 0.40);
  root.add(tCamStem);
  const tCamPod = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.42, 0.035, 0.09)), rbYellowMat); // #3 T-Cam accent
  tCamPod.position.set(0, 1.07, 0.40);
  root.add(tCamPod);

  // Airbox inlet dark cavity
  const airInlet = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.11, 0.11, 0.08, 16)), carbonMat);
  airInlet.rotation.x = Math.PI / 2;
  airInlet.scale.set(1.15, 1.0, 0.85);
  airInlet.position.set(0, 0.82, 0.25);
  root.add(airInlet);

  // === 4. UNDERCUT SIDEPODS (DOWNWASH COANDA RAMP) ===
  for (const s of [-1, 1]) {
    const podGeo = trackGeo(new THREE.BoxGeometry(0.48, 0.34, 2.05));
    const pod = new THREE.Mesh(podGeo, sidepodPaint);
    pod.position.set(s * 0.52, 0.36, 0.45);
    pod.rotation.y = s * -0.06;
    pod.rotation.x = 0.08;
    pod.castShadow = true;
    pod.receiveShadow = true;
    root.add(pod);

    // Sculpted sidepod rounded outer shoulder
    const shoulderGeo = trackGeo(new THREE.CylinderGeometry(0.16, 0.21, 1.98, 18));
    shoulderGeo.rotateX(Math.PI / 2);
    shoulderGeo.scale(1.1, 0.82, 1.0);
    const shoulder = new THREE.Mesh(shoulderGeo, glossBlueSolid);
    shoulder.position.set(s * 0.61, 0.37, 0.46);
    shoulder.rotation.y = s * -0.08;
    shoulder.rotation.x = 0.09;
    shoulder.castShadow = true;
    root.add(shoulder);

    // Sidepod dark cooling inlet mouth
    const inlet = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.38, 0.17, 0.12)), carbonMat);
    inlet.position.set(s * 0.52, 0.44, -0.58);
    root.add(inlet);

    // Sidepod wing mirror on aero stalk
    const stalk = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.28, 0.02, 0.06)), carbonMat);
    stalk.position.set(s * 0.49, 0.58, -0.50);
    root.add(stalk);
    const mirror = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.14, 0.065, 0.09)), heritageWhiteMat);
    mirror.position.set(s * 0.62, 0.61, -0.50);
    root.add(mirror);
  }

  // === 5. HALO + MAX VERSTAPPEN #3 HELMET ===
  const haloCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.30, 0.57, 0.26),
    new THREE.Vector3(-0.27, 0.72, -0.18),
    new THREE.Vector3(0.0, 0.74, -0.45),
    new THREE.Vector3(0.27, 0.72, -0.18),
    new THREE.Vector3(0.30, 0.57, 0.26),
  ]);
  const haloHoop = new THREE.Mesh(trackGeo(new THREE.TubeGeometry(haloCurve, 32, 0.036, 12, false)), carbonMat);
  haloHoop.castShadow = true;
  root.add(haloHoop);
  const haloPillar = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.032, 0.042, 0.24, 12)), carbonMat);
  haloPillar.position.set(0, 0.63, -0.49);
  haloPillar.rotation.x = 0.48;
  root.add(haloPillar);

  // Max Verstappen helmet (white base + gold/red-orange accents + dark visor)
  const helmet = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.135, 22, 18)), heritageWhiteMat);
  helmet.scale.set(0.95, 1.0, 1.12);
  helmet.position.set(0, 0.64, -0.02);
  helmet.castShadow = true;
  root.add(helmet);
  const visor = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.21, 0.075, 0.14)),
    new THREE.MeshPhysicalMaterial({ color: 0x050814, metalness: 0.9, roughness: 0.08, clearcoat: 1.0 })
  );
  materialsToDispose.push(visor.material as THREE.Material);
  visor.position.set(0, 0.65, -0.105);
  root.add(visor);
  const helmetStripe = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.055, 0.06, 0.25)), rbRedMat);
  helmetStripe.position.set(0, 0.76, -0.01);
  root.add(helmetStripe);

  // === 6. 2026 ACTIVE AERODYNAMICS: FRONT WING (MULTI-ELEMENT) ===
  const frontWingGroup = new THREE.Group();
  frontWingGroup.position.set(0, 0.12, -2.50);
  root.add(frontWingGroup);

  const fwMain = new THREE.Mesh(trackGeo(createWingFlapGeometry(1.90, 0.26, 0.028)), carbonMat);
  fwMain.position.set(0, 0.01, 0.0);
  fwMain.rotation.x = 0.14;
  fwMain.castShadow = true;
  frontWingGroup.add(fwMain);

  const frontFlaps: THREE.Object3D[] = [];
  for (let i = 0; i < 2; i++) {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.065 + i * 0.062, 0.15 + i * 0.12);
    const flapMesh = new THREE.Mesh(
      trackGeo(createWingFlapGeometry(1.86 - i * 0.06, 0.16, 0.022)),
      i === 0 ? glossBlueSolid : heritageWhiteMat
    );
    flapMesh.castShadow = true;
    pivot.add(flapMesh);
    frontWingGroup.add(pivot);
    frontFlaps.push(pivot);
  }

  // Sculpted Front Wing Endplates
  for (const s of [-1, 1]) {
    const ep = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.028, 0.28, 0.56)), glossBlueSolid);
    ep.position.set(s * 0.96, 0.13, 0.13);
    ep.castShadow = true;
    frontWingGroup.add(ep);

    const epAccent = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.032, 0.045, 0.52)), rbRedMat);
    epAccent.position.set(s * 0.96, 0.23, 0.13);
    frontWingGroup.add(epAccent);
  }

  // === 7. 2026 ACTIVE AERODYNAMICS: REAR WING (DUAL-ELEMENT + BEAM WING) ===
  const rearWingGroup = new THREE.Group();
  rearWingGroup.position.set(0, 0.86, 2.48);
  root.add(rearWingGroup);

  // Swan-neck twin pylons
  for (const s of [-1, 1]) {
    const pylon = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.026, 0.58, 0.24)), carbonMat);
    pylon.position.set(s * 0.16, -0.28, -0.05);
    pylon.castShadow = true;
    rearWingGroup.add(pylon);
  }

  // Beam wing
  const beamWing = new THREE.Mesh(trackGeo(createWingFlapGeometry(0.92, 0.18, 0.022)), carbonMat);
  beamWing.position.set(0, -0.44, 0.06);
  beamWing.rotation.x = 0.26;
  rearWingGroup.add(beamWing);

  // Rear wing mainplane
  const rwMain = new THREE.Mesh(trackGeo(createWingFlapGeometry(0.98, 0.24, 0.026)), glossBlueSolid);
  rwMain.position.set(0, -0.04, -0.03);
  rwMain.rotation.x = 0.24;
  rwMain.castShadow = true;
  rearWingGroup.add(rwMain);

  // Animated 2026 Active Aero upper rear flap
  const rearFlapPivot = new THREE.Group();
  rearFlapPivot.position.set(0, 0.10, 0.08);
  const rwFlap = new THREE.Mesh(trackGeo(createWingFlapGeometry(0.98, 0.22, 0.024)), heritageWhiteMat);
  rwFlap.castShadow = true;
  rearFlapPivot.add(rwFlap);
  const rwFlapRed = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.94, 0.016, 0.04)), rbRedMat);
  rwFlapRed.position.set(0, 0.014, 0.09);
  rearFlapPivot.add(rwFlapRed);
  rearWingGroup.add(rearFlapPivot);

  // Rear wing endplates
  for (const s of [-1, 1]) {
    const rEp = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.028, 0.44, 0.48)), glossBlueSolid);
    rEp.position.set(s * 0.50, -0.04, 0.04);
    rEp.castShadow = true;
    rearWingGroup.add(rEp);

    const rStripe = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.034, 0.055, 0.44)), rbRedMat);
    rStripe.position.set(s * 0.50, 0.11, 0.04);
    rearWingGroup.add(rStripe);
  }

  // === 8. WHEELS, SUSPENSION WISHBONES & GLOWING CARBON BRAKE DISCS ===
  const wheelRadius = 0.36;
  const wheels: THREE.Object3D[] = [];
  const brakeDiscs: THREE.MeshStandardMaterial[] = [];
  const sidewallMats: THREE.MeshStandardMaterial[] = [];
  const treadMats: THREE.MeshStandardMaterial[] = [];

  const wheelDefs = [
    { x: -0.91, z: -1.62, width: 0.33 },
    { x: 0.91, z: -1.62, width: 0.33 },
    { x: -0.90, z: 1.72, width: 0.41 },
    { x: 0.90, z: 1.72, width: 0.41 },
  ];

  for (const wd of wheelDefs) {
    const wheelPivot = new THREE.Group();
    wheelPivot.position.set(wd.x, wheelRadius, wd.z);

    const treadMat = new THREE.MeshStandardMaterial({
      color: 0x15171c,
      roughness: 0.62,
      metalness: 0.06,
    });
    const sideMat = new THREE.MeshStandardMaterial({
      map: sidewallTex.MEDIUM,
      roughness: 0.52,
      metalness: 0.1,
    });
    treadMats.push(treadMat);
    sidewallMats.push(sideMat);
    materialsToDispose.push(treadMat, sideMat);

    const tireGeo = trackGeo(new THREE.CylinderGeometry(wheelRadius, wheelRadius, wd.width, 32));
    tireGeo.rotateZ(Math.PI / 2);
    const tireMesh = new THREE.Mesh(tireGeo, [treadMat, sideMat, sideMat]);
    tireMesh.castShadow = true;
    tireMesh.receiveShadow = true;
    wheelPivot.add(tireMesh);

    // 18-inch aero wheel rim cover
    const rimGeo = trackGeo(new THREE.CylinderGeometry(wheelRadius * 0.64, wheelRadius * 0.64, wd.width + 0.012, 20));
    rimGeo.rotateZ(Math.PI / 2);
    const rimMesh = new THREE.Mesh(rimGeo, carbonMat);
    wheelPivot.add(rimMesh);

    // Wheel nut accent
    const nutGeo = trackGeo(new THREE.CylinderGeometry(0.055, 0.055, wd.width + 0.03, 12));
    nutGeo.rotateZ(Math.PI / 2);
    const nutMesh = new THREE.Mesh(nutGeo, wd.x < 0 ? rbRedMat : rbYellowMat);
    wheelPivot.add(nutMesh);

    root.add(wheelPivot);
    wheels.push(wheelPivot);

    // Glowing carbon-ceramic brake disc (visible inside brake duct / inboard)
    const brakeMat = new THREE.MeshStandardMaterial({
      color: 0x333333,
      emissive: 0xff4500,
      emissiveIntensity: 0.0,
      roughness: 0.35,
      metalness: 0.5,
    });
    brakeDiscs.push(brakeMat);
    materialsToDispose.push(brakeMat);

    const discGeo = trackGeo(new THREE.CylinderGeometry(0.19, 0.19, 0.045, 24));
    discGeo.rotateZ(Math.PI / 2);
    const discMesh = new THREE.Mesh(discGeo, brakeMat);
    discMesh.position.set(wd.x + (wd.x > 0 ? -wd.width * 0.5 - 0.015 : wd.width * 0.5 + 0.015), wheelRadius, wd.z);
    root.add(discMesh);

    // Double wishbone suspension links
    const side = Math.sign(wd.x);
    for (const yOff of [-0.075, 0.075]) {
      for (const zOff of [-0.14, 0.14]) {
        const start = new THREE.Vector3(side * 0.24, wheelRadius + yOff * 0.7, wd.z + zOff * 1.45);
        const end = new THREE.Vector3(wd.x - side * (wd.width * 0.48), wheelRadius + yOff, wd.z);
        const dir = new THREE.Vector3().subVectors(end, start);
        const len = dir.length();
        const link = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.014, 0.018, len, 8)), titaniumMat);
        link.position.copy(start).addScaledVector(dir, 0.5);
        link.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
        root.add(link);
      }
    }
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
      // Corner (Z-mode): steep high-downforce flaps; Straight (X-mode): low-drag flattened flaps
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
        m.roughness = 0.52 + w * 0.42;
        m.color.setRGB(0.08 + w * 0.06, 0.09 + w * 0.05, 0.11 + w * 0.03);
      }
    },
    setBrakeGlow(glow: number) {
      const g = Math.max(0, Math.min(1, glow));
      for (const m of brakeDiscs) {
        m.emissiveIntensity = g * 4.5;
        m.emissive.setHSL(0.04 + (1 - g) * 0.02, 1.0, 0.48);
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
      rainLight.emissiveIntensity = 1.4 + 1.8 * Math.pow(0.5 + 0.5 * Math.sin(timeSec * 8.5), 2);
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

  // If wider along X than Z, rotate to align with airflow along Z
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
