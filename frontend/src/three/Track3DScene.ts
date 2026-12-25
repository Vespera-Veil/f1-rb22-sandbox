import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { SessionPayload, TrackCameraPreset, TrackPoint } from "../types/f1";

export interface TrackReplayState {
  isPlaying: boolean;
  lapProgress: number; // 0..1
  playbackSpeed: number;
  gapSeconds: number; // positive = VER leads LEC
  ghostDeltaSeconds: number; // MC simulated delta relative to LEC
  baseLapTimeS: number;
}

function makeMiniF1Car(bodyHex: number, accentHex: number, opacity = 1.0): THREE.Group {
  const g = new THREE.Group();
  const isGhost = opacity < 0.99;
  const matBody = new THREE.MeshStandardMaterial({
    color: bodyHex,
    emissive: bodyHex,
    emissiveIntensity: isGhost ? 0.9 : 0.35,
    metalness: 0.6,
    roughness: 0.25,
    transparent: isGhost,
    opacity,
  });
  const matAccent = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: isGhost ? 0.9 : 0.6,
    transparent: isGhost,
    opacity,
  });

  // Tapered fuselage
  const body = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.8, 9.6), matBody);
  body.position.y = 1.4;
  g.add(body);

  // Front wing
  const fw = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.45, 1.8), matAccent);
  fw.position.set(0, 0.85, 5.1);
  g.add(fw);

  // Rear wing
  const rw = new THREE.Mesh(new THREE.BoxGeometry(4.2, 1.2, 1.4), matAccent);
  rw.position.set(0, 2.75, -4.4);
  g.add(rw);

  // Wheels
  const wGeo = new THREE.CylinderGeometry(1.15, 1.15, 1.1, 14);
  wGeo.rotateZ(Math.PI / 2);
  const wMat = new THREE.MeshStandardMaterial({ color: 0x111318, transparent: isGhost, opacity });
  for (const [x, z] of [[-2.3, 3.0], [2.3, 3.0], [-2.35, -3.1], [2.35, -3.1]]) {
    const w = new THREE.Mesh(wGeo, wMat);
    w.position.set(x, 1.15, z);
    g.add(w);
  }

  // Halo beacon light
  const beacon = new THREE.PointLight(accentHex, isGhost ? 12 : 24, 34);
  beacon.position.set(0, 5.0, 0);
  g.add(beacon);

  return g;
}

export class Track3DScene {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private trackGroup: THREE.Group;
  private curve!: THREE.CatmullRomCurve3;
  private points: TrackPoint[] = [];

  private verCar: THREE.Group;
  private lecCar: THREE.Group;
  private ghostCar: THREE.Group;

  private cameraPreset: TrackCameraPreset = "overview";
  private replay: TrackReplayState = {
    isPlaying: true,
    lapProgress: 0,
    playbackSpeed: 1,
    gapSeconds: 0.4,
    ghostDeltaSeconds: 0.4,
    baseLapTimeS: 90.8,
  };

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
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060911);
    this.scene.fog = new THREE.FogExp2(0x060911, 0.00095);

    this.camera = new THREE.PerspectiveCamera(45, w / h, 1, 2200);
    this.camera.position.set(0, 290, 390);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.maxDistance = 1000;
    this.controls.minDistance = 45;

    // Lighting
    this.scene.add(new THREE.HemisphereLight(0x9ec5ff, 0x0a0d16, 0.9));
    const dir = new THREE.DirectionalLight(0xffffff, 1.35);
    dir.position.set(180, 320, 200);
    this.scene.add(dir);

    // Subtle ground reference grid
    const grid = new THREE.GridHelper(900, 36, 0x1e3a8a, 0x111a2e);
    grid.position.y = -6;
    this.scene.add(grid);

    this.trackGroup = new THREE.Group();
    this.scene.add(this.trackGroup);

    // Cars: VER #3 Red Bull Glossy Blue/Yellow, LEC #16 Ferrari Red, Undercut Ghost Cyan
    this.verCar = makeMiniF1Car(0x1e5bff, 0xffd700, 1.0);
    this.lecCar = makeMiniF1Car(0xdc2626, 0xfef2f2, 1.0);
    this.ghostCar = makeMiniF1Car(0x22d3ee, 0x67e8f9, 0.42);
    this.scene.add(this.verCar, this.lecCar, this.ghostCar);

    this.loadSession(session);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.animate();
  }

  public loadSession(session: SessionPayload) {
    this.points = session.track_points;
    this.replay.baseLapTimeS = session.base_lap_time_s;

    while (this.trackGroup.children.length > 0) {
      const child = this.trackGroup.children.pop()!;
      if ((child as THREE.Mesh).geometry) (child as THREE.Mesh).geometry.dispose();
    }

    // Amplify Y elevation slightly so Suzuka overpass bridge clearly pops in 3D
    const vecs = this.points.map((p) => new THREE.Vector3(p.x, p.y * 1.45, p.z));
    this.curve = new THREE.CatmullRomCurve3(vecs, true, "catmullrom", 0.4);

    // Dark asphalt tube ribbon with subtle cool specular rim so elevation crossover pops
    const asphaltGeo = new THREE.TubeGeometry(this.curve, 360, 8.8, 8, true);
    asphaltGeo.scale(1, 0.18, 1);
    const asphaltMat = new THREE.MeshStandardMaterial({
      color: 0x26314a,
      emissive: 0x0b1529,
      emissiveIntensity: 0.65,
      roughness: 0.58,
      metalness: 0.32,
    });
    const asphalt = new THREE.Mesh(asphaltGeo, asphaltMat);
    this.trackGroup.add(asphalt);

    // Glowing speed-colored telemetry centerline
    const segs = 360;
    const linePos = new Float32Array(segs * 3);
    const lineCol = new Float32Array(segs * 3);
    const c = new THREE.Color();
    for (let i = 0; i < segs; i++) {
      const pt = this.points[i % this.points.length];
      linePos[i * 3] = pt.x;
      linePos[i * 3 + 1] = pt.y * 1.45 + 1.5;
      linePos[i * 3 + 2] = pt.z;

      const sNorm = Math.max(0, Math.min(1, (pt.speed_ver - 70) / 260));
      if (pt.brake_ver > 0.25) {
        c.setRGB(1.0, 0.12, 0.14); // Braking zone red
      } else if (pt.active_aero_ver === "straight") {
        c.setRGB(0.14, 0.88, 1.0); // 2026 Active Aero X-mode cyan
      } else {
        c.setHSL(0.62 - sNorm * 0.25, 0.9, 0.56);
      }
      lineCol[i * 3] = c.r;
      lineCol[i * 3 + 1] = c.g;
      lineCol[i * 3 + 2] = c.b;
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute("position", new THREE.BufferAttribute(linePos, 3));
    lineGeo.setAttribute("color", new THREE.BufferAttribute(lineCol, 3));
    const lineMat = new THREE.LineBasicMaterial({ vertexColors: true, linewidth: 2 });
    const lineLoop = new THREE.LineLoop(lineGeo, lineMat);
    this.trackGroup.add(lineLoop);

    // Elevation support pillars under raised bridge sections
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.6, roughness: 0.4 });
    for (let i = 0; i < this.points.length; i += 12) {
      const pt = this.points[i];
      const h = pt.y * 1.45;
      if (h > 4.0) {
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(2.6, h, 2.6), pillarMat);
        pillar.position.set(pt.x, h * 0.5 - 1.2, pt.z);
        this.trackGroup.add(pillar);
      }
    }

    // Start/Finish gantry
    const p0 = this.curve.getPointAt(0);
    const t0 = this.curve.getTangentAt(0).normalize();
    const gantry = new THREE.Group();
    gantry.position.copy(p0);
    gantry.lookAt(p0.clone().add(t0));
    const arch = new THREE.Mesh(
      new THREE.BoxGeometry(20, 2.2, 2.2),
      new THREE.MeshBasicMaterial({ color: 0xf4f7fc })
    );
    arch.position.y = 11;
    gantry.add(arch);
    for (const s of [-1, 1]) {
      const leg = new THREE.Mesh(
        new THREE.BoxGeometry(1.6, 12, 1.6),
        new THREE.MeshStandardMaterial({ color: 0xe10600, emissive: 0x600000 })
      );
      leg.position.set(s * 9.5, 6, 0);
      gantry.add(leg);
    }
    this.trackGroup.add(gantry);
  }

  public updateReplayState(partial: Partial<TrackReplayState>) {
    this.replay = { ...this.replay, ...partial };
  }

  public setCameraPreset(preset: TrackCameraPreset) {
    this.cameraPreset = preset;
    if (preset === "overview") {
      this.camera.position.set(0, 290, 390);
      this.controls.target.set(0, 0, -40);
    }
  }

  private placeCarAt(car: THREE.Group, uRaw: number, latOffset = 0) {
    const u = ((uRaw % 1) + 1) % 1;
    const pos = this.curve.getPointAt(u);
    const tan = this.curve.getTangentAt(u).normalize();
    const side = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
    car.position.copy(pos).addScaledVector(side, latOffset);
    car.position.y += 1.6;
    car.lookAt(car.position.clone().add(tan));
  }

  private handleResize() {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private animate = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);
    const dt = Math.min(0.05, this.clock.getDelta());

    if (this.replay.isPlaying) {
      // One full visual lap takes ~24s at 1x speed
      this.replay.lapProgress = (this.replay.lapProgress + (dt / 24.0) * this.replay.playbackSpeed) % 1;
    }

    const uVer = this.replay.lapProgress;
    // Convert time gap to spline fraction (capped so cars stay visually engaging)
    const gapFrac = Math.max(-0.18, Math.min(0.18, this.replay.gapSeconds / Math.max(55, this.replay.baseLapTimeS)));
    const ghostFrac = Math.max(-0.22, Math.min(0.22, this.replay.ghostDeltaSeconds / Math.max(55, this.replay.baseLapTimeS)));

    this.placeCarAt(this.verCar, uVer, -2.0);
    this.placeCarAt(this.lecCar, uVer - gapFrac, 2.0);
    this.placeCarAt(this.ghostCar, uVer - gapFrac + ghostFrac, -3.5);

    if (this.cameraPreset === "chaseVer") {
      const tan = this.curve.getTangentAt(uVer).normalize();
      const desired = this.verCar.position.clone().addScaledVector(tan, -48).add(new THREE.Vector3(0, 26, 0));
      this.camera.position.lerp(desired, 0.08);
      this.controls.target.lerp(this.verCar.position, 0.14);
    } else if (this.cameraPreset === "duel") {
      const mid = this.verCar.position.clone().add(this.lecCar.position).multiplyScalar(0.5);
      const tan = this.curve.getTangentAt(uVer).normalize();
      const side = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
      const desired = mid.clone().addScaledVector(side, 68).add(new THREE.Vector3(0, 42, 0));
      this.camera.position.lerp(desired, 0.07);
      this.controls.target.lerp(mid, 0.12);
    }
    this.controls.update();

    const now = performance.now();
    if (this.onProgressTick && this.points.length > 0 && now - this.lastEmit > 80) {
      this.lastEmit = now;
      const idx = Math.floor(uVer * this.points.length) % this.points.length;
      this.onProgressTick(uVer, this.points[idx]);
    }

    this.renderer.render(this.scene, this.camera);
  };

  public dispose() {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
