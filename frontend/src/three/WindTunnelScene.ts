import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { buildRB22Car, loadCustomCarGLB, type RB22CarRig } from "./buildRB22Car";
import type { AeroState, WindCameraPreset } from "../types/f1";

const CAMERA_PRESETS: Record<WindCameraPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
  hero: { pos: [-4.9, 1.82, -4.65], target: [0.0, 0.42, 0.08] },
  frontWing: { pos: [-2.1, 0.72, -3.7], target: [0.0, 0.25, -2.1] },
  diffuser: { pos: [3.2, 1.32, 4.1], target: [0.0, 0.48, 1.7] },
  topDown: { pos: [0.01, 7.6, 0.1], target: [0.0, 0.25, 0.0] },
};

function createSoftboxGradientTexture(
  r: number,
  g: number,
  b: number,
  vertical = false
): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  const grad = vertical
    ? ctx.createLinearGradient(0, 0, 0, 256)
    : ctx.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0.0, `rgba(${r},${g},${b},0.0)`);
  grad.addColorStop(0.2, `rgba(${r},${g},${b},0.65)`);
  grad.addColorStop(0.5, `rgba(${r},${g},${b},1.0)`);
  grad.addColorStop(0.8, `rgba(${r},${g},${b},0.65)`);
  grad.addColorStop(1.0, `rgba(${r},${g},${b},0.0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Build an automotive photographic light-tent HDRI environment via PMREMGenerator. */
function buildStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x060b16);

  const whiteTex = createSoftboxGradientTexture(255, 255, 255, true);
  const blueTex = createSoftboxGradientTexture(95, 175, 255, false);
  const redTex = createSoftboxGradientTexture(255, 65, 55, false);

  // Curved automotive cyclorama ceiling light dome
  const domeMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.22, 0.30, 0.48),
    side: THREE.BackSide,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(18, 24, 16), domeMat);
  envScene.add(dome);

  // Broad overhead studio softbox diffuser (wide smooth reflections, no harsh zebra bars)
  const panelGeo = new THREE.PlaneGeometry(5.6, 22);
  const brightWhite = new THREE.MeshBasicMaterial({
    map: whiteTex,
    color: new THREE.Color(2.4, 2.55, 2.95),
    transparent: true,
    side: THREE.DoubleSide,
  });
  for (const x of [-4.8, 0, 4.8]) {
    const p = new THREE.Mesh(panelGeo, brightWhite);
    p.position.set(x, 6.4, 0);
    p.rotation.x = Math.PI / 2;
    envScene.add(p);
  }

  // Front fill softbox for crisp nose & front-wing sheen
  const frontFill = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 3.2),
    new THREE.MeshBasicMaterial({
      map: whiteTex,
      color: new THREE.Color(1.8, 2.0, 2.5),
      transparent: true,
      side: THREE.DoubleSide,
    })
  );
  frontFill.position.set(0, 3.2, -10.0);
  envScene.add(frontFill);

  // Cool Milton Keynes blue side strip
  const leftStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 2.2),
    new THREE.MeshBasicMaterial({
      map: blueTex,
      color: new THREE.Color(0.75, 1.55, 3.8),
      transparent: true,
      side: THREE.DoubleSide,
    })
  );
  leftStrip.position.set(-8.2, 2.5, 0);
  leftStrip.rotation.y = Math.PI / 2;
  envScene.add(leftStrip);

  // Subtle warm crimson right-rear kicker strip
  const rightStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(18, 1.6),
    new THREE.MeshBasicMaterial({
      map: redTex,
      color: new THREE.Color(2.9, 0.35, 0.28),
      transparent: true,
      side: THREE.DoubleSide,
    })
  );
  rightStrip.position.set(8.2, 2.1, 1.5);
  rightStrip.rotation.y = -Math.PI / 2;
  envScene.add(rightStrip);

  const rt = pmrem.fromScene(envScene, 0.03);
  whiteTex.dispose();
  blueTex.dispose();
  redTex.dispose();
  domeMat.dispose();
  panelGeo.dispose();
  brightWhite.dispose();
  (frontFill.material as THREE.Material).dispose();
  (leftStrip.material as THREE.Material).dispose();
  (rightStrip.material as THREE.Material).dispose();
  pmrem.dispose();
  return rt.texture;
}

/** Soft baked ambient-occlusion contact shadow decal under the RB22 chassis and 4 tires. */
function createContactShadowTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 1024;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);

  const drawOval = (cx: number, cy: number, rx: number, ry: number, alpha: number) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1.0);
    g.addColorStop(0.0, `rgba(0,0,0,${alpha})`);
    g.addColorStop(0.55, `rgba(0,0,0,${alpha * 0.55})`);
    g.addColorStop(1.0, "rgba(0,0,0,0.0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 1.0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  // Floor/chassis wide soft AO
  drawOval(w * 0.5, h * 0.52, w * 0.34, h * 0.41, 0.88);
  // Front wing shadow
  drawOval(w * 0.5, h * 0.14, w * 0.38, h * 0.08, 0.58);
  // Rear diffuser shadow
  drawOval(w * 0.5, h * 0.86, w * 0.28, h * 0.09, 0.62);
  // 4 dense tire contact patches (front z=-1.62, rear z=+1.72, x=+-0.92 mapped onto 3.2m x 6.6m plane)
  drawOval(w * (0.5 - 0.92 / 3.2), h * (0.5 - 1.62 / 6.6), 44, 62, 0.96);
  drawOval(w * (0.5 + 0.92 / 3.2), h * (0.5 - 1.62 / 6.6), 44, 62, 0.96);
  drawOval(w * (0.5 - 0.91 / 3.2), h * (0.5 + 1.72 / 6.6), 54, 68, 0.98);
  drawOval(w * (0.5 + 0.91 / 3.2), h * (0.5 + 1.72 / 6.6), 54, 68, 0.98);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

/** Distant wind-tunnel intake honeycomb + fan wall texture for architectural scale. */
function createHoneycombWallTexture(): THREE.CanvasTexture {
  const s = 512;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#080D18";
  ctx.fillRect(0, 0, s, s);

  // Subtle glowing circular intake shroud
  const rg = ctx.createRadialGradient(s / 2, s / 2, 40, s / 2, s / 2, s * 0.48);
  rg.addColorStop(0.0, "rgba(30,91,255,0.22)");
  rg.addColorStop(0.65, "rgba(18,48,125,0.12)");
  rg.addColorStop(1.0, "rgba(5,9,18,0.0)");
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, s, s);

  // Fine hexagonal/grid flow-straightener lattice
  ctx.strokeStyle = "rgba(110,165,255,0.14)";
  ctx.lineWidth = 1.5;
  const step = 20;
  for (let y = 0; y < s; y += step) {
    for (let x = 0; x < s; x += step) {
      const off = ((y / step) % 2) * (step * 0.5);
      ctx.beginPath();
      ctx.arc(x + off, y, step * 0.42, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Analytical 3D aerodynamic velocity & pressure field around the RB22.
 * Car nose faces -Z; freestream air travels +Z.
 */
function sampleAeroField(
  x: number,
  y: number,
  z: number,
  isStraight: boolean,
  timeSec: number,
  outVel: THREE.Vector3
): number {
  const downforceScale = isStraight ? 0.42 : 1.0;
  let vx = 0;
  let vy = 0;
  let vz = 1.0;
  let cp = 0.0; // -1 suction (cyan/blue), +1 stagnation (amber/red)

  // Nose & monocoque displacement
  const noseDist = Math.hypot(x * 1.45, (y - 0.35) * 1.6, (z + 2.35) * 1.2);
  if (noseDist < 1.35) {
    const k = Math.pow(1 - noseDist / 1.35, 2);
    const inv = 1 / Math.max(0.18, noseDist);
    vx += x * inv * k * 0.48;
    vy += (y - 0.25) * inv * k * 0.45;
    vz -= k * 0.32;
    cp += k * (z < -2.1 ? 0.95 : 0.35);
  }

  // Front wing upwash + low-pressure underneath
  if (z > -3.0 && z < -1.5 && Math.abs(x) < 1.25 && y < 0.72) {
    const zf = Math.exp(-Math.pow((z + 2.45) / 0.55, 2));
    const xf = Math.exp(-Math.pow(x / 1.05, 4));
    if (y > 0.14) {
      vy += 0.22 * downforceScale * zf * xf;
      vx += Math.sign(x) * 0.18 * zf * (Math.abs(x) / 1.0);
    } else {
      vz += 0.38 * downforceScale * zf * xf;
      cp -= 0.72 * downforceScale * zf * xf;
    }
  }

  // Sidepod & cockpit envelope deflection (outwash + downwash coanda ramp)
  if (z > -1.35 && z < 2.2) {
    const halfW = 0.92;
    const bodyH = 0.88 - Math.max(0, z - 0.3) * 0.22;
    const lat = Math.abs(x) / (halfW + 0.35);
    const vert = y / (bodyH + 0.42);
    const d = Math.hypot(lat, vert);
    if (d < 1.25 && y >= 0.05) {
      const k = Math.exp(-d * d * 2.2);
      vx += Math.sign(x || 0.01) * k * 0.28 * (z < 0.5 ? 1.0 : -0.45);
      vy += (z < 0.45 ? 0.34 : -0.32 * downforceScale) * k;
      vz += k * 0.22;
      cp += z < 0.0 ? 0.28 * k : -0.32 * k;
    }
  }

  // Ground-effect Venturi underfloor acceleration & diffuser suction
  if (z > -1.1 && z < 2.8 && Math.abs(x) < 1.02 && y < 0.36) {
    const zf = Math.exp(-Math.pow((z - 1.45) / 1.15, 2));
    const xf = Math.exp(-Math.pow(x / 0.88, 2));
    vz += 0.52 * downforceScale * zf * xf;
    if (z > 1.7) {
      vy += 0.26 * downforceScale * zf * xf; // Diffuser up-sweep
    }
    cp -= 0.92 * downforceScale * zf * xf;
  }

  // Rear wing stagnation & wake downwash
  if (z > 1.9 && z < 3.6 && Math.abs(x) < 0.72 && y > 0.55 && y < 1.38) {
    const rwF = Math.exp(-Math.pow((z - 2.52) / 0.58, 2));
    cp += 0.82 * downforceScale * rwF * (z < 2.55 ? 1.0 : -0.4);
    vy += 0.36 * downforceScale * rwF;
    vz -= 0.26 * downforceScale * rwF;
  }

  // Twin counter-rotating rear wingtip vortices (classic F1 wake visual!)
  if (z > 2.25) {
    const wakeAge = z - 2.25;
    const swirlStr = 0.58 * downforceScale * Math.exp(-wakeAge * 0.14);
    for (const s of [-1, 1]) {
      const cx = s * (0.52 + wakeAge * 0.032);
      const cy = 0.92 + wakeAge * 0.045;
      const dx = x - cx;
      const dy = y - cy;
      const r2 = dx * dx + dy * dy + 0.045;
      const core = Math.exp(-r2 * 4.2);
      // Tangential swirl vector
      vx += -s * dy / r2 * swirlStr * core * 0.26;
      vy += s * dx / r2 * swirlStr * core * 0.26;
      cp -= 0.45 * swirlStr * core;
    }
    // Subtle wake oscillation
    vy += Math.sin(timeSec * 6.0 - z * 2.8) * 0.035 * downforceScale * Math.exp(-Math.abs(x) * 0.8);
  }

  // Prevent dipping below rolling floor
  if (y < 0.06) {
    vy = Math.max(vy, (0.06 - y) * 2.5);
  }

  outVel.set(vx, vy, vz);
  return Math.max(-1, Math.min(1, cp));
}

function cpToColor(cp: number, target: THREE.Color) {
  // Low pressure suction (-1) = glowing cyan-blue; Neutral (0) = deep electric blue; High pressure (+1) = amber-red
  if (cp < 0) {
    const t = Math.min(1, -cp);
    target.setRGB(0.08 + t * 0.12, 0.42 + t * 0.56, 0.95 + t * 0.05);
  } else {
    const t = Math.min(1, cp);
    target.setRGB(0.18 + t * 0.82, 0.48 + t * (1 - t) * 0.42 - t * 0.25, 0.95 - t * 0.82);
  }
}

export class WindTunnelScene {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private composer: EffectComposer;
  private renderTarget: THREE.WebGLRenderTarget;
  private bloomPass: UnrealBloomPass;
  private envMap: THREE.Texture;
  private contactShadowTex: THREE.CanvasTexture;
  private honeycombTex: THREE.CanvasTexture;

  private carRig: RB22CarRig;
  private carContainer: THREE.Group;
  private customCarObj: THREE.Group | null = null;
  private activeGlbUrl: string | null = null;

  private roadTexture: THREE.CanvasTexture;
  private streamlinesGroup: THREE.Group;
  private streamlineLines: THREE.Line[] = [];
  private streamlineSeeds: { x: number; y: number; phase: number }[] = [];
  private pulseMeshes: THREE.Mesh[] = [];

  private particleSystem: THREE.Points;
  private particleCount = 4600;
  private particlePos: Float32Array;
  private particleColor: Float32Array;
  private particleLife: Float32Array;

  private sliceMesh: THREE.Mesh;
  private sliceMat: THREE.ShaderMaterial;

  private aeroState: AeroState;
  private targetCamPos = new THREE.Vector3(...CAMERA_PRESETS.hero.pos);
  private targetCamTarget = new THREE.Vector3(...CAMERA_PRESETS.hero.target);
  private camTransitioning = false;

  private rafId: number | null = null;
  private clock = new THREE.Clock();
  private disposed = false;
  private resizeObserver: ResizeObserver;
  private tmpVel = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  constructor(container: HTMLElement, initialAero: AeroState) {
    this.container = container;
    this.aeroState = { ...initialAero };

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060a14);
    this.scene.fog = new THREE.FogExp2(0x060a14, 0.036);

    this.envMap = buildStudioEnvironment(this.renderer);
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = 1.25;

    this.camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 100);
    this.camera.position.set(...CAMERA_PRESETS.hero.pos);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(...CAMERA_PRESETS.hero.target);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 2.0;
    this.controls.maxDistance = 14.0;
    this.controls.addEventListener("start", () => {
      this.camTransitioning = false;
    });

    // MSAA HalfFloat HDR EffectComposer + OutputPass (enables true ACES Filmic + sRGB!)
    this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    this.composer = new EffectComposer(this.renderer, this.renderTarget);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.20, 0.34, 1.08);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    // Studio Lighting Rig (tightly fitted key shadow + cool blue / crimson rims + floor bounce)
    const hemi = new THREE.HemisphereLight(0xb8d4ff, 0x0a101d, 0.55);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xf6f9ff, 2.35);
    keyLight.position.set(-4.2, 6.8, -3.4);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.left = -4.2;
    keyLight.shadow.camera.right = 4.2;
    keyLight.shadow.camera.top = 4.2;
    keyLight.shadow.camera.bottom = -4.2;
    keyLight.shadow.camera.near = 1.0;
    keyLight.shadow.camera.far = 16.0;
    keyLight.shadow.bias = -0.00035;
    keyLight.shadow.normalBias = 0.015;
    this.scene.add(keyLight);

    const rimBlue = new THREE.DirectionalLight(0x3b8cff, 1.95);
    rimBlue.position.set(5.6, 3.0, -4.8);
    this.scene.add(rimBlue);

    const rimRed = new THREE.DirectionalLight(0xe81c18, 1.35);
    rimRed.position.set(-4.8, 2.2, 5.2);
    this.scene.add(rimRed);

    // Soft underfloor cyan ambient bounce (kept subtle so glossy belt has no hotspot blob)
    const underBounce = new THREE.PointLight(0x22d3ee, 0.42, 4.5, 2.0);
    underBounce.position.set(0, 0.35, 0.2);
    this.scene.add(underBounce);

    // Rolling road floor (sleek low-contrast dark brushed belt blending cleanly into studio void)
    this.roadTexture = this.createRollingRoadTexture();
    const outerFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(36, 36),
      new THREE.MeshStandardMaterial({ color: 0x070a12, roughness: 0.88, metalness: 0.15 })
    );
    outerFloor.rotation.x = -Math.PI / 2;
    outerFloor.position.y = -0.004;
    outerFloor.receiveShadow = true;
    this.scene.add(outerFloor);

    const beltFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(4.4, 15.0),
      new THREE.MeshPhysicalMaterial({
        map: this.roadTexture,
        color: 0x111723,
        roughness: 0.42,
        metalness: 0.42,
        clearcoat: 0.32,
        clearcoatRoughness: 0.34,
        envMapIntensity: 0.72,
      })
    );
    beltFloor.rotation.x = -Math.PI / 2;
    beltFloor.receiveShadow = true;
    this.scene.add(beltFloor);

    // Subtle floor LED guide strips flanking the rolling belt
    const ledStripGeo = new THREE.BoxGeometry(0.036, 0.010, 13.5);
    const ledStripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.22, 0.92, 1.85) });
    for (const s of [-1, 1]) {
      const strip = new THREE.Mesh(ledStripGeo, ledStripMat);
      strip.position.set(s * 2.24, 0.007, 0);
      this.scene.add(strip);
    }

    // Baked Contact Ambient Occlusion shadow decal directly under chassis & 4 tires
    this.contactShadowTex = createContactShadowTexture();
    const contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 6.6),
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.94,
      })
    );
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.004;
    this.scene.add(contactShadow);

    // Overhead wind-tunnel light strips (clean ceiling bars, no boxy vertical planes)
    const barGeo = new THREE.BoxGeometry(0.16, 0.06, 12.5);
    const barMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.45, 1.65, 2.2) });
    for (const x of [-2.8, 0.0, 2.8]) {
      const bar = new THREE.Mesh(barGeo, barMat);
      bar.position.set(x, 4.4, 0.0);
      this.scene.add(bar);
    }

    // Tunnel frame ribs for architectural depth
    const archMat = new THREE.MeshStandardMaterial({ color: 0x101727, metalness: 0.72, roughness: 0.36 });
    for (const z of [-7.5, -3.5, 0.5, 4.5, 8.5]) {
      for (const s of [-1, 1]) {
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.22, 4.65, 0.24), archMat);
        pillar.position.set(s * 6.8, 2.32, z);
        this.scene.add(pillar);
      }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(13.85, 0.18, 0.24), archMat);
      beam.position.set(0, 4.58, z);
      this.scene.add(beam);
    }

    // Distant intake honeycomb flow-straightener wall
    this.honeycombTex = createHoneycombWallTexture();
    const intakeWall = new THREE.Mesh(
      new THREE.PlaneGeometry(13.6, 5.2),
      new THREE.MeshBasicMaterial({ map: this.honeycombTex, transparent: true, opacity: 0.85 })
    );
    intakeWall.position.set(0, 2.5, -11.5);
    this.scene.add(intakeWall);

    // Car container
    this.carContainer = new THREE.Group();
    this.scene.add(this.carContainer);
    this.carRig = buildRB22Car();
    this.carRig.setCompound(initialAero.compound);
    this.carRig.setTireWear(initialAero.tireWear);
    this.carRig.setBrakeGlow(initialAero.brakeGlow);
    this.carContainer.add(this.carRig.root);

    // Build 3D Streamlines (56 glowing aerodynamic lines)
    this.streamlinesGroup = new THREE.Group();
    this.scene.add(this.streamlinesGroup);
    this.initStreamlines();

    // Build 4,600 advected airflow particles
    this.particlePos = new Float32Array(this.particleCount * 3);
    this.particleColor = new Float32Array(this.particleCount * 3);
    this.particleLife = new Float32Array(this.particleCount);
    const pGeo = new THREE.BufferGeometry();
    for (let i = 0; i < this.particleCount; i++) {
      this.respawnParticle(i, true);
    }
    pGeo.setAttribute("position", new THREE.BufferAttribute(this.particlePos, 3));
    pGeo.setAttribute("color", new THREE.BufferAttribute(this.particleColor, 3));
    const spriteCanvas = document.createElement("canvas");
    spriteCanvas.width = 32;
    spriteCanvas.height = 32;
    const sCtx = spriteCanvas.getContext("2d")!;
    const sGrad = sCtx.createRadialGradient(16, 16, 0, 16, 16, 16);
    sGrad.addColorStop(0, "rgba(255,255,255,1.0)");
    sGrad.addColorStop(0.35, "rgba(255,255,255,0.65)");
    sGrad.addColorStop(1, "rgba(255,255,255,0.0)");
    sCtx.fillStyle = sGrad;
    sCtx.fillRect(0, 0, 32, 32);
    const spriteTex = new THREE.CanvasTexture(spriteCanvas);

    const pMat = new THREE.PointsMaterial({
      size: 0.085,
      map: spriteTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.particleSystem = new THREE.Points(pGeo, pMat);
    this.scene.add(this.particleSystem);

    // Vertical centerline pressure-differential slice plane
    this.sliceMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uSpeed: { value: initialAero.windSpeedKmh / 330 },
        uDownforce: { value: initialAero.activeAeroMode === "corner" ? 1.0 : 0.42 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uSpeed;
        uniform float uDownforce;
        varying vec2 vUv;

        void main() {
          // Map UV to (z in [-4.5, 4.5], y in [0, 2.2])
          float z = (vUv.x - 0.5) * 9.0;
          float y = vUv.y * 2.2;

          // Approximate RB22 centerline pressure zones
          float noseStag = exp(-pow((z + 2.45) / 0.55, 2.0) - pow((y - 0.25) / 0.35, 2.0));
          float venturi = exp(-pow((z - 0.7) / 1.45, 2.0) - pow((y - 0.14) / 0.22, 2.0));
          float rwStag = exp(-pow((z - 2.45) / 0.48, 2.0) - pow((y - 0.92) / 0.34, 2.0));
          float diffuser = exp(-pow((z - 2.45) / 0.75, 2.0) - pow((y - 0.26) / 0.30, 2.0));
          float wake = smoothstep(2.0, 2.8, z) * exp(-pow((y - 0.75) / 0.65, 2.0));

          float flowWave = 0.5 + 0.5 * sin(z * 6.5 - uTime * (4.0 + uSpeed * 12.0));
          float wakeTurb = sin(z * 11.0 - uTime * 14.0 + y * 9.0) * 0.5 + 0.5;

          vec3 colSuction = vec3(0.05, 0.78, 1.0);
          vec3 colHigh = vec3(1.0, 0.22, 0.10);
          vec3 colWake = vec3(0.38, 0.25, 0.95);

          float pHigh = clamp((noseStag * 0.95 + rwStag * 0.85 * uDownforce), 0.0, 1.0);
          float pLow = clamp((venturi * 1.15 + diffuser * 0.75) * uDownforce, 0.0, 1.0);
          vec3 col = colSuction * pLow + colHigh * pHigh + colWake * wake * (0.28 + 0.35 * wakeTurb) * uDownforce;

          // Subtle laser scanlines along Z
          float lines = smoothstep(0.95, 1.0, abs(sin(y * 28.0)));
          col += vec3(0.08, 0.45, 0.95) * lines * 0.14 * (0.5 + 0.5 * flowWave);

          float edgeFade = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x) * smoothstep(0.0, 0.12, vUv.y) * smoothstep(1.0, 0.78, vUv.y);
          float alpha = clamp((pHigh * 0.24 + pLow * 0.34 + wake * 0.18 * uDownforce + lines * 0.08) * edgeFade, 0.0, 0.42);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.sliceMesh = new THREE.Mesh(new THREE.PlaneGeometry(9.0, 2.2), this.sliceMat);
    this.sliceMesh.rotation.y = -Math.PI / 2;
    this.sliceMesh.position.set(0.0, 1.1, 0.0);
    this.scene.add(this.sliceMesh);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.animate();
  }

  private createRollingRoadTexture(): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#0F131C";
    ctx.fillRect(0, 0, 512, 512);

    // Subtle rolling belt grain
    ctx.fillStyle = "rgba(255,255,255,0.035)";
    for (let y = 0; y < 512; y += 16) {
      ctx.fillRect(0, y, 512, 2);
    }

    // Center & lane laser ticks
    ctx.strokeStyle = "rgba(30, 91, 255, 0.28)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(256, 0);
    ctx.lineTo(256, 512);
    ctx.stroke();

    ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
    ctx.lineWidth = 2;
    for (const x of [96, 416]) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 512);
      ctx.stroke();
    }

    // Cross measurement bars
    ctx.strokeStyle = "rgba(56, 189, 248, 0.15)";
    for (let y = 0; y < 512; y += 128) {
      ctx.beginPath();
      ctx.moveTo(64, y);
      ctx.lineTo(448, y);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3.2, 3.2);
    tex.anisotropy = 8;
    return tex;
  }

  private initStreamlines() {
    const segs = 74;
    const pulseGeo = new THREE.SphereGeometry(0.032, 6, 6);
    const xRows = [-1.05, -0.78, -0.52, -0.26, 0.0, 0.26, 0.52, 0.78, 1.05];
    const yRows = [0.16, 0.36, 0.62, 0.90, 1.18, 1.44];

    for (let yi = 0; yi < yRows.length; yi++) {
      for (let xi = 0; xi < xRows.length; xi++) {
        const x = xRows[xi];
        const y = yRows[yi];
        const positions = new Float32Array(segs * 3);
        const colors = new Float32Array(segs * 3);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        const mat = new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.46,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const line = new THREE.Line(geo, mat);
        this.streamlinesGroup.add(line);
        this.streamlineLines.push(line);
        this.streamlineSeeds.push({ x, y, phase: (xi * 0.21 + yi * 0.37) % 1 });

        // Bright traveling pulse dot along select lines
        if ((xi + yi) % 2 === 0) {
          const pm = new THREE.MeshBasicMaterial({
            color: 0x7dd3fc,
            transparent: true,
            opacity: 0.9,
            blending: THREE.AdditiveBlending,
          });
          const pulse = new THREE.Mesh(pulseGeo, pm);
          pulse.userData.lineIndex = this.streamlineLines.length - 1;
          this.streamlinesGroup.add(pulse);
          this.pulseMeshes.push(pulse);
        }
      }
    }
  }

  private respawnParticle(i: number, randomZ = false) {
    const i3 = i * 3;
    this.particlePos[i3] = (Math.random() - 0.5) * 3.1;
    this.particlePos[i3 + 1] = 0.08 + Math.random() * 1.55;
    this.particlePos[i3 + 2] = randomZ ? -4.8 + Math.random() * 10.6 : -4.8 - Math.random() * 1.2;
    this.particleLife[i] = 0.6 + Math.random() * 1.4;
    this.particleColor[i3] = 0.16;
    this.particleColor[i3 + 1] = 0.62;
    this.particleColor[i3 + 2] = 1.0;
  }

  public setAeroState(next: AeroState) {
    const prevGlb = this.aeroState.customGlbUrl;
    if (next.compound !== this.aeroState.compound) {
      this.carRig.setCompound(next.compound);
    }
    this.carRig.setTireWear(next.tireWear);
    this.carRig.setBrakeGlow(next.brakeGlow);
    this.streamlinesGroup.visible = next.showStreamlines;
    this.particleSystem.visible = next.showParticles;
    this.sliceMesh.visible = next.showLbmSlice;
    this.aeroState = { ...next };

    if (next.customGlbUrl !== prevGlb) {
      this.applyCustomGlb(next.customGlbUrl);
    }
  }

  private async applyCustomGlb(url: string | null) {
    if (this.customCarObj) {
      this.carContainer.remove(this.customCarObj);
      this.customCarObj = null;
    }
    this.activeGlbUrl = url;
    if (!url) {
      this.carRig.root.visible = true;
      return;
    }
    try {
      const loaded = await loadCustomCarGLB(url);
      if (this.disposed || this.activeGlbUrl !== url) return;
      this.customCarObj = loaded;
      this.carRig.root.visible = false;
      this.carContainer.add(loaded);
    } catch {
      this.carRig.root.visible = true;
    }
  }

  public setCameraPreset(preset: WindCameraPreset) {
    const cfg = CAMERA_PRESETS[preset];
    this.targetCamPos.set(...cfg.pos);
    this.targetCamTarget.set(...cfg.target);
    this.camTransitioning = true;
  }

  private updateStreamlines(timeSec: number) {
    const isStraight = this.aeroState.activeAeroMode === "straight";
    const showCp = this.aeroState.showPressureMap;
    const speedNorm = this.aeroState.windSpeedKmh / 290;

    for (let li = 0; li < this.streamlineLines.length; li++) {
      const line = this.streamlineLines[li];
      const seed = this.streamlineSeeds[li];
      const posAttr = line.geometry.getAttribute("position") as THREE.BufferAttribute;
      const colAttr = line.geometry.getAttribute("color") as THREE.BufferAttribute;
      const segs = posAttr.count;

      let px = seed.x;
      let py = seed.y;
      let pz = -4.6;
      const step = 0.135;

      for (let s = 0; s < segs; s++) {
        posAttr.setXYZ(s, px, py, pz);
        const cp = sampleAeroField(px, py, pz, isStraight, timeSec, this.tmpVel);
        if (showCp) {
          cpToColor(cp, this.tmpColor);
        } else {
          this.tmpColor.setRGB(0.18, 0.72, 1.0);
        }
        // Fade head and tail cleanly
        const fade = Math.min(1, s / 8) * Math.min(1, (segs - 1 - s) / 12);
        colAttr.setXYZ(s, this.tmpColor.r * fade, this.tmpColor.g * fade, this.tmpColor.b * fade);

        px += this.tmpVel.x * step;
        py += this.tmpVel.y * step;
        pz += Math.max(0.55, this.tmpVel.z) * step;
      }
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
    }

    // Move traveling bright pulses along streamlines
    for (const pulse of this.pulseMeshes) {
      const li = pulse.userData.lineIndex as number;
      const seed = this.streamlineSeeds[li];
      const line = this.streamlineLines[li];
      const posAttr = line.geometry.getAttribute("position") as THREE.BufferAttribute;
      const t = (seed.phase + timeSec * (0.35 + speedNorm * 0.55)) % 1;
      const idx = Math.min(posAttr.count - 1, Math.floor(t * posAttr.count));
      pulse.position.set(posAttr.getX(idx), posAttr.getY(idx), posAttr.getZ(idx));
    }
  }

  private updateParticles(dt: number, timeSec: number) {
    const isStraight = this.aeroState.activeAeroMode === "straight";
    const speedFactor = 2.6 + (this.aeroState.windSpeedKmh / 330) * 6.2;
    const posAttr = this.particleSystem.geometry.getAttribute("position") as THREE.BufferAttribute;
    const colAttr = this.particleSystem.geometry.getAttribute("color") as THREE.BufferAttribute;

    for (let i = 0; i < this.particleCount; i++) {
      const i3 = i * 3;
      let px = this.particlePos[i3];
      let py = this.particlePos[i3 + 1];
      let pz = this.particlePos[i3 + 2];

      const cp = sampleAeroField(px, py, pz, isStraight, timeSec, this.tmpVel);
      px += this.tmpVel.x * speedFactor * dt;
      py += this.tmpVel.y * speedFactor * dt;
      pz += Math.max(0.45, this.tmpVel.z) * speedFactor * dt;
      this.particleLife[i] -= dt * 0.55;

      if (pz > 5.8 || this.particleLife[i] <= 0 || Math.abs(px) > 3.6 || py > 3.2) {
        this.respawnParticle(i, false);
        continue;
      }

      this.particlePos[i3] = px;
      this.particlePos[i3 + 1] = py;
      this.particlePos[i3 + 2] = pz;
      if (this.aeroState.showPressureMap) {
        cpToColor(cp, this.tmpColor);
        this.particleColor[i3] = this.tmpColor.r;
        this.particleColor[i3 + 1] = this.tmpColor.g;
        this.particleColor[i3 + 2] = this.tmpColor.b;
      } else {
        this.particleColor[i3] = 0.25;
        this.particleColor[i3 + 1] = 0.78;
        this.particleColor[i3 + 2] = 1.0;
      }
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  private handleResize() {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(w, h);
  }

  private animate = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);
    const dt = Math.min(0.05, this.clock.getDelta());
    const t = this.clock.elapsedTime;

    // Smooth camera preset damping
    if (this.camTransitioning) {
      this.camera.position.lerp(this.targetCamPos, 0.08);
      this.controls.target.lerp(this.targetCamTarget, 0.08);
      if (
        this.camera.position.distanceTo(this.targetCamPos) < 0.02 &&
        this.controls.target.distanceTo(this.targetCamTarget) < 0.02
      ) {
        this.camTransitioning = false;
      }
    }
    this.controls.update();

    // Rolling road scroll synchronized with wind speed (airflow moves -Z -> +Z)
    this.roadTexture.offset.y -= (this.aeroState.windSpeedKmh / 330) * 1.9 * dt;

    // Animate RB22 active aero, wheel spin, rain light
    this.carRig.setActiveAero(this.aeroState.activeAeroMode, 0.14);
    this.carRig.spinWheels(this.aeroState.windSpeedKmh, dt);
    this.carRig.pulseRainLight(t);

    // Subtle ground-effect micro-vibration at high speed
    const vib = (this.aeroState.windSpeedKmh / 350) * 0.0025;
    this.carContainer.position.y = Math.sin(t * 28.0) * vib;

    // Update centerline shader slice
    this.sliceMat.uniforms.uTime.value = t;
    this.sliceMat.uniforms.uSpeed.value = this.aeroState.windSpeedKmh / 330;
    const targetDf = this.aeroState.activeAeroMode === "corner" ? 1.0 : 0.42;
    this.sliceMat.uniforms.uDownforce.value += (targetDf - this.sliceMat.uniforms.uDownforce.value) * 0.1;

    if (this.streamlinesGroup.visible) this.updateStreamlines(t);
    if (this.particleSystem.visible) this.updateParticles(dt, t);

    this.composer.render();
  };

  public dispose() {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.carRig.dispose();
    this.roadTexture.dispose();
    this.contactShadowTex.dispose();
    this.honeycombTex.dispose();
    this.envMap.dispose();
    this.sliceMat.dispose();
    this.renderTarget.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
