import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { PitLanePoint, SessionPayload, TrackCameraPreset, TrackPoint } from "../types/f1";

export interface TrackReplayState {
  isPlaying: boolean;
  lapProgress: number; // 0..1
  playbackSpeed: number;
  gapSeconds: number; // positive = VER leads LEC
  ghostDeltaSeconds: number; // MC simulated delta relative to LEC
  baseLapTimeS: number;
  verPitted?: boolean;
  lecPitted?: boolean;
}

const ELEV_SCALE = 1.45;
const UP_VEC = new THREE.Vector3(0, 1, 0);

/** Build a soft twilight HDRI environment for crisp metallic track/car/hotel reflections. */
function buildCircuitEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x091124);

  const skyBand = new THREE.Mesh(
    new THREE.PlaneGeometry(40, 12),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 1.4, 2.6), side: THREE.DoubleSide })
  );
  skyBand.position.set(0, 10, -14);
  envScene.add(skyBand);

  const duskBand = new THREE.Mesh(
    new THREE.PlaneGeometry(40, 8),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 0.75, 1.15), side: THREE.DoubleSide })
  );
  duskBand.position.set(0, 5, 14);
  envScene.add(duskBand);

  const cyanStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(36, 3),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 1.9, 2.8), side: THREE.DoubleSide })
  );
  cyanStrip.position.set(-14, 7, 0);
  cyanStrip.rotation.y = Math.PI / 2;
  envScene.add(cyanStrip);

  const rt = pmrem.fromScene(envScene, 0.04);
  skyBand.geometry.dispose();
  (skyBand.material as THREE.Material).dispose();
  duskBand.geometry.dispose();
  (duskBand.material as THREE.Material).dispose();
  cyanStrip.geometry.dispose();
  (cyanStrip.material as THREE.Material).dispose();
  pmrem.dispose();
  return rt.texture;
}

/** Flat-top architectural asphalt ribbon with structural side skirts using world-up right vectors. */
function buildTrackRibbonGeometry(
  curve: THREE.CatmullRomCurve3,
  segments: number,
  width: number,
  thickness: number,
  closed: boolean
): THREE.BufferGeometry {
  const hw = width * 0.5;
  const count = closed ? segments + 1 : segments + 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // 4 vertices per ring: top-left(0), top-right(1), bot-right(2), bot-left(3)
  const right = new THREE.Vector3();
  const pt = new THREE.Vector3();
  const tan = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    const u = closed ? (i % segments) / segments : i / segments;
    curve.getPointAt(u, pt);
    curve.getTangentAt(u, tan).normalize();
    right.crossVectors(tan, UP_VEC);
    if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
    right.normalize();

    const vCoord = (i / segments) * 18;
    // Top-left
    positions.push(pt.x - right.x * hw, pt.y, pt.z - right.z * hw);
    uvs.push(0, vCoord);
    // Top-right
    positions.push(pt.x + right.x * hw, pt.y, pt.z + right.z * hw);
    uvs.push(1, vCoord);
    // Bottom-right
    positions.push(pt.x + right.x * hw, pt.y - thickness, pt.z + right.z * hw);
    uvs.push(1, vCoord);
    // Bottom-left
    positions.push(pt.x - right.x * hw, pt.y - thickness, pt.z - right.z * hw);
    uvs.push(0, vCoord);
  }

  for (let i = 0; i < segments; i++) {
    const a = i * 4;
    const b = (i + 1) * 4;
    // Top deck (normal +Y)
    indices.push(a + 0, a + 1, b + 1, a + 0, b + 1, b + 0);
    // Right skirt
    indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
    // Left skirt
    indices.push(a + 3, a + 0, b + 0, a + 3, b + 0, b + 3);
    // Underside
    indices.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Curb/edge accent ribbon resting slightly proud along either left (-1) or right (+1) edge. */
function buildEdgeStripGeometry(
  curve: THREE.CatmullRomCurve3,
  segments: number,
  offsetFromCenter: number,
  stripWidth: number,
  yOffset: number,
  closed: boolean
): THREE.BufferGeometry {
  const hw = stripWidth * 0.5;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const right = new THREE.Vector3();
  const pt = new THREE.Vector3();
  const tan = new THREE.Vector3();

  for (let i = 0; i <= segments; i++) {
    const u = closed ? (i % segments) / segments : i / segments;
    curve.getPointAt(u, pt);
    curve.getTangentAt(u, tan).normalize();
    right.crossVectors(tan, UP_VEC).normalize();
    const cx = pt.x + right.x * offsetFromCenter;
    const cz = pt.z + right.z * offsetFromCenter;
    const cy = pt.y + yOffset;
    positions.push(cx - right.x * hw, cy, cz - right.z * hw);
    uvs.push(0, (i / segments) * 32);
    positions.push(cx + right.x * hw, cy, cz + right.z * hw);
    uvs.push(1, (i / segments) * 32);
  }

  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = (i + 1) * 2;
    indices.push(a, a + 1, b + 1, a, b + 1, b);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createCurbStripeTexture(primaryHex: string, secondaryHex: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 32;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = primaryHex;
  ctx.fillRect(0, 0, 32, 64);
  ctx.fillStyle = secondaryHex;
  ctx.fillRect(0, 64, 32, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createAsphaltTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#1E2638";
  ctx.fillRect(0, 0, 128, 128);
  // Subtle racing line darkening
  const g = ctx.createLinearGradient(0, 0, 128, 0);
  g.addColorStop(0.0, "rgba(10,14,24,0.45)");
  g.addColorStop(0.3, "rgba(45,60,88,0.18)");
  g.addColorStop(0.5, "rgba(8,12,20,0.48)");
  g.addColorStop(0.7, "rgba(45,60,88,0.18)");
  g.addColorStop(1.0, "rgba(10,14,24,0.45)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  // Crisp white edge lines
  ctx.fillStyle = "rgba(235,244,255,0.68)";
  ctx.fillRect(5, 0, 4, 128);
  ctx.fillRect(119, 0, 4, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** Sculpted miniature F1 silhouette car for 3D circuit & pit-exit tunnel replay. */
function makeSculptedMiniF1Car(bodyHex: number, accentHex: number, opacity = 1.0): THREE.Group {
  const g = new THREE.Group();
  const isGhost = opacity < 0.99;

  const matBody = new THREE.MeshPhysicalMaterial({
    color: bodyHex,
    emissive: bodyHex,
    emissiveIntensity: isGhost ? 1.05 : 0.42,
    metalness: 0.65,
    roughness: 0.18,
    clearcoat: 1.0,
    transparent: isGhost,
    opacity,
  });
  const matAccent = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: isGhost ? 1.2 : 0.85,
    transparent: isGhost,
    opacity,
  });
  const matDark = new THREE.MeshStandardMaterial({
    color: 0x0f141e,
    roughness: 0.6,
    transparent: isGhost,
    opacity,
  });
  const rainMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(3.2, 0.25, 0.25),
    transparent: isGhost,
    opacity,
  });

  // Main sleek monocoque & pointed nose
  const nose = new THREE.Mesh(new THREE.ConeGeometry(1.45, 5.2, 8), matBody);
  nose.rotation.x = Math.PI / 2;
  nose.scale.set(0.95, 1.0, 0.52);
  nose.position.set(0, 1.35, 3.6);
  g.add(nose);

  const spine = new THREE.Mesh(new THREE.BoxGeometry(2.05, 1.35, 6.2), matBody);
  spine.position.set(0, 1.48, -0.7);
  g.add(spine);

  const airbox = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.2, 2.4), matAccent);
  airbox.position.set(0, 2.35, -0.8);
  g.add(airbox);

  // Undercut sculpted sidepods
  for (const s of [-1, 1]) {
    const pod = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.98, 4.4), matBody);
    pod.position.set(s * 1.42, 1.18, -0.2);
    g.add(pod);
  }

  // Carbon floor tray
  const floor = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.26, 6.8), matDark);
  floor.position.set(0, 0.58, -0.2);
  g.add(floor);

  // Halo + helmet
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.62, 10, 8), matAccent);
  helmet.position.set(0, 2.42, 0.55);
  g.add(helmet);

  // Swept front wing
  const fw = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.34, 1.45), matAccent);
  fw.position.set(0, 0.72, 5.35);
  g.add(fw);

  // Rear wing + twin endplates + glowing rain light
  const rw = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.28, 1.25), matAccent);
  rw.position.set(0, 3.05, -4.35);
  g.add(rw);
  for (const s of [-1, 1]) {
    const ep = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.55, 1.4), matBody);
    ep.position.set(s * 1.9, 2.42, -4.35);
    g.add(ep);
  }
  const rain = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.28), rainMat);
  rain.position.set(0, 1.25, -4.55);
  g.add(rain);

  // 4 Pirelli-style wide wheels
  const wGeoF = new THREE.CylinderGeometry(1.05, 1.05, 0.95, 14);
  wGeoF.rotateZ(Math.PI / 2);
  const wGeoR = new THREE.CylinderGeometry(1.12, 1.12, 1.25, 14);
  wGeoR.rotateZ(Math.PI / 2);
  for (const [x, z, front] of [
    [-2.35, 3.3, true],
    [2.35, 3.3, true],
    [-2.42, -3.15, false],
    [2.42, -3.15, false],
  ] as [number, number, boolean][]) {
    const w = new THREE.Mesh(front ? wGeoF : wGeoR, matDark);
    w.position.set(x, front ? 1.05 : 1.12, z);
    g.add(w);
  }

  // Halo beacon light
  const beacon = new THREE.PointLight(accentHex, isGhost ? 14 : 26, 40, 1.5);
  beacon.position.set(0, 5.2, 0);
  g.add(beacon);

  return g;
}

export class Track3DScene {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private composer: EffectComposer;
  private renderTarget: THREE.WebGLRenderTarget;
  private bloomPass: UnrealBloomPass;
  private envMap: THREE.Texture;

  private trackGroup: THREE.Group;
  private atmosphereGroup: THREE.Group;
  private asphaltTex: THREE.CanvasTexture;
  private curbTextures: THREE.CanvasTexture[] = [];

  private curve!: THREE.CatmullRomCurve3;
  private pitCurve: THREE.CatmullRomCurve3 | null = null;
  private points: TrackPoint[] = [];
  private pitPoints: PitLanePoint[] = [];
  private pitEntryProgress = 0.95;
  private pitExitProgress = 0.11;
  private pitCameraPos = new THREE.Vector3(240, 68, 95);
  private pitCameraTarget = new THREE.Vector3(120, -2, -38);

  private verCar: THREE.Group;
  private lecCar: THREE.Group;
  private ghostCar: THREE.Group;
  private pitDemoCar: THREE.Group;

  private cameraPreset: TrackCameraPreset = "overview";
  private userOrbited = false;
  private isTransitioning = false;
  private targetCamPos = new THREE.Vector3(0, 275, 360);
  private targetCamTarget = new THREE.Vector3(0, 0, -20);

  private replay: TrackReplayState = {
    isPlaying: true,
    lapProgress: 0,
    playbackSpeed: 1,
    gapSeconds: 0.4,
    ghostDeltaSeconds: 0.4,
    baseLapTimeS: 86.8,
  };

  private pitDemoProgress = 0.35;
  private onProgressTick?: (progress: number, point: TrackPoint) => void;
  private rafId: number | null = null;
  private clock = new THREE.Clock();
  private disposed = false;
  private resizeObserver: ResizeObserver;
  private lastEmit = 0;

  constructor(
    container: HTMLElement,
    session: SessionPayload,
    onProgressTick?: (progress: number, point: TrackPoint) => void
  ) {
    this.container = container;
    this.onProgressTick = onProgressTick;

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060b16);
    this.scene.fog = new THREE.FogExp2(0x060b16, 0.00085);

    this.envMap = buildCircuitEnvironment(this.renderer);
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = 0.9;

    this.camera = new THREE.PerspectiveCamera(42, w / h, 1, 2400);
    this.camera.position.set(0, 275, 360);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.maxDistance = 1050;
    this.controls.minDistance = 38;
    this.controls.addEventListener("start", () => {
      this.isTransitioning = false;
      this.userOrbited = true;
    });

    // MSAA HalfFloat HDR EffectComposer + subtle Bloom + OutputPass
    this.renderTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    this.composer = new EffectComposer(this.renderer, this.renderTarget);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.34, 0.42, 0.88);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    // Lighting rig
    this.scene.add(new THREE.HemisphereLight(0xaecbff, 0x0b1224, 0.95));
    const keyDir = new THREE.DirectionalLight(0xf8faff, 1.55);
    keyDir.position.set(220, 340, 210);
    keyDir.castShadow = true;
    keyDir.shadow.mapSize.set(2048, 2048);
    keyDir.shadow.camera.left = -360;
    keyDir.shadow.camera.right = 360;
    keyDir.shadow.camera.top = 360;
    keyDir.shadow.camera.bottom = -360;
    keyDir.shadow.bias = -0.0005;
    this.scene.add(keyDir);

    const rimCyan = new THREE.DirectionalLight(0x22d3ee, 0.75);
    rimCyan.position.set(-280, 140, -180);
    this.scene.add(rimCyan);

    const rimWarm = new THREE.DirectionalLight(0xff6b4a, 0.65);
    rimWarm.position.set(180, 80, -280);
    this.scene.add(rimWarm);

    this.asphaltTex = createAsphaltTexture();

    this.atmosphereGroup = new THREE.Group();
    this.scene.add(this.atmosphereGroup);

    this.trackGroup = new THREE.Group();
    this.scene.add(this.trackGroup);

    // Sculpted mini F1 cars
    this.verCar = makeSculptedMiniF1Car(0x1e5bff, 0xffd700, 1.0);
    this.lecCar = makeSculptedMiniF1Car(0xdc2626, 0xfef2f2, 1.0);
    this.ghostCar = makeSculptedMiniF1Car(0x22d3ee, 0x67e8f9, 0.45);
    this.pitDemoCar = makeSculptedMiniF1Car(0xffb800, 0x22d3ee, 1.0);
    this.pitDemoCar.visible = false;
    this.scene.add(this.verCar, this.lecCar, this.ghostCar, this.pitDemoCar);

    this.loadSession(session);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.animate();
  }

  private clearGroup(group: THREE.Group) {
    while (group.children.length > 0) {
      const child = group.children.pop()!;
      child.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh || (obj as THREE.Line).isLine) {
          const m = obj as THREE.Mesh;
          if (m.geometry) m.geometry.dispose();
          if (Array.isArray(m.material)) {
            m.material.forEach((mat) => mat.dispose());
          } else if (m.material && m.material !== (undefined as unknown)) {
            m.material.dispose();
          }
        }
      });
    }
  }

  public loadSession(session: SessionPayload) {
    this.points = session.track_points;
    this.pitPoints = session.pit_lane_points ?? [];
    this.pitEntryProgress = session.pit_entry_progress ?? 0.95;
    this.pitExitProgress = session.pit_exit_progress ?? 0.11;
    this.replay.baseLapTimeS = session.base_lap_time_s;

    this.clearGroup(this.trackGroup);
    this.clearGroup(this.atmosphereGroup);
    this.curbTextures.forEach((t) => t.dispose());
    this.curbTextures = [];

    const isAbuDhabi = session.id === "abudhabi_2026" || this.pitPoints.length > 0;

    // Twilight-night Yas Marina atmosphere vs sleek dark telemetry void
    if (isAbuDhabi) {
      this.scene.background = new THREE.Color(0x070d1f);
      this.scene.fog = new THREE.FogExp2(0x0a132b, 0.00072);

      // Deep reflective Yas Marina water plane positioned safely BELOW the subterranean pit tunnel
      const water = new THREE.Mesh(
        new THREE.PlaneGeometry(1800, 1800),
        new THREE.MeshPhysicalMaterial({
          color: 0x05152d,
          roughness: 0.18,
          metalness: 0.65,
          clearcoat: 1.0,
          clearcoatRoughness: 0.08,
          envMapIntensity: 1.1,
        })
      );
      water.rotation.x = -Math.PI / 2;
      water.position.y = -24;
      water.receiveShadow = true;
      this.atmosphereGroup.add(water);

      const grid = new THREE.GridHelper(1100, 44, 0x0ea5e9, 0x0d213f);
      grid.position.y = -23.5;
      this.atmosphereGroup.add(grid);
    } else {
      this.scene.background = new THREE.Color(0x060911);
      this.scene.fog = new THREE.FogExp2(0x060911, 0.00095);
      const grid = new THREE.GridHelper(900, 36, 0x1e3a8a, 0x111a2e);
      grid.position.y = -6;
      this.atmosphereGroup.add(grid);
    }

    // Main track Catmull-Rom spline with Y elevation amplification
    const vecs = this.points.map((p) => new THREE.Vector3(p.x, p.y * ELEV_SCALE, p.z));
    this.curve = new THREE.CatmullRomCurve3(vecs, true, "catmullrom", 0.4);

    // Crisp flat-top asphalt deck with structural side skirts
    const trackWidth = 17.5;
    const trackThickness = 2.4;
    const asphaltGeo = buildTrackRibbonGeometry(this.curve, 360, trackWidth, trackThickness, true);
    const asphaltMat = new THREE.MeshStandardMaterial({
      map: this.asphaltTex,
      color: 0x3b4863,
      roughness: 0.62,
      metalness: 0.25,
    });
    const asphalt = new THREE.Mesh(asphaltGeo, asphaltMat);
    asphalt.castShadow = true;
    asphalt.receiveShadow = true;
    this.trackGroup.add(asphalt);

    // Signature Yas Marina cyan-blue & white curbs (red & white elsewhere)
    const curbTex = createCurbStripeTexture(isAbuDhabi ? "#00B4D8" : "#E10600", "#F8FAFC");
    this.curbTextures.push(curbTex);
    const curbMat = new THREE.MeshBasicMaterial({ map: curbTex });
    for (const s of [-1, 1]) {
      const stripGeo = buildEdgeStripGeometry(this.curve, 360, s * (trackWidth * 0.5 + 1.05), 2.1, 0.08, true);
      this.trackGroup.add(new THREE.Mesh(stripGeo, curbMat));
    }

    // Glowing speed-colored telemetry centerline hovering cleanly above deck
    const segs = 360;
    const linePos = new Float32Array(segs * 3);
    const lineCol = new Float32Array(segs * 3);
    const c = new THREE.Color();
    for (let i = 0; i < segs; i++) {
      const pt = this.points[i % this.points.length];
      linePos[i * 3] = pt.x;
      linePos[i * 3 + 1] = pt.y * ELEV_SCALE + 0.55;
      linePos[i * 3 + 2] = pt.z;

      const sNorm = Math.max(0, Math.min(1, (pt.speed_ver - 70) / 260));
      if (pt.brake_ver > 0.25) {
        c.setRGB(1.3, 0.16, 0.18);
      } else if (pt.active_aero_ver === "straight") {
        c.setRGB(0.18, 1.15, 1.45);
      } else {
        c.setHSL(0.62 - sNorm * 0.25, 0.92, 0.58);
      }
      lineCol[i * 3] = c.r;
      lineCol[i * 3 + 1] = c.g;
      lineCol[i * 3 + 2] = c.b;
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute("position", new THREE.BufferAttribute(linePos, 3));
    lineGeo.setAttribute("color", new THREE.BufferAttribute(lineCol, 3));
    this.trackGroup.add(new THREE.LineLoop(lineGeo, new THREE.LineBasicMaterial({ vertexColors: true })));

    // Support pillars under elevated bridge sections (skipping directly over the Abu Dhabi pit tunnel opening!)
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.65, roughness: 0.42 });
    const tunnelCenterRef = isAbuDhabi
      ? this.pitPoints.reduce((acc, p) => (p.y < acc.y ? p : acc), this.pitPoints[0])
      : null;

    for (let i = 0; i < this.points.length; i += 10) {
      const pt = this.points[i];
      const topY = pt.y * ELEV_SCALE - trackThickness;
      if (topY > 1.8) {
        // Keep Turn 1 overpass clear directly above the subterranean pit exit tunnel!
        if (tunnelCenterRef) {
          const dx = pt.x - tunnelCenterRef.x;
          const dz = pt.z - tunnelCenterRef.z;
          if (Math.hypot(dx, dz) < 26) continue;
        }
        const h = topY + (isAbuDhabi ? 24 : 6);
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(3.2, h, 3.2), pillarMat);
        pillar.position.set(pt.x, topY - h * 0.5, pt.z);
        this.trackGroup.add(pillar);
      }
    }

    // Start/Finish illuminated gantry
    const p0 = this.curve.getPointAt(0);
    const t0 = this.curve.getTangentAt(0).normalize();
    const gantry = new THREE.Group();
    gantry.position.copy(p0);
    gantry.lookAt(p0.clone().add(t0));
    const arch = new THREE.Mesh(
      new THREE.BoxGeometry(24, 2.8, 2.8),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 1.5, 1.8) })
    );
    arch.position.y = 13.5;
    gantry.add(arch);
    const redBar = new THREE.Mesh(
      new THREE.BoxGeometry(16, 0.9, 3.1),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 0.25, 0.25) })
    );
    redBar.position.y = 11.4;
    gantry.add(redBar);
    for (const s of [-1, 1]) {
      const leg = new THREE.Mesh(
        new THREE.BoxGeometry(2.0, 14.5, 2.2),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, emissive: 0x1e5bff, emissiveIntensity: 0.4 })
      );
      leg.position.set(s * 11.2, 6.5, 0);
      gantry.add(leg);
    }
    this.trackGroup.add(gantry);

    // === ABU DHABI SIGNATURE ARCHITECTURE: P房 PIT BUILDING, GRADE-SEPARATED UNDERPASS TUNNEL & YAS HOTEL ===
    if (this.pitPoints.length > 5) {
      this.buildAbuDhabiArchitecture(isAbuDhabi);
      this.pitDemoCar.visible = true;
    } else {
      this.pitCurve = null;
      this.pitDemoCar.visible = false;
    }

    // Fit camera overview framing cleanly
    if (this.cameraPreset === "pitExit" && this.pitCurve) {
      this.camera.position.copy(this.pitCameraPos);
      this.controls.target.copy(this.pitCameraTarget);
    }
  }

  private buildAbuDhabiArchitecture(isAbuDhabi: boolean) {
    const pitVecs = this.pitPoints.map((p) => new THREE.Vector3(p.x, p.y * ELEV_SCALE, p.z));
    this.pitCurve = new THREE.CatmullRomCurve3(pitVecs, false, "catmullrom", 0.35);

    // 1. Flat pit-lane asphalt ribbon
    const pitWidth = 9.5;
    const pitGeo = buildTrackRibbonGeometry(this.pitCurve, 128, pitWidth, 1.8, false);
    const pitMat = new THREE.MeshStandardMaterial({
      color: 0x263147,
      roughness: 0.58,
      metalness: 0.3,
    });
    const pitMesh = new THREE.Mesh(pitGeo, pitMat);
    pitMesh.castShadow = true;
    pitMesh.receiveShadow = true;
    this.trackGroup.add(pitMesh);

    // Glowing amber-cyan pit lane guide strip so the dive under Turn 1 is instantly readable
    const guideGeo = buildEdgeStripGeometry(this.pitCurve, 128, 0, 1.25, 0.32, false);
    const guideMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.45, 0.15) });
    this.trackGroup.add(new THREE.Mesh(guideGeo, guideMat));

    // 2. P房 Pit Building & Multi-Bay Glowing Garages along `is_pit_box`
    const pitBoxPts = this.pitPoints.filter((p) => p.is_pit_box);
    if (pitBoxPts.length >= 2) {
      const pStart = pitBoxPts[0];
      const pEnd = pitBoxPts[pitBoxPts.length - 1];
      const dx = pEnd.x - pStart.x;
      const dz = pEnd.z - pStart.z;
      const length = Math.hypot(dx, dz);
      const midX = (pStart.x + pEnd.x) * 0.5;
      const midY = (pStart.y + pEnd.y) * 0.5 * ELEV_SCALE;
      const midZ = (pStart.z + pEnd.z) * 0.5;
      const angle = Math.atan2(dx, dz);

      const pitBldg = new THREE.Group();
      pitBldg.position.set(midX, midY, midZ);
      pitBldg.rotation.y = angle;
      // Offset to inside (-Z relative to main track heading +X => right side of pit-lane heading vector)
      const inwardOffset = -14.5;

      // Upper cantilevered hospitality glass block (dark architectural slate + thin glowing cyan trim)
      const roof = new THREE.Mesh(
        new THREE.BoxGeometry(16, 4.4, length + 8),
        new THREE.MeshPhysicalMaterial({
          color: 0x101c34,
          metalness: 0.65,
          roughness: 0.28,
          clearcoat: 0.8,
        })
      );
      roof.position.set(inwardOffset, 12.2, 0);
      roof.castShadow = true;
      pitBldg.add(roof);

      // Thin crisp architectural perimeter LED trim (avoids blown-out bloom slab)
      const fasciaTrimMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.28, 1.15, 1.75) });
      for (const s of [-1, 1]) {
        const trim = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, length + 8.6), fasciaTrimMat);
        trim.position.set(inwardOffset + s * 8.1, 14.3, 0);
        pitBldg.add(trim);
      }
      // Subtle rooftop helipad / skylight accent lines
      const ridgeMat = new THREE.MeshStandardMaterial({ color: 0x1f355c, roughness: 0.45, metalness: 0.5 });
      for (let zOff = -length * 0.4; zOff <= length * 0.4; zOff += length * 0.2) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(15.2, 0.35, 1.8), ridgeMat);
        rib.position.set(inwardOffset, 14.55, zOff);
        pitBldg.add(rib);
      }

      // Individual garage bays with team accent lights (Red Bull blue/gold, Ferrari red, McLaren papaya, Merc teal)
      const bayColors = [0x1e5bff, 0xffd700, 0xe10600, 0x00d2be, 0xff8700, 0x22d3ee, 0x1e5bff, 0xe10600];
      const numBays = 8;
      const baySpan = length / numBays;
      const wallBack = new THREE.Mesh(
        new THREE.BoxGeometry(12, 8.8, length + 2),
        new THREE.MeshStandardMaterial({ color: 0x121928, roughness: 0.5, metalness: 0.5 })
      );
      wallBack.position.set(inwardOffset - 2.2, 4.4, 0);
      pitBldg.add(wallBack);

      for (let i = 0; i < numBays; i++) {
        const bz = -length * 0.5 + (i + 0.5) * baySpan;
        const glow = new THREE.Mesh(
          new THREE.BoxGeometry(0.9, 5.2, baySpan * 0.72),
          new THREE.MeshBasicMaterial({ color: new THREE.Color(bayColors[i % bayColors.length]).multiplyScalar(1.35) })
        );
        glow.position.set(inwardOffset + 4.0, 3.0, bz);
        pitBldg.add(glow);
      }

      // Low pit-wall concrete barrier separating pit boxes from main straight
      const pitWall = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, 2.2, length + 14),
        new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.6 })
      );
      pitWall.position.set(8.2, 1.1, 0);
      pitBldg.add(pitWall);

      this.trackGroup.add(pitBldg);
    }

    // 3. Grade-Separated Pit Exit Underpass Tunnel Canopy (`is_tunnel`)
    const tunnelIndices = this.pitPoints
      .map((p, idx) => (p.is_tunnel ? idx : -1))
      .filter((idx) => idx >= 0);

    if (tunnelIndices.length >= 2) {
      const ribMat = new THREE.MeshStandardMaterial({
        color: 0x334155,
        metalness: 0.8,
        roughness: 0.3,
      });
      const glassMat = new THREE.MeshPhysicalMaterial({
        color: 0x0ea5e9,
        emissive: 0x0369a1,
        emissiveIntensity: 0.45,
        transparent: true,
        opacity: 0.32,
        roughness: 0.12,
        metalness: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ceilingLightMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 2.1, 2.6) });
      const archGeo = new THREE.TorusGeometry(6.8, 0.55, 8, 20, Math.PI);
      const canopyGeo = new THREE.CylinderGeometry(6.55, 6.55, 1, 20, 1, true, 0, Math.PI);
      canopyGeo.rotateZ(Math.PI / 2);

      // Compute lowest point of tunnel to place exact hero pitExit camera!
      let deepest = this.pitPoints[tunnelIndices[0]];
      for (const idx of tunnelIndices) {
        if (this.pitPoints[idx].y < deepest.y) deepest = this.pitPoints[idx];
      }
      const deepVec = new THREE.Vector3(deepest.x, deepest.y * ELEV_SCALE, deepest.z);
      // Frame a dramatic 3/4 view showing Turn 1 overpass bridge ABOVE & glowing pit tunnel BELOW
      this.pitCameraTarget.set(deepVec.x - 10, deepVec.y + 8, deepVec.z + 2);
      this.pitCameraPos.set(deepVec.x + 86, deepVec.y + 34, deepVec.z + 78);

      for (let k = 0; k < tunnelIndices.length; k++) {
        const idx = tunnelIndices[k];
        const u = idx / (this.pitPoints.length - 1);
        const pos = this.pitCurve.getPointAt(u);
        const tan = this.pitCurve.getTangentAt(u).normalize();
        const isPortal = k === 0 || k === tunnelIndices.length - 1;

        const segGroup = new THREE.Group();
        segGroup.position.copy(pos);
        segGroup.lookAt(pos.clone().add(tan));

        // Translucent cutaway glass shell
        if (k < tunnelIndices.length - 1) {
          const nextU = tunnelIndices[k + 1] / (this.pitPoints.length - 1);
          const nextPos = this.pitCurve.getPointAt(nextU);
          const dist = Math.max(2.0, pos.distanceTo(nextPos) * 1.15);
          const shell = new THREE.Mesh(
            new THREE.CylinderGeometry(6.6, 6.6, dist, 18, 1, true, 0, Math.PI),
            glassMat
          );
          shell.rotation.x = Math.PI / 2;
          shell.rotation.y = Math.PI / 2;
          shell.position.z = dist * 0.45;
          segGroup.add(shell);
        }

        // Ribbed steel tunnel arch frames (heavier concrete-glow portals at entry & exit)
        if (isPortal || k % 2 === 0) {
          const arch = new THREE.Mesh(
            archGeo,
            isPortal
              ? new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.5, 0.25) })
              : ribMat
          );
          arch.scale.setScalar(isPortal ? 1.15 : 1.0);
          segGroup.add(arch);
        }

        // Glowing interior ceiling LED strip showing exact subterranean path
        if (k % 2 === 0) {
          const led = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.45, 3.6), ceilingLightMat);
          led.position.set(0, 5.7, 0);
          segGroup.add(led);
        }

        // Subterranean support plinth beneath tunnel floor down to marina floor
        if (k % 4 === 0) {
          const baseY = isAbuDhabi ? -24 : -6;
          const h = pos.y - 1.8 - baseY;
          if (h > 1.0) {
            const col = new THREE.Mesh(new THREE.BoxGeometry(3.6, h, 3.6), ribMat);
            col.position.set(0, -1.8 - h * 0.5, 0);
            segGroup.add(col);
          }
        }

        this.trackGroup.add(segGroup);
      }

      // Flanking structural bridge piers straddling the Turn 1 crossover so the vertical gap pops dramatically!
      const bridgePierMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.72, roughness: 0.35 });
      const glowRingMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.25, 1.6, 2.4) });
      for (const sideSign of [-1, 1]) {
        const px = deepVec.x + sideSign * 22;
        const pz = deepVec.z;
        const pier = new THREE.Mesh(new THREE.BoxGeometry(4.2, 32, 4.2), bridgePierMat);
        pier.position.set(px, deepVec.y + 10, pz);
        this.trackGroup.add(pier);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.85, 4.8), glowRingMat);
        cap.position.set(px, deepVec.y + 24, pz);
        this.trackGroup.add(cap);
      }
      // Cleanup unused template geo
      canopyGeo.dispose();
    }

    // 4. Iconic W Abu Dhabi (Yas Hotel) Glowing Lattice Canopy spanning across Turn 13-14
    if (isAbuDhabi) {
      const hotelU = 0.875;
      const hPos = this.curve.getPointAt(hotelU);
      const hTan = this.curve.getTangentAt(hotelU).normalize();
      const hotel = new THREE.Group();
      hotel.position.copy(hPos);
      hotel.lookAt(hPos.clone().add(hTan));

      const cyanGlow = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.22, 1.35, 1.95), wireframe: true });
      const magGlow = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.65, 0.28, 1.25) });

      // Swept curved glass/LED lattice canopy arching cleanly in +Y over X, aligned with torus ribs!
      const canopy = new THREE.Mesh(
        new THREE.CylinderGeometry(24, 26, 56, 20, 8, true, -Math.PI * 0.5, Math.PI),
        cyanGlow
      );
      canopy.rotation.x = -Math.PI / 2;
      canopy.scale.set(1.18, 1.0, 0.68);
      canopy.position.set(0, 1.2, 0);
      hotel.add(canopy);

      // Twin luminous arch ribs matching the exact canopy profile
      for (const zOff of [-20, 0, 20]) {
        const rib = new THREE.Mesh(new THREE.TorusGeometry(24.5, 0.72, 8, 28, Math.PI), magGlow);
        rib.scale.set(1.18, 0.68, 1.0);
        rib.position.set(0, 1.2, zOff);
        hotel.add(rib);
      }

      // Flanking hotel towers grounded cleanly onto marina deck
      const towerMat = new THREE.MeshPhysicalMaterial({
        color: 0x0e1a32,
        metalness: 0.72,
        roughness: 0.22,
        clearcoat: 0.9,
      });
      for (const s of [-1, 1]) {
        const tower = new THREE.Mesh(new THREE.CylinderGeometry(9.5, 11.5, 42, 16), towerMat);
        tower.position.set(s * 34, -3, 0);
        hotel.add(tower);
        const halo = new THREE.Mesh(
          new THREE.TorusGeometry(10.0, 0.45, 6, 20),
          new THREE.MeshBasicMaterial({ color: new THREE.Color(0.22, 1.45, 2.0) })
        );
        halo.rotation.x = Math.PI / 2;
        halo.position.set(s * 34, 18, 0);
        hotel.add(halo);
      }

      this.trackGroup.add(hotel);
    }
  }

  public updateReplayState(partial: Partial<TrackReplayState>) {
    this.replay = { ...this.replay, ...partial };
  }

  public setCameraPreset(preset: TrackCameraPreset) {
    this.cameraPreset = preset;
    this.userOrbited = false;
    if (preset === "overview") {
      this.targetCamPos.set(0, 275, 360);
      this.targetCamTarget.set(0, 0, -20);
      this.isTransitioning = true;
    } else if (preset === "pitExit") {
      if (this.pitCurve) {
        this.targetCamPos.copy(this.pitCameraPos);
        this.targetCamTarget.copy(this.pitCameraTarget);
      } else {
        const p0 = this.curve.getPointAt(0);
        this.targetCamPos.set(p0.x + 80, p0.y + 48, p0.z + 90);
        this.targetCamTarget.copy(p0);
      }
      this.isTransitioning = true;
    }
  }

  private placeCarOnCurve(car: THREE.Group, curve: THREE.CatmullRomCurve3, uRaw: number, latOffset = 0, closed = true) {
    const u = closed ? ((uRaw % 1) + 1) % 1 : Math.max(0, Math.min(1, uRaw));
    const pos = curve.getPointAt(u);
    const tan = curve.getTangentAt(u).normalize();
    const side = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
    car.position.copy(pos).addScaledVector(side, latOffset);
    car.position.y += 0.45;
    car.lookAt(car.position.clone().add(tan));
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

    if (this.replay.isPlaying) {
      this.replay.lapProgress = (this.replay.lapProgress + (dt / 24.0) * this.replay.playbackSpeed) % 1;
      if (this.pitCurve) {
        // Pit exit showcase car loops through P房 -> subterranean tunnel -> T2/T3 merge continuously!
        this.pitDemoProgress = (this.pitDemoProgress + (dt / 10.5) * this.replay.playbackSpeed) % 1;
      }
    }

    const uVer = this.replay.lapProgress;
    const gapFrac = Math.max(-0.18, Math.min(0.18, this.replay.gapSeconds / Math.max(55, this.replay.baseLapTimeS)));
    const ghostFrac = Math.max(-0.22, Math.min(0.22, this.replay.ghostDeltaSeconds / Math.max(55, this.replay.baseLapTimeS)));
    const uLec = ((uVer - gapFrac) % 1 + 1) % 1;

    // Route VER/LEC through the subterranean pit tunnel when pitting on the active lap
    const inPitWindow = (u: number) => {
      if (!this.pitCurve) return -1;
      const entry = this.pitEntryProgress;
      const exit = this.pitExitProgress;
      if (entry > exit) {
        if (u >= entry) return (u - entry) / (1 - entry + exit);
        if (u <= exit) return (1 - entry + u) / (1 - entry + exit);
      } else if (u >= entry && u <= exit) {
        return (u - entry) / Math.max(0.001, exit - entry);
      }
      return -1;
    };

    const verPitU = this.replay.verPitted ? inPitWindow(uVer) : -1;
    const lecPitU = this.replay.lecPitted ? inPitWindow(uLec) : -1;

    if (this.pitCurve && verPitU >= 0) {
      this.placeCarOnCurve(this.verCar, this.pitCurve, verPitU, 0, false);
    } else {
      this.placeCarOnCurve(this.verCar, this.curve, uVer, -2.5, true);
    }

    if (this.pitCurve && lecPitU >= 0) {
      this.placeCarOnCurve(this.lecCar, this.pitCurve, lecPitU, 0, false);
    } else {
      this.placeCarOnCurve(this.lecCar, this.curve, uLec, 2.5, true);
    }

    this.placeCarOnCurve(this.ghostCar, this.curve, uVer - gapFrac + ghostFrac, -4.2, true);

    if (this.pitCurve) {
      this.placeCarOnCurve(this.pitDemoCar, this.pitCurve, this.pitDemoProgress, 0, false);
    }

    // Smooth camera preset transitions
    if (this.cameraPreset === "chaseVer" && !this.userOrbited) {
      const tan = this.curve.getTangentAt(uVer).normalize();
      const desired = this.verCar.position.clone().addScaledVector(tan, -46).add(new THREE.Vector3(0, 24, 0));
      this.camera.position.lerp(desired, 0.08);
      this.controls.target.lerp(this.verCar.position, 0.14);
    } else if (this.cameraPreset === "duel" && !this.userOrbited) {
      const mid = this.verCar.position.clone().add(this.lecCar.position).multiplyScalar(0.5);
      const tan = this.curve.getTangentAt(uVer).normalize();
      const side = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
      const desired = mid.clone().addScaledVector(side, 64).add(new THREE.Vector3(0, 38, 0));
      this.camera.position.lerp(desired, 0.07);
      this.controls.target.lerp(mid, 0.12);
    } else if (this.isTransitioning) {
      this.camera.position.lerp(this.targetCamPos, 0.09);
      this.controls.target.lerp(this.targetCamTarget, 0.09);
      if (
        this.camera.position.distanceTo(this.targetCamPos) < 0.8 &&
        this.controls.target.distanceTo(this.targetCamTarget) < 0.8
      ) {
        this.isTransitioning = false;
      }
    }
    this.controls.update();

    const now = performance.now();
    if (this.onProgressTick && this.points.length > 0 && now - this.lastEmit > 80) {
      this.lastEmit = now;
      const idx = Math.floor(uVer * this.points.length) % this.points.length;
      this.onProgressTick(uVer, this.points[idx]);
    }

    this.composer.render();
  };

  public dispose() {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.clearGroup(this.trackGroup);
    this.clearGroup(this.atmosphereGroup);
    this.asphaltTex.dispose();
    this.curbTextures.forEach((t) => t.dispose());
    this.envMap.dispose();
    this.renderTarget.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
