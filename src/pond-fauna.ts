import * as THREE from "three";
import { CANVAS_WIDTH, CANVAS_HEIGHT } from "./config";
import { clamp, normalize, type Vec2, vec } from "./math";
import type { LotusLeavesPass } from "./lotus-leaves";
import type { RippleSystem } from "./ripple-system";
import type { WeatherPresetId } from "./weather";

export type FrogState =
  | "sitting"
  | "jumping"
  | "tongue_strike"
  | "scared_dive"
  | "swimming"
  | "migrating_dive"
  | "migrating_swim"
  | "migrating_land"
  | "despawned";

export interface Dragonfly {
  id: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  targetX: number;
  targetY: number;
  hoverTimer: number;
  colorIdx: 0 | 1 | 2 | 3;
  heading: number;
  wingPhase: number;
  age: number;
  maxAge: number;
  caught: boolean;
}

export interface Firefly {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  driftAngle: number;
  altitudePhase: number;
  flashPhase: number;
  flashFrequency: number;
  haloRadius: number;
  coreRadius: number;
  color: { r: number; g: number; b: number };
}

const FROG_SPRITE_SIZE = 32;
const FROG_WORLD_SIZE = 18;
const DRAGONFLY_MAX = 2;
const DRAGONFLY_COLORS = [
  { name: "emerald", body: "#10b981", dark: "#047857", wing: "rgba(167, 243, 208, 0.75)" },
  { name: "azure", body: "#06b6d4", dark: "#0284c7", wing: "rgba(186, 230, 253, 0.75)" },
  { name: "ruby", body: "#ef4444", dark: "#b91c1c", wing: "rgba(254, 202, 202, 0.75)" },
  { name: "amber", body: "#f59e0b", dark: "#d97706", wing: "rgba(253, 230, 138, 0.75)" },
] as const;

const DRAGONFLY_BODY_COLORS: readonly THREE.Color[] = DRAGONFLY_COLORS.map(
  (c) => new THREE.Color(c.body),
);

// Warm Japanese summer Genji-botaru firefly bioluminescence tints
const FIREFLY_PALETTES: ReadonlyArray<{ r: number; g: number; b: number }> = [
  { r: 0.96, g: 0.98, b: 0.42 }, // Classic golden-chartreuse
  { r: 1.0, g: 0.90, b: 0.36 },  // Warm honey gold
  { r: 0.84, g: 0.99, b: 0.48 }, // Soft lime bioluminescence
  { r: 1.0, g: 0.84, b: 0.40 },  // Amber lantern glow
];

const fireflyVertexShader = /* glsl */ `
  attribute vec2 aUv;
  attribute vec3 aColor;
  attribute float aIntensity;
  attribute float aIsReflection;
  attribute float aPhase;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vIntensity;
  varying float vIsReflection;
  varying float vPhase;

  void main() {
    vUv = aUv;
    vColor = aColor;
    vIntensity = aIntensity;
    vIsReflection = aIsReflection;
    vPhase = aPhase;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fireflyFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vIntensity;
  varying float vIsReflection;
  varying float vPhase;

  void main() {
    if (vIntensity <= 0.002) discard;

    if (vIsReflection > 0.5) {
      // Soft horizontally shimmering reflection pool on the dark moonlit pond surface
      float rippleWave = 0.78 + 0.22 * sin(vUv.y * 12.0 - uTime * 3.4 + vPhase * 2.0);
      float r2 = vUv.x * vUv.x * 1.45 + vUv.y * vUv.y * 3.8;
      float edgeMask = smoothstep(1.0, 0.18, length(vUv));
      float glow = exp(-r2 * 3.2) * edgeMask * rippleWave * vIntensity * 0.34;
      if (glow <= 0.002) discard;
      vec3 reflColor = mix(vColor * vec3(1.0, 0.88, 0.55), vec3(1.0, 0.96, 0.74), exp(-r2 * 10.0) * 0.45);
      gl_FragColor = vec4(reflColor * glow, glow);
      return;
    }

    float r2 = dot(vUv, vUv);
    if (r2 >= 1.0) discard;
    float r = sqrt(r2);
    // Smooth radial boundary taper guarantees zero visible quad corners
    float edgeMask = smoothstep(1.0, 0.22, r);

    float core = exp(-r2 * 26.0);
    float innerHalo = exp(-r2 * 5.6);
    float outerHalo = exp(-r2 * 1.75) * edgeMask;

    float alpha = (core * 1.05 + innerHalo * 0.52 + outerHalo * 0.26) * vIntensity;
    if (alpha <= 0.002) discard;

    vec3 warmCore = vec3(1.0, 0.99, 0.84);
    vec3 outerTint = vColor * vec3(1.0, 0.92, 0.62);
    vec3 color = mix(outerTint, vColor, clamp(innerHalo * 1.25, 0.0, 1.0));
    color = mix(color, warmCore, clamp(core * 1.15, 0.0, 1.0));

    gl_FragColor = vec4(color * min(alpha, 1.0), min(alpha, 1.0));
  }
`;

function createOffscreenCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.imageSmoothingEnabled = false;
      return { canvas, ctx };
    }
  }
  const mockCtx = {
    clearRect: () => {},
    fillRect: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    fill: () => {},
    save: () => {},
    restore: () => {},
    imageSmoothingEnabled: false,
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D;
  const mockCanvas = {
    width,
    height,
    getContext: () => mockCtx,
  } as unknown as HTMLCanvasElement;
  return { canvas: mockCanvas, ctx: mockCtx };
}

/**
 * Natural asymmetric luciferase flash curve: quick luminous warm-up,
 * lingering warm afterglow, and calm dark interval between pulses.
 */
export function evaluateFireflyFlash(phase: number): number {
  const tau = Math.PI * 2;
  const u = (((phase % tau) + tau) % tau) / tau; // [0, 1)
  if (u < 0.14) {
    // Crisp smooth rise
    const t = u / 0.14;
    return t * t * (3 - 2 * t);
  }
  if (u < 0.56) {
    // Organic lingering exponential decay
    const t = (u - 0.14) / 0.42;
    return Math.exp(-t * 3.1) * (1 - t * 0.18);
  }
  return 0;
}

export class PondFaunaPass {
  public readonly group = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  // Frog rendering
  private readonly frogCanvas: HTMLCanvasElement;
  private readonly frogCtx: CanvasRenderingContext2D;
  private readonly frogTexture: THREE.CanvasTexture;
  private readonly frogMesh: THREE.Mesh;
  private readonly frogShadowMesh: THREE.Mesh;
  private lastFrogSpriteKey = "";
  private frogBlinkTimer = 2.8;
  private frogIsBlinking = false;
  private hasInitialLeafPlacement = false;
  private perchOffsetX = 0;
  private perchOffsetY = 0;

  // Dragonflies dynamic vertex buffers (6 vertices per quad, 2 quads per dragonfly: body + wings)
  private static readonly MAX_DF_VERTS = DRAGONFLY_MAX * 12;
  private readonly dfPositions = new Float32Array(PondFaunaPass.MAX_DF_VERTS * 3);
  private readonly dfColors = new Float32Array(PondFaunaPass.MAX_DF_VERTS * 4);
  private readonly dfGeometry = new THREE.BufferGeometry();
  private readonly dfPosAttr: THREE.BufferAttribute;
  private readonly dfColAttr: THREE.BufferAttribute;
  private readonly dfMesh: THREE.Mesh;
  private lastDfVertCursor = -1;

  private readonly dfShadowPositions = new Float32Array(PondFaunaPass.MAX_DF_VERTS * 3);
  private readonly dfShadowColors = new Float32Array(PondFaunaPass.MAX_DF_VERTS * 4);
  private readonly dfShadowGeometry = new THREE.BufferGeometry();
  private readonly dfShadowPosAttr: THREE.BufferAttribute;
  private readonly dfShadowColAttr: THREE.BufferAttribute;
  private readonly dfShadowMesh: THREE.Mesh;
  private lastDfShadowVertCursor = -1;

  // Tongue rendering mesh (2 quads: tapered shaft + sticky tip bulb = 12 verts)
  private readonly tonguePositions = new Float32Array(12 * 3);
  private readonly tongueColors = new Float32Array(12 * 4);
  private readonly tongueGeometry = new THREE.BufferGeometry();
  private readonly tonguePosAttr: THREE.BufferAttribute;
  private readonly tongueColAttr: THREE.BufferAttribute;
  private readonly tongueMesh: THREE.Mesh;

  // Fireflies custom radial shader buffers (8 fireflies * 2 quads * 6 verts = 96 vertices)
  public static readonly FIREFLY_COUNT = 8;
  private static readonly MAX_FF_VERTS = PondFaunaPass.FIREFLY_COUNT * 12;
  private readonly ffPositions = new Float32Array(PondFaunaPass.MAX_FF_VERTS * 3);
  private readonly ffUvs = new Float32Array(PondFaunaPass.MAX_FF_VERTS * 2);
  private readonly ffColors = new Float32Array(PondFaunaPass.MAX_FF_VERTS * 3);
  private readonly ffIntensities = new Float32Array(PondFaunaPass.MAX_FF_VERTS);
  private readonly ffIsReflections = new Float32Array(PondFaunaPass.MAX_FF_VERTS);
  private readonly ffPhases = new Float32Array(PondFaunaPass.MAX_FF_VERTS);
  private readonly ffGeometry = new THREE.BufferGeometry();
  private readonly ffPosAttr: THREE.BufferAttribute;
  private readonly ffUvAttr: THREE.BufferAttribute;
  private readonly ffColAttr: THREE.BufferAttribute;
  private readonly ffIntensityAttr: THREE.BufferAttribute;
  private readonly ffIsReflAttr: THREE.BufferAttribute;
  private readonly ffPhaseAttr: THREE.BufferAttribute;
  private readonly ffMaterial: THREE.ShaderMaterial;
  private readonly ffMesh: THREE.Mesh;
  private readonly fireflies: Firefly[] = [];
  private lastFfVertCursor = -1;

  // Reusable scratch collections to prevent per-frame allocations
  private readonly visibleLeafIndicesScratch: number[] = [];
  private readonly distantLeafIndicesScratch: number[] = [];
  private readonly ripplePosScratch: Vec2 = vec(0, 0);

  // Frog State
  public frog = {
    x: CANVAS_WIDTH * 0.25,
    y: CANVAS_HEIGHT * 0.25,
    z: 0,
    leafIndex: 0,
    state: "sitting" as FrogState,
    stateTimer: 0,
    jumpStart: vec(0, 0),
    jumpTarget: vec(0, 0),
    jumpProgress: 0,
    facingAngle: 0,
    swimDir: vec(1, 0),
    idleJumpTimer: 18.0 + Math.random() * 14.0,
    migrateTimer: 48.0 + Math.random() * 24.0,
    targetLeafIndex: -1,
    respawnTimer: 0,
    tongueTimer: 0,
    tongueTarget: null as Vec2 | null,
    targetDragonfly: null as Dragonfly | null,
    gulpTimer: 0,
    swimStrokeTimer: 0,
  };

  // Dragonflies list
  private readonly dragonflies: Dragonfly[] = [];
  private nextDragonflyId = 1;
  private dragonflySpawnTimer = 3.5;

  public constructor() {
    // 1. Setup Frog Pixel Art Offscreen Canvas & Mesh
    const frogCanvasObj = createOffscreenCanvas(FROG_SPRITE_SIZE, FROG_SPRITE_SIZE);
    this.frogCanvas = frogCanvasObj.canvas;
    this.frogCtx = frogCanvasObj.ctx;

    this.frogTexture = new THREE.CanvasTexture(this.frogCanvas);
    this.frogTexture.magFilter = THREE.NearestFilter;
    this.frogTexture.minFilter = THREE.NearestFilter;
    this.frogTexture.generateMipmaps = false;

    const frogPlane = new THREE.PlaneGeometry(FROG_WORLD_SIZE, FROG_WORLD_SIZE);
    const frogMaterial = new THREE.MeshBasicMaterial({
      map: this.frogTexture,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });
    this.frogMesh = new THREE.Mesh(frogPlane, frogMaterial);
    this.frogMesh.renderOrder = 18; // Sits above lily pads (15), below boat (20)
    this.group.add(this.frogMesh);

    const frogShadowMaterial = new THREE.MeshBasicMaterial({
      map: this.frogTexture,
      color: 0x06141a,
      transparent: true,
      opacity: 0.30,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });
    this.frogShadowMesh = new THREE.Mesh(frogPlane, frogShadowMaterial);
    this.frogShadowMesh.renderOrder = 6;
    this.shadowGroup.add(this.frogShadowMesh);

    // 2. Setup Dragonfly Dynamic Buffer Meshes
    this.dfPosAttr = new THREE.BufferAttribute(this.dfPositions, 3);
    this.dfColAttr = new THREE.BufferAttribute(this.dfColors, 4);
    this.dfPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.dfColAttr.setUsage(THREE.DynamicDrawUsage);
    this.dfGeometry.setAttribute("position", this.dfPosAttr);
    this.dfGeometry.setAttribute("color", this.dfColAttr);

    const dfMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });
    this.dfMesh = new THREE.Mesh(this.dfGeometry, dfMaterial);
    this.dfMesh.renderOrder = 22;
    this.group.add(this.dfMesh);

    this.dfShadowPosAttr = new THREE.BufferAttribute(this.dfShadowPositions, 3);
    this.dfShadowColAttr = new THREE.BufferAttribute(this.dfShadowColors, 4);
    this.dfShadowPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.dfShadowColAttr.setUsage(THREE.DynamicDrawUsage);
    this.dfShadowGeometry.setAttribute("position", this.dfShadowPosAttr);
    this.dfShadowGeometry.setAttribute("color", this.dfShadowColAttr);

    const dfShadowMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });
    this.dfShadowMesh = new THREE.Mesh(this.dfShadowGeometry, dfShadowMaterial);
    this.dfShadowMesh.renderOrder = 5;
    this.shadowGroup.add(this.dfShadowMesh);

    // 3. Setup Tongue Strike Mesh
    this.tonguePosAttr = new THREE.BufferAttribute(this.tonguePositions, 3);
    this.tongueColAttr = new THREE.BufferAttribute(this.tongueColors, 4);
    this.tonguePosAttr.setUsage(THREE.DynamicDrawUsage);
    this.tongueColAttr.setUsage(THREE.DynamicDrawUsage);
    this.tongueGeometry.setAttribute("position", this.tonguePosAttr);
    this.tongueGeometry.setAttribute("color", this.tongueColAttr);

    const tongueMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });
    this.tongueMesh = new THREE.Mesh(this.tongueGeometry, tongueMaterial);
    this.tongueMesh.renderOrder = 21;
    this.group.add(this.tongueMesh);

    // 4. Setup Firefly Soft Radial Glow Shader Mesh
    this.ffPosAttr = new THREE.BufferAttribute(this.ffPositions, 3);
    this.ffUvAttr = new THREE.BufferAttribute(this.ffUvs, 2);
    this.ffColAttr = new THREE.BufferAttribute(this.ffColors, 3);
    this.ffIntensityAttr = new THREE.BufferAttribute(this.ffIntensities, 1);
    this.ffIsReflAttr = new THREE.BufferAttribute(this.ffIsReflections, 1);
    this.ffPhaseAttr = new THREE.BufferAttribute(this.ffPhases, 1);
    this.ffPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.ffUvAttr.setUsage(THREE.DynamicDrawUsage);
    this.ffColAttr.setUsage(THREE.DynamicDrawUsage);
    this.ffIntensityAttr.setUsage(THREE.DynamicDrawUsage);
    this.ffIsReflAttr.setUsage(THREE.DynamicDrawUsage);
    this.ffPhaseAttr.setUsage(THREE.DynamicDrawUsage);

    this.ffGeometry.setAttribute("position", this.ffPosAttr);
    this.ffGeometry.setAttribute("aUv", this.ffUvAttr);
    this.ffGeometry.setAttribute("aColor", this.ffColAttr);
    this.ffGeometry.setAttribute("aIntensity", this.ffIntensityAttr);
    this.ffGeometry.setAttribute("aIsReflection", this.ffIsReflAttr);
    this.ffGeometry.setAttribute("aPhase", this.ffPhaseAttr);

    this.ffMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: fireflyVertexShader,
      fragmentShader: fireflyFragmentShader,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.ffMesh = new THREE.Mesh(this.ffGeometry, this.ffMaterial);
    this.ffMesh.frustumCulled = false;
    this.ffMesh.renderOrder = 24;
    this.group.add(this.ffMesh);

    // Initialize exactly 8 Fireflies evenly distributed across the pond
    const marginX = 42;
    const marginY = 32;
    for (let i = 0; i < PondFaunaPass.FIREFLY_COUNT; i++) {
      const fx =
        marginX +
        (i / (PondFaunaPass.FIREFLY_COUNT - 1)) * (CANVAS_WIDTH - 2 * marginX) +
        (Math.random() - 0.5) * 28;
      const fy =
        marginY +
        (((i * 53 + 29) % Math.max(40, CANVAS_HEIGHT - 2 * marginY))) +
        (Math.random() - 0.5) * 18;
      const palette = FIREFLY_PALETTES[i % FIREFLY_PALETTES.length];
      this.fireflies.push({
        id: i,
        x: clamp(fx, marginX, CANVAS_WIDTH - marginX),
        y: clamp(fy, marginY, CANVAS_HEIGHT - marginY),
        vx: (Math.random() - 0.5) * 7.0,
        vy: (Math.random() - 0.5) * 7.0,
        driftAngle: Math.random() * Math.PI * 2,
        altitudePhase: Math.random() * Math.PI * 2,
        flashPhase: (i / PondFaunaPass.FIREFLY_COUNT) * Math.PI * 2 + Math.random() * 0.65,
        flashFrequency: 0.95 + (i % 4) * 0.22 + Math.random() * 0.18,
        haloRadius: 5.2 + (i % 3) * 0.9,
        coreRadius: 1.3 + (i % 2) * 0.25,
        color: { r: palette.r, g: palette.g, b: palette.b },
      });
    }

    this.redrawFrog(true);
  }

  public resize(widthScale: number, heightScale: number): void {
    this.frog.x *= widthScale;
    this.frog.y *= heightScale;
    this.frog.jumpStart.x *= widthScale;
    this.frog.jumpStart.y *= heightScale;
    this.frog.jumpTarget.x *= widthScale;
    this.frog.jumpTarget.y *= heightScale;
    for (const df of this.dragonflies) {
      df.x *= widthScale;
      df.y *= heightScale;
      df.targetX *= widthScale;
      df.targetY *= heightScale;
    }
    for (const ff of this.fireflies) {
      ff.x *= widthScale;
      ff.y *= heightScale;
    }
  }

  /**
   * Main per-frame simulation update.
   */
  public update(
    dt: number,
    time: number,
    lotusLeaves?: LotusLeavesPass | null,
    ripples?: RippleSystem | null,
    weatherId: WeatherPresetId = "sunny",
  ): void {
    const isNight = weatherId === "moonlight";

    this.updateFrog(dt, time, isNight, lotusLeaves, ripples);
    this.updateDragonflies(dt, time, isNight);
    this.updateFireflies(dt, time, isNight);

    this.commitDragonflyGeometry(time);
    this.commitFireflyGeometry(time, isNight);
    this.commitTongueGeometry();
    this.updateFrogTransforms(time);
  }

  /**
   * Hit-test pointer position directly against the visible frog.
   */
  public hitTestFrog(pos: Vec2): boolean {
    const f = this.frog;
    if (f.state !== "sitting" && f.state !== "jumping") return false;
    const dx = pos.x - f.x;
    const dy = pos.y - (f.y - f.z);
    return dx * dx + dy * dy <= 14.0 * 14.0;
  }

  /**
   * Playful interaction when the user clicks directly on the frog:
   * hops cheerfully to another visible lily pad instead of fleeing off-screen.
   */
  public pokeFrog(
    lotusLeaves?: LotusLeavesPass | null,
    ripples?: RippleSystem | null,
  ): boolean {
    const f = this.frog;
    if (f.state !== "sitting") return false;

    if (lotusLeaves && lotusLeaves.getLeafCount() > 1) {
      const targetIdx = this.pickHopTargetLeaf(lotusLeaves, f.leafIndex, f.x, f.y, 165.0);
      if (targetIdx >= 0) {
        this.startHopToLeaf(lotusLeaves, targetIdx, ripples);
        return true;
      }
      // If isolated far from other visible pads, launch a graceful migration swim
      const distantIdx = this.pickMigrationTargetLeaf(lotusLeaves, f.leafIndex, f.x, f.y);
      if (distantIdx >= 0) {
        this.startMigrationToLeaf(lotusLeaves, distantIdx);
        return true;
      }
    }

    // Fallback cheerful hop in place on the current pad
    f.state = "jumping";
    f.stateTimer = 0;
    f.jumpProgress = 0;
    f.jumpStart.x = f.x;
    f.jumpStart.y = f.y;
    f.jumpTarget.x = f.x;
    f.jumpTarget.y = f.y;
    f.facingAngle += Math.PI * 0.5;
    this.redrawFrog();
    if (ripples) {
      this.ripplePosScratch.x = f.x;
      this.ripplePosScratch.y = f.y;
      ripples.trigger("mouth", this.ripplePosScratch);
    }
    return true;
  }

  /**
   * Trigger frog scare dive if water was clicked/disturbed near its current position.
   */
  public notifyWaterDisturbed(pos: Vec2, radius = 35): void {
    if (
      this.frog.state === "despawned" ||
      this.frog.state === "swimming" ||
      this.frog.state === "scared_dive"
    ) {
      return;
    }
    const d = Math.hypot(this.frog.x - pos.x, this.frog.y - pos.y);
    if (d <= radius + 15) {
      this.triggerScareDive();
    }
  }

  /**
   * Check if a lily pad is comfortably visible within the screen viewport.
   * Uses proportional margins so the frog accesses pads across all corners
   * without sitting cut-off outside the pond frame.
   */
  private isLeafComfortablyVisible(leaf: {
    center: { x: number; y: number };
    radius: number;
  }): boolean {
    const marginX = Math.min(24.0, CANVAS_WIDTH * 0.05);
    const marginY = Math.min(16.0, CANVAS_HEIGHT * 0.06);
    return (
      leaf.center.x >= marginX &&
      leaf.center.x <= CANVAS_WIDTH - marginX &&
      leaf.center.y >= marginY &&
      leaf.center.y <= CANVAS_HEIGHT - marginY
    );
  }

  /**
   * Compute a clean perching offset on a lily pad so the frog never overlaps
   * a lotus flower growing at the center of that leaf.
   */
  private computePerchOffset(
    lotusLeaves: LotusLeavesPass | null | undefined,
    leafIndex: number,
  ): { x: number; y: number } {
    if (!lotusLeaves || typeof lotusLeaves.getFlowerOffsetOnLeaf !== "function") {
      return { x: 0, y: 0 };
    }
    const flowerOff = lotusLeaves.getFlowerOffsetOnLeaf(leafIndex);
    const leaf = lotusLeaves.getLeafState(leafIndex);
    if (!flowerOff || !leaf) return { x: 0, y: 0 };

    // Perch on the open green blade opposite the flower, staying well inside the pad
    const perchDist = Math.min(leaf.radius * 0.42, 11.0);
    const angle = Math.atan2(-flowerOff.y, -flowerOff.x) + 0.65;
    return {
      x: Math.cos(angle) * perchDist,
      y: Math.sin(angle) * perchDist * 0.85,
    };
  }

  private collectVisibleLeaves(lotusLeaves: LotusLeavesPass): number[] {
    const out = this.visibleLeafIndicesScratch;
    out.length = 0;
    const count = lotusLeaves.getLeafCount();
    for (let i = 0; i < count; i++) {
      const leaf = lotusLeaves.getLeafState(i);
      if (leaf && this.isLeafComfortablyVisible(leaf)) {
        out.push(i);
      }
    }
    return out;
  }

  private pickHopTargetLeaf(
    lotusLeaves: LotusLeavesPass,
    currentIdx: number,
    fromX: number,
    fromY: number,
    maxDist: number,
  ): number {
    const visible = this.collectVisibleLeaves(lotusLeaves);
    let bestIdx = -1;
    let bestDist = maxDist;
    for (let i = 0; i < visible.length; i++) {
      const idx = visible[i];
      if (idx === currentIdx) continue;
      const leaf = lotusLeaves.getLeafState(idx);
      if (!leaf) continue;
      const d = Math.hypot(leaf.center.x - fromX, leaf.center.y - fromY);
      if (d > 14.0 && d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  private pickMigrationTargetLeaf(
    lotusLeaves: LotusLeavesPass,
    currentIdx: number,
    fromX: number,
    fromY: number,
  ): number {
    const visible = this.collectVisibleLeaves(lotusLeaves);
    const distant = this.distantLeafIndicesScratch;
    distant.length = 0;
    let farthestIdx = -1;
    let farthestDist = 0;

    for (let i = 0; i < visible.length; i++) {
      const idx = visible[i];
      if (idx === currentIdx) continue;
      const leaf = lotusLeaves.getLeafState(idx);
      if (!leaf) continue;
      const d = Math.hypot(leaf.center.x - fromX, leaf.center.y - fromY);
      if (d >= 120.0) {
        distant.push(idx);
      }
      if (d > farthestDist) {
        farthestDist = d;
        farthestIdx = idx;
      }
    }

    if (distant.length > 0) {
      return distant[Math.floor(Math.random() * distant.length)];
    }
    return farthestIdx;
  }

  private startHopToLeaf(
    lotusLeaves: LotusLeavesPass,
    targetIdx: number,
    ripples?: RippleSystem | null,
  ): void {
    const f = this.frog;
    const targetLeaf = lotusLeaves.getLeafState(targetIdx);
    if (!targetLeaf) return;
    const off = this.computePerchOffset(lotusLeaves, targetIdx);
    this.perchOffsetX = off.x;
    this.perchOffsetY = off.y;

    f.state = "jumping";
    f.stateTimer = 0;
    f.jumpProgress = 0;
    f.jumpStart.x = f.x;
    f.jumpStart.y = f.y;
    f.jumpTarget.x = targetLeaf.center.x + off.x;
    f.jumpTarget.y = targetLeaf.center.y + off.y;
    f.leafIndex = targetIdx;
    f.facingAngle = Math.atan2(f.jumpTarget.y - f.jumpStart.y, f.jumpTarget.x - f.jumpStart.x);
    this.redrawFrog();

    if (ripples) {
      this.ripplePosScratch.x = f.jumpStart.x;
      this.ripplePosScratch.y = f.jumpStart.y;
      ripples.trigger("mouth", this.ripplePosScratch);
    }
  }

  private startMigrationToLeaf(
    lotusLeaves: LotusLeavesPass,
    chosenIdx: number,
  ): void {
    const f = this.frog;
    const currentLeaf = lotusLeaves.getLeafState(f.leafIndex);
    const currentRadius = currentLeaf ? currentLeaf.radius : 20.0;
    const targetLeaf = lotusLeaves.getLeafState(chosenIdx);
    if (!targetLeaf) return;

    f.targetLeafIndex = chosenIdx;
    const toTarget = normalize(
      vec(targetLeaf.center.x - f.x, targetLeaf.center.y - f.y),
      vec(1, 0),
    );
    f.swimDir = toTarget;
    f.facingAngle = Math.atan2(toTarget.y, toTarget.x);
    f.jumpStart.x = f.x;
    f.jumpStart.y = f.y;
    const diveClearance = currentRadius + 8.0;
    f.jumpTarget.x = clamp(f.x + toTarget.x * diveClearance, 16, CANVAS_WIDTH - 16);
    f.jumpTarget.y = clamp(f.y + toTarget.y * diveClearance, 16, CANVAS_HEIGHT - 16);
    f.state = "migrating_dive";
    f.stateTimer = 0;
    this.redrawFrog();
  }

  private updateFrog(
    dt: number,
    _time: number,
    isNight: boolean,
    lotusLeaves?: LotusLeavesPass | null,
    ripples?: RippleSystem | null,
  ): void {
    const f = this.frog;

    // On first update with real lotus leaves, ensure the frog starts on a visible on-screen pad
    // (default leaf 0 sits off-edge at x=-3 in default layout).
    if (!this.hasInitialLeafPlacement && lotusLeaves && lotusLeaves.getLeafCount() > 0) {
      this.hasInitialLeafPlacement = true;
      const curLeaf = lotusLeaves.getLeafState(f.leafIndex);
      if (!curLeaf || !this.isLeafComfortablyVisible(curLeaf)) {
        const visible = this.collectVisibleLeaves(lotusLeaves);
        if (visible.length > 0) {
          // Prefer a comfortably visible leaf without a center flower
          let chosen = visible[0];
          for (let i = 0; i < visible.length; i++) {
            const idx = visible[i];
            const hasFlower =
              typeof lotusLeaves.getFlowerOffsetOnLeaf === "function" &&
              lotusLeaves.getFlowerOffsetOnLeaf(idx) !== null;
            if (!hasFlower) {
              chosen = idx;
              break;
            }
          }
          const leaf = lotusLeaves.getLeafState(chosen)!;
          const off = this.computePerchOffset(lotusLeaves, chosen);
          this.perchOffsetX = off.x;
          this.perchOffsetY = off.y;
          f.leafIndex = chosen;
          f.x = leaf.center.x + off.x;
          f.y = leaf.center.y + off.y;
          f.z = 0;
        }
      } else {
        const off = this.computePerchOffset(lotusLeaves, f.leafIndex);
        this.perchOffsetX = off.x;
        this.perchOffsetY = off.y;
      }
    }

    // NIGHTTIME BEHAVIOR: Frog retreats from pond and stays despawned at night
    if (isNight) {
      if (f.state === "despawned") {
        f.respawnTimer = 6.0;
        return;
      }
      if (
        f.state === "sitting" ||
        f.state === "jumping" ||
        f.state === "tongue_strike" ||
        f.state === "migrating_dive" ||
        f.state === "migrating_land"
      ) {
        f.targetDragonfly = null;
        f.tongueTarget = null;
        this.triggerScareDive(ripples);
        return;
      }
    }

    // Respawn onto a comfortably visible lily pad during daytime
    if (f.state === "despawned") {
      if (!isNight) {
        f.respawnTimer -= dt;
        if (f.respawnTimer <= 0 && lotusLeaves && lotusLeaves.getLeafCount() > 0) {
          const visible = this.collectVisibleLeaves(lotusLeaves);
          if (visible.length > 0) {
            const randIdx = visible[Math.floor(Math.random() * visible.length)];
            const leaf = lotusLeaves.getLeafState(randIdx)!;
            const off = this.computePerchOffset(lotusLeaves, randIdx);
            this.perchOffsetX = off.x;
            this.perchOffsetY = off.y;
            f.leafIndex = randIdx;
            f.x = leaf.center.x + off.x;
            f.y = leaf.center.y + off.y;
            f.z = 0;
            f.state = "sitting";
            f.stateTimer = 0;
            f.idleJumpTimer = 18.0 + Math.random() * 14.0;
            f.migrateTimer = 48.0 + Math.random() * 24.0;
            f.targetLeafIndex = -1;
            f.facingAngle = Math.random() * Math.PI * 2;
            this.redrawFrog();
          }
        }
      }
      return;
    }

    // Sitting on Lily Pad
    if (f.state === "sitting") {
      // Natural idle eye blink cycle
      this.frogBlinkTimer -= dt;
      if (this.frogBlinkTimer <= 0) {
        if (this.frogIsBlinking) {
          this.frogIsBlinking = false;
          this.frogBlinkTimer = 3.0 + Math.random() * 3.4;
        } else {
          this.frogIsBlinking = true;
          this.frogBlinkTimer = 0.14;
        }
        this.redrawFrog();
      }

      // Synchronize position with dynamic animated lily pad
      if (lotusLeaves) {
        const leaf = lotusLeaves.getLeafState(f.leafIndex);
        if (leaf) {
          f.x = leaf.center.x + this.perchOffsetX;
          f.y = leaf.center.y + this.perchOffsetY;
          f.z = 0;

          // If current pad drifted outside visible range, promptly relocate back into view
          if (!this.isLeafComfortablyVisible(leaf) && f.migrateTimer > 1.5) {
            f.migrateTimer = 1.5;
          }

          // Check if lily pad was strongly disturbed by ripples or displacement
          const velMag = Math.hypot(leaf.pushVel.x, leaf.pushVel.y);
          if (velMag > 2.0 || leaf.displacement > 2.4) {
            this.triggerScareDive(ripples);
            return;
          }
        }
      }

      // Check for dragonflies nearby to catch with tongue (and subtly turn to track close ones)
      if (f.gulpTimer <= 0) {
        const catchDist = 34.0;
        const trackDist = 64.0;
        let closestDf: Dragonfly | null = null;
        let minD = catchDist;
        let trackDf: Dragonfly | null = null;
        let minTrackD = trackDist;

        for (let i = 0; i < this.dragonflies.length; i++) {
          const df = this.dragonflies[i];
          if (df.caught) continue;
          const d = Math.hypot(df.x - f.x, df.y - f.y);
          if (d < minD) {
            minD = d;
            closestDf = df;
          }
          if (d < minTrackD) {
            minTrackD = d;
            trackDf = df;
          }
        }

        if (closestDf) {
          f.state = "tongue_strike";
          f.targetDragonfly = closestDf;
          closestDf.caught = true;
          f.tongueTarget = vec(closestDf.x, closestDf.y);
          f.tongueTimer = 0;
          f.facingAngle = Math.atan2(closestDf.y - f.y, closestDf.x - f.x);
          this.frogIsBlinking = false;
          this.redrawFrog();
          return;
        } else if (trackDf) {
          // Gently pivot head to watch a dragonfly hovering nearby
          const desiredAngle = Math.atan2(trackDf.y - f.y, trackDf.x - f.x);
          let diff = desiredAngle - f.facingAngle;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          f.facingAngle += diff * Math.min(1.0, dt * 4.5);
        }
      }

      if (f.gulpTimer > 0) {
        const wasGulping = f.gulpTimer > 0;
        f.gulpTimer = Math.max(0, f.gulpTimer - dt);
        if (wasGulping && f.gulpTimer === 0) {
          this.redrawFrog();
        }
      }

      // 1. Cross-Bundle Relocation to on-screen visible lily pads
      f.migrateTimer -= dt;
      if (f.migrateTimer <= 0 && lotusLeaves && lotusLeaves.getLeafCount() > 1) {
        f.migrateTimer = 48.0 + Math.random() * 24.0;
        f.idleJumpTimer = 18.0 + Math.random() * 14.0;
        const chosenIdx = this.pickMigrationTargetLeaf(lotusLeaves, f.leafIndex, f.x, f.y);
        if (chosenIdx >= 0) {
          this.startMigrationToLeaf(lotusLeaves, chosenIdx);
          return;
        }
      }

      // 2. Idle Jump between adjacent lily pads (with fallback to wider hop / migration so frog never freezes)
      f.idleJumpTimer -= dt;
      if (f.idleJumpTimer <= 0 && lotusLeaves && lotusLeaves.getLeafCount() > 1) {
        f.idleJumpTimer = 18.0 + Math.random() * 14.0;
        let bestTargetIdx = this.pickHopTargetLeaf(lotusLeaves, f.leafIndex, f.x, f.y, 95.0);
        if (bestTargetIdx < 0) {
          bestTargetIdx = this.pickHopTargetLeaf(lotusLeaves, f.leafIndex, f.x, f.y, 145.0);
        }

        if (bestTargetIdx >= 0) {
          this.startHopToLeaf(lotusLeaves, bestTargetIdx, ripples);
        } else {
          const migrateIdx = this.pickMigrationTargetLeaf(lotusLeaves, f.leafIndex, f.x, f.y);
          if (migrateIdx >= 0) {
            this.startMigrationToLeaf(lotusLeaves, migrateIdx);
          }
        }
      }
    } else if (f.state === "jumping") {
      f.stateTimer += dt;
      const jumpDuration = 0.48;
      f.jumpProgress = clamp(f.stateTimer / jumpDuration, 0, 1);

      f.x = f.jumpStart.x + (f.jumpTarget.x - f.jumpStart.x) * f.jumpProgress;
      f.y = f.jumpStart.y + (f.jumpTarget.y - f.jumpStart.y) * f.jumpProgress;
      f.z = 4 * 14.0 * f.jumpProgress * (1 - f.jumpProgress);

      if (f.jumpProgress >= 1.0) {
        f.z = 0;
        f.state = "sitting";
        f.stateTimer = 0;
        this.redrawFrog();
        if (ripples) {
          this.ripplePosScratch.x = f.x;
          this.ripplePosScratch.y = f.y;
          ripples.trigger("mouth", this.ripplePosScratch);
        }
      }
    } else if (f.state === "tongue_strike") {
      f.tongueTimer += dt;
      const totalStrikeTime = 0.20;

      if (f.targetDragonfly) {
        if (f.tongueTimer < 0.09) {
          const p = f.tongueTimer / 0.09;
          f.tongueTarget = vec(
            f.x + (f.targetDragonfly.x - f.x) * p,
            f.y + (f.targetDragonfly.y - f.y) * p,
          );
        } else {
          const p = 1.0 - (f.tongueTimer - 0.09) / 0.11;
          f.targetDragonfly.x = f.x + (f.targetDragonfly.x - f.x) * Math.max(0, p);
          f.targetDragonfly.y = f.y + (f.targetDragonfly.y - f.y) * Math.max(0, p);
          f.tongueTarget = vec(f.targetDragonfly.x, f.targetDragonfly.y);
        }
      }

      if (f.tongueTimer >= totalStrikeTime) {
        if (f.targetDragonfly) {
          const idx = this.dragonflies.indexOf(f.targetDragonfly);
          if (idx >= 0) this.dragonflies.splice(idx, 1);
          f.targetDragonfly = null;
        }
        f.tongueTarget = null;
        f.state = "sitting";
        f.gulpTimer = 0.45;
        this.redrawFrog();
        if (ripples) {
          this.ripplePosScratch.x = f.x;
          this.ripplePosScratch.y = f.y;
          ripples.trigger("mouth", this.ripplePosScratch);
        }
      }
    } else if (f.state === "scared_dive") {
      f.stateTimer += dt;
      const diveDuration = 0.32;
      const p = clamp(f.stateTimer / diveDuration, 0, 1);

      f.x = f.jumpStart.x + (f.jumpTarget.x - f.jumpStart.x) * p;
      f.y = f.jumpStart.y + (f.jumpTarget.y - f.jumpStart.y) * p;
      f.z = 4 * 10.0 * p * (1 - p);

      if (p >= 1.0) {
        f.z = 0;
        f.state = "swimming";
        f.stateTimer = 0;
        this.redrawFrog();
        if (ripples) {
          this.ripplePosScratch.x = f.x;
          this.ripplePosScratch.y = f.y;
          ripples.trigger("touch", this.ripplePosScratch);
        }
      }
    } else if (f.state === "swimming") {
      f.stateTimer += dt;
      f.swimStrokeTimer += dt;

      const strokeFreq = 3.2;
      const strokePhase = (f.swimStrokeTimer * strokeFreq) % 1.0;
      const strokePower = Math.pow(Math.sin(strokePhase * Math.PI), 2.0);
      const swimSpeed = 22.0 + strokePower * 36.0;

      f.x += f.swimDir.x * swimSpeed * dt;
      f.y += f.swimDir.y * swimSpeed * dt;
      this.redrawFrog();

      if (strokePhase < 0.15 && strokePower > 0.8 && ripples) {
        this.ripplePosScratch.x = f.x;
        this.ripplePosScratch.y = f.y;
        ripples.trigger("mouth", this.ripplePosScratch);
      }

      const pad = 24.0;
      if (f.x < -pad || f.x > CANVAS_WIDTH + pad || f.y < -pad || f.y > CANVAS_HEIGHT + pad) {
        f.state = "despawned";
        f.respawnTimer = isNight ? 10.0 : (22.0 + Math.random() * 18.0);
        this.redrawFrog();
      }
    } else if (f.state === "migrating_dive") {
      f.stateTimer += dt;
      const diveDuration = 0.38;
      const p = clamp(f.stateTimer / diveDuration, 0, 1);

      f.x = f.jumpStart.x + (f.jumpTarget.x - f.jumpStart.x) * p;
      f.y = f.jumpStart.y + (f.jumpTarget.y - f.jumpStart.y) * p;
      f.z = 4 * 10.0 * p * (1 - p);

      if (p >= 1.0) {
        f.z = 0;
        f.state = "migrating_swim";
        f.stateTimer = 0;
        f.swimStrokeTimer = 0;
        this.redrawFrog();
        if (ripples) {
          this.ripplePosScratch.x = f.x;
          this.ripplePosScratch.y = f.y;
          ripples.trigger("mouth", this.ripplePosScratch);
        }
      }
    } else if (f.state === "migrating_swim") {
      f.stateTimer += dt;
      f.swimStrokeTimer += dt;

      let targetX = CANVAS_WIDTH * 0.5;
      let targetY = CANVAS_HEIGHT * 0.5;
      let targetRadius = 20.0;
      if (lotusLeaves && f.targetLeafIndex >= 0) {
        const destLeaf = lotusLeaves.getLeafState(f.targetLeafIndex);
        if (destLeaf) {
          const off = this.computePerchOffset(lotusLeaves, f.targetLeafIndex);
          this.perchOffsetX = off.x;
          this.perchOffsetY = off.y;
          targetX = destLeaf.center.x + off.x;
          targetY = destLeaf.center.y + off.y;
          targetRadius = destLeaf.radius;
        }
      }

      const toDestX = targetX - f.x;
      const toDestY = targetY - f.y;
      const distToCenter = Math.hypot(toDestX, toDestY);

      const goalX = distToCenter > 1.0 ? toDestX / distToCenter : 0;
      const goalY = distToCenter > 1.0 ? toDestY / distToCenter : 0;
      let dirX = goalX;
      let dirY = goalY;

      // Obstacle avoidance with tangential bypass so frog NEVER stalls in local minima
      if (lotusLeaves) {
        const count = lotusLeaves.getLeafCount();
        for (let i = 0; i < count; i++) {
          if (i === f.targetLeafIndex) continue;
          if (i === f.leafIndex && f.stateTimer < 0.6) continue;

          const obsLeaf = lotusLeaves.getLeafState(i);
          if (!obsLeaf) continue;

          const ox = f.x - obsLeaf.center.x;
          const oy = f.y - obsLeaf.center.y;
          const odist = Math.hypot(ox, oy);
          const safeRadius = obsLeaf.radius + 16.0;

          if (odist < safeRadius && odist > 0.01) {
            const nx = ox / odist;
            const ny = oy / odist;
            const pushFactor = (safeRadius - odist) / safeRadius;
            dirX += nx * pushFactor * 2.3;
            dirY += ny * pushFactor * 2.3;

            // Add consistent tangential slide when obstacle directly blocks goal vector
            const align = nx * goalX + ny * goalY;
            if (align < -0.2) {
              const cross = nx * goalY - ny * goalX;
              const side = cross >= 0 ? 1 : -1;
              dirX += -ny * side * pushFactor * 1.45;
              dirY += nx * side * pushFactor * 1.45;
            }
          }
        }
      }

      const totalLen = Math.hypot(dirX, dirY);
      if (totalLen > 0.01) {
        f.swimDir.x = dirX / totalLen;
        f.swimDir.y = dirY / totalLen;
        f.facingAngle = Math.atan2(f.swimDir.y, f.swimDir.x);
      }

      const strokeFreq = 2.4;
      const strokePhase = (f.swimStrokeTimer * strokeFreq) % 1.0;
      const strokePower = Math.pow(Math.sin(strokePhase * Math.PI), 2.0);
      const swimSpeed = 24.0 + strokePower * 30.0;

      f.x = clamp(f.x + f.swimDir.x * swimSpeed * dt, 8, CANVAS_WIDTH - 8);
      f.y = clamp(f.y + f.swimDir.y * swimSpeed * dt, 8, CANVAS_HEIGHT - 8);
      this.redrawFrog();

      if (strokePhase < 0.15 && strokePower > 0.8 && ripples) {
        this.ripplePosScratch.x = f.x;
        this.ripplePosScratch.y = f.y;
        ripples.trigger("mouth", this.ripplePosScratch);
      }

      if (distToCenter <= targetRadius + 6.0 || f.stateTimer > 22.0) {
        f.state = "migrating_land";
        f.stateTimer = 0;
        f.jumpStart.x = f.x;
        f.jumpStart.y = f.y;
        f.jumpTarget.x = targetX;
        f.jumpTarget.y = targetY;
        this.redrawFrog();
      }
    } else if (f.state === "migrating_land") {
      f.stateTimer += dt;
      const landDuration = 0.42;
      const p = clamp(f.stateTimer / landDuration, 0, 1);

      f.x = f.jumpStart.x + (f.jumpTarget.x - f.jumpStart.x) * p;
      f.y = f.jumpStart.y + (f.jumpTarget.y - f.jumpStart.y) * p;
      f.z = 4 * 12.0 * p * (1 - p);

      if (p >= 1.0) {
        f.z = 0;
        f.leafIndex = f.targetLeafIndex >= 0 ? f.targetLeafIndex : f.leafIndex;
        f.state = "sitting";
        f.stateTimer = 0;
        f.idleJumpTimer = 18.0 + Math.random() * 14.0;
        f.migrateTimer = 48.0 + Math.random() * 24.0;
        f.targetLeafIndex = -1;
        this.redrawFrog();
        if (ripples) {
          this.ripplePosScratch.x = f.x;
          this.ripplePosScratch.y = f.y;
          ripples.trigger("mouth", this.ripplePosScratch);
        }
      }
    }
  }

  /**
   * Initiate the scared dive off the lily pad.
   */
  public triggerScareDive(ripples?: RippleSystem | null): void {
    if (
      this.frog.state === "despawned" ||
      this.frog.state === "swimming" ||
      this.frog.state === "scared_dive"
    ) {
      return;
    }
    const f = this.frog;
    f.targetLeafIndex = -1;

    const distLeft = f.x;
    const distRight = CANVAS_WIDTH - f.x;
    const distTop = f.y;
    const distBottom = CANVAS_HEIGHT - f.y;
    const minDist = Math.min(distLeft, distRight, distTop, distBottom);

    let escapeDir = vec(0, 0);
    if (minDist === distLeft) escapeDir = vec(-1, (Math.random() - 0.5) * 0.4);
    else if (minDist === distRight) escapeDir = vec(1, (Math.random() - 0.5) * 0.4);
    else if (minDist === distTop) escapeDir = vec((Math.random() - 0.5) * 0.4, -1);
    else escapeDir = vec((Math.random() - 0.5) * 0.4, 1);
    escapeDir = normalize(escapeDir, vec(1, 0));

    f.swimDir = escapeDir;
    f.jumpStart.x = f.x;
    f.jumpStart.y = f.y;
    f.jumpTarget.x = f.x + escapeDir.x * 24.0;
    f.jumpTarget.y = f.y + escapeDir.y * 24.0;
    f.state = "scared_dive";
    f.stateTimer = 0;
    f.facingAngle = Math.atan2(escapeDir.y, escapeDir.x);
    this.redrawFrog();

    if (ripples) {
      this.ripplePosScratch.x = f.x;
      this.ripplePosScratch.y = f.y;
      ripples.trigger("mouth", this.ripplePosScratch);
    }
  }

  private pickDragonflyWaypoint(df: Dragonfly): void {
    const f = this.frog;
    const frogOnPad =
      f.state === "sitting" &&
      f.x >= 20 &&
      f.x <= CANVAS_WIDTH - 20 &&
      f.y >= 16 &&
      f.y <= CANVAS_HEIGHT - 16;

    // 45% chance to cruise near the frog's hunting neighborhood so natural predation happens visibly
    if (frogOnPad && Math.random() < 0.45) {
      const angle = Math.random() * Math.PI * 2;
      const dist = 16 + Math.random() * 32;
      df.targetX = clamp(f.x + Math.cos(angle) * dist, 28, CANVAS_WIDTH - 28);
      df.targetY = clamp(f.y + Math.sin(angle) * dist, 22, CANVAS_HEIGHT - 22);
      return;
    }

    df.targetX = 36 + Math.random() * Math.max(40, CANVAS_WIDTH - 72);
    df.targetY = 26 + Math.random() * Math.max(40, CANVAS_HEIGHT - 52);
  }

  private updateDragonflies(dt: number, time: number, isNight: boolean): void {
    if (isNight) {
      this.dragonflies.length = 0;
      this.dragonflySpawnTimer = 8.0;
      return;
    }

    this.dragonflySpawnTimer -= dt;
    if (this.dragonflySpawnTimer <= 0 && this.dragonflies.length < DRAGONFLY_MAX) {
      this.dragonflySpawnTimer = 22.0 + Math.random() * 20.0;
      this.spawnDragonfly();
    }

    for (let i = this.dragonflies.length - 1; i >= 0; i--) {
      const df = this.dragonflies[i];
      df.age += dt;

      if (df.caught) continue;

      df.wingPhase = (df.wingPhase + dt * 42.0) % (Math.PI * 2);

      if (df.age > df.maxAge) {
        // Ensure exit target is strictly outside despawn threshold (+/- 55) so it never stalls at edges
        df.hoverTimer = 0;
        if (df.targetX > -65 && df.targetX < CANVAS_WIDTH + 65) {
          df.targetX = df.x > CANVAS_WIDTH * 0.5 ? CANVAS_WIDTH + 90 : -90;
          df.targetY = clamp(df.y + (Math.random() - 0.5) * 60, 10, CANVAS_HEIGHT - 10);
        }
      }

      if (df.hoverTimer > 0) {
        df.hoverTimer -= dt;
        df.x += Math.sin(time * 3.5 + df.id) * 0.16;
        df.y += Math.cos(time * 3.1 + df.id) * 0.16;
      } else {
        const dx = df.targetX - df.x;
        const dy = df.targetY - df.y;
        const dist = Math.hypot(dx, dy);

        if (dist <= 6.0 && df.age <= df.maxAge) {
          df.hoverTimer = 0.65 + Math.random() * 1.35;
          this.pickDragonflyWaypoint(df);
        } else {
          const speed = 48.0 + Math.sin(df.id + time) * 12.0;
          const targetHeading = Math.atan2(dy, dx);
          let angleDiff = targetHeading - df.heading;
          while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
          while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
          df.heading += angleDiff * Math.min(1.0, dt * 8.0);

          df.vx = Math.cos(df.heading) * speed;
          df.vy = Math.sin(df.heading) * speed;
          df.x += df.vx * dt;
          df.y += df.vy * dt;
        }
      }

      if (
        df.age > df.maxAge &&
        (df.x < -55 || df.x > CANVAS_WIDTH + 55 || df.y < -55 || df.y > CANVAS_HEIGHT + 55)
      ) {
        this.dragonflies.splice(i, 1);
      }
    }
  }

  private spawnDragonfly(): void {
    const side = Math.floor(Math.random() * 4);
    let startX = 0;
    let startY = 0;
    if (side === 0) { startX = -20; startY = Math.random() * CANVAS_HEIGHT; }
    else if (side === 1) { startX = CANVAS_WIDTH + 20; startY = Math.random() * CANVAS_HEIGHT; }
    else if (side === 2) { startX = Math.random() * CANVAS_WIDTH; startY = -20; }
    else { startX = Math.random() * CANVAS_WIDTH; startY = CANVAS_HEIGHT + 20; }

    const colorIdx = Math.floor(Math.random() * 4) as 0 | 1 | 2 | 3;
    const df: Dragonfly = {
      id: this.nextDragonflyId++,
      x: startX,
      y: startY,
      z: 7.0 + Math.random() * 4.0,
      vx: 0,
      vy: 0,
      targetX: CANVAS_WIDTH * 0.5,
      targetY: CANVAS_HEIGHT * 0.5,
      hoverTimer: 0,
      colorIdx,
      heading: 0,
      wingPhase: Math.random() * Math.PI * 2,
      age: 0,
      maxAge: 24.0 + Math.random() * 18.0,
      caught: false,
    };
    this.pickDragonflyWaypoint(df);
    df.heading = Math.atan2(df.targetY - startY, df.targetX - startX);
    this.dragonflies.push(df);
  }

  private writeColorQuad(
    bufPos: Float32Array,
    bufCol: Float32Array,
    cursor: number,
    x0: number, y0: number,
    x1: number, y1: number,
    x2: number, y2: number,
    x3: number, y3: number,
    r: number, g: number, b: number, a: number,
    z: number,
  ): number {
    let p = cursor * 3;
    let c = cursor * 4;
    bufPos[p++] = x0; bufPos[p++] = y0; bufPos[p++] = z;
    bufPos[p++] = x1; bufPos[p++] = y1; bufPos[p++] = z;
    bufPos[p++] = x2; bufPos[p++] = y2; bufPos[p++] = z;
    bufPos[p++] = x0; bufPos[p++] = y0; bufPos[p++] = z;
    bufPos[p++] = x2; bufPos[p++] = y2; bufPos[p++] = z;
    bufPos[p++] = x3; bufPos[p++] = y3; bufPos[p++] = z;

    for (let i = 0; i < 6; i++) {
      bufCol[c++] = r;
      bufCol[c++] = g;
      bufCol[c++] = b;
      bufCol[c++] = a;
    }
    return cursor + 6;
  }

  private writeFireflyQuad(
    cursor: number,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    z: number,
    r: number,
    g: number,
    b: number,
    intensity: number,
    isReflection: number,
    phase: number,
  ): number {
    let p = cursor * 3;
    let u = cursor * 2;
    let c = cursor * 3;

    const x0 = cx - rx; const y0 = cy - ry;
    const x1 = cx + rx; const y1 = cy - ry;
    const x2 = cx + rx; const y2 = cy + ry;
    const x3 = cx - rx; const y3 = cy + ry;

    this.ffPositions[p++] = x0; this.ffPositions[p++] = y0; this.ffPositions[p++] = z;
    this.ffPositions[p++] = x1; this.ffPositions[p++] = y1; this.ffPositions[p++] = z;
    this.ffPositions[p++] = x2; this.ffPositions[p++] = y2; this.ffPositions[p++] = z;
    this.ffPositions[p++] = x0; this.ffPositions[p++] = y0; this.ffPositions[p++] = z;
    this.ffPositions[p++] = x2; this.ffPositions[p++] = y2; this.ffPositions[p++] = z;
    this.ffPositions[p++] = x3; this.ffPositions[p++] = y3; this.ffPositions[p++] = z;

    this.ffUvs[u++] = -1; this.ffUvs[u++] = -1;
    this.ffUvs[u++] = 1;  this.ffUvs[u++] = -1;
    this.ffUvs[u++] = 1;  this.ffUvs[u++] = 1;
    this.ffUvs[u++] = -1; this.ffUvs[u++] = -1;
    this.ffUvs[u++] = 1;  this.ffUvs[u++] = 1;
    this.ffUvs[u++] = -1; this.ffUvs[u++] = 1;

    for (let i = 0; i < 6; i++) {
      this.ffColors[c++] = r;
      this.ffColors[c++] = g;
      this.ffColors[c++] = b;
      this.ffIntensities[cursor + i] = intensity;
      this.ffIsReflections[cursor + i] = isReflection;
      this.ffPhases[cursor + i] = phase;
    }
    return cursor + 6;
  }

  private commitDragonflyGeometry(_time: number): void {
    let vertCursor = 0;
    let shadowVertCursor = 0;

    for (let i = 0; i < this.dragonflies.length; i++) {
      if (vertCursor + 12 > PondFaunaPass.MAX_DF_VERTS) break;
      const df = this.dragonflies[i];
      const col = DRAGONFLY_BODY_COLORS[df.colorIdx];

      const cosH = Math.cos(df.heading);
      const sinH = Math.sin(df.heading);
      const perpX = -sinH;
      const perpY = cosH;

      const headX = df.x + cosH * 4.5;
      const headY = df.y + sinH * 4.5;
      const tailX = df.x - cosH * 7.5;
      const tailY = df.y - sinH * 7.5;
      const bw = 1.2;
      const bwTail = bw * 0.55;

      const b0x = headX + perpX * bw; const b0y = headY + perpY * bw;
      const b1x = headX - perpX * bw; const b1y = headY - perpY * bw;
      const b2x = tailX - perpX * bwTail; const b2y = tailY - perpY * bwTail;
      const b3x = tailX + perpX * bwTail; const b3y = tailY + perpY * bwTail;

      vertCursor = this.writeColorQuad(
        this.dfPositions, this.dfColors, vertCursor,
        b0x, b0y, b1x, b1y, b2x, b2y, b3x, b3y,
        col.r, col.g, col.b, 0.95,
        0.12,
      );

      const wingSpan = 7.5;
      const wingFlap = Math.sin(df.wingPhase) * 0.85;
      const wPitchX = cosH * wingFlap * 1.5;
      const wPitchY = sinH * wingFlap * 1.5;

      vertCursor = this.writeColorQuad(
        this.dfPositions, this.dfColors, vertCursor,
        df.x + cosH * 2.0, df.y + sinH * 2.0,
        df.x - perpX * wingSpan - wPitchX, df.y - perpY * wingSpan - wPitchY,
        df.x - cosH * 2.0, df.y - sinH * 2.0,
        df.x + perpX * wingSpan + wPitchX, df.y + perpY * wingSpan + wPitchY,
        0.85, 0.95, 1.0, 0.65,
        0.14,
      );

      const shadowOffX = 2.4;
      const shadowOffY = 3.6;
      shadowVertCursor = this.writeColorQuad(
        this.dfShadowPositions, this.dfShadowColors, shadowVertCursor,
        b0x + shadowOffX, b0y + shadowOffY,
        b1x + shadowOffX, b1y + shadowOffY,
        b2x + shadowOffX, b2y + shadowOffY,
        b3x + shadowOffX, b3y + shadowOffY,
        0.02, 0.08, 0.10, 0.22,
        0.03,
      );
    }

    this.dfGeometry.setDrawRange(0, vertCursor);
    if (vertCursor > 0 || this.lastDfVertCursor !== 0) {
      this.lastDfVertCursor = vertCursor;
      if (vertCursor > 0) {
        this.dfPosAttr.clearUpdateRanges();
        this.dfPosAttr.addUpdateRange(0, vertCursor * 3);
        this.dfPosAttr.needsUpdate = true;
        this.dfColAttr.clearUpdateRanges();
        this.dfColAttr.addUpdateRange(0, vertCursor * 4);
        this.dfColAttr.needsUpdate = true;
      }
    }

    this.dfShadowGeometry.setDrawRange(0, shadowVertCursor);
    if (shadowVertCursor > 0 || this.lastDfShadowVertCursor !== 0) {
      this.lastDfShadowVertCursor = shadowVertCursor;
      if (shadowVertCursor > 0) {
        this.dfShadowPosAttr.clearUpdateRanges();
        this.dfShadowPosAttr.addUpdateRange(0, shadowVertCursor * 3);
        this.dfShadowPosAttr.needsUpdate = true;
        this.dfShadowColAttr.clearUpdateRanges();
        this.dfShadowColAttr.addUpdateRange(0, shadowVertCursor * 4);
        this.dfShadowColAttr.needsUpdate = true;
      }
    }
  }

  private commitTongueGeometry(): void {
    const f = this.frog;
    if (f.state !== "tongue_strike" || !f.tongueTarget) {
      this.tongueGeometry.setDrawRange(0, 0);
      return;
    }

    const mouthX = f.x + Math.cos(f.facingAngle) * 4.5;
    const mouthY = f.y + Math.sin(f.facingAngle) * 4.5;
    const targetX = f.tongueTarget.x;
    const targetY = f.tongueTarget.y;

    const dx = targetX - mouthX;
    const dy = targetY - mouthY;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist <= 0.5) {
      this.tongueGeometry.setDrawRange(0, 0);
      return;
    }

    const ux = dx / dist;
    const uy = dy / dist;
    const px = -uy;
    const py = ux;

    // Tapered pink shaft
    const baseW = 0.95;
    const tipW = 0.6;
    let cursor = this.writeColorQuad(
      this.tonguePositions, this.tongueColors, 0,
      mouthX + px * baseW, mouthY + py * baseW,
      mouthX - px * baseW, mouthY - py * baseW,
      targetX - px * tipW, targetY - py * tipW,
      targetX + px * tipW, targetY + py * tipW,
      0.96, 0.36, 0.48, 0.95,
      0.16,
    );

    // Rounded sticky tongue tip bulb
    const bulbR = 1.25;
    cursor = this.writeColorQuad(
      this.tonguePositions, this.tongueColors, cursor,
      targetX - bulbR, targetY - bulbR,
      targetX + bulbR, targetY - bulbR,
      targetX + bulbR, targetY + bulbR,
      targetX - bulbR, targetY + bulbR,
      1.0, 0.52, 0.62, 0.98,
      0.165,
    );

    this.tongueGeometry.setDrawRange(0, cursor);
    this.tonguePosAttr.needsUpdate = true;
    this.tongueColAttr.needsUpdate = true;
  }

  private updateFrogTransforms(time: number): void {
    const f = this.frog;
    const isVisible = f.state !== "despawned";
    this.frogMesh.visible = isVisible;

    if (!isVisible) {
      this.frogShadowMesh.visible = false;
      return;
    }

    const isSwimming = f.state === "swimming" || f.state === "migrating_swim";
    this.frogMesh.renderOrder = isSwimming ? 0 : 18;
    this.frogShadowMesh.visible = isVisible && !isSwimming;

    this.frogMesh.position.set(f.x, f.y - f.z, isSwimming ? -0.05 : 0.10);
    this.frogMesh.rotation.z = f.facingAngle - Math.PI * 0.5;

    if (isSwimming) {
      const strokePhase = (f.swimStrokeTimer * 2.4) % 1.0;
      const stretch = 1.0 + Math.sin(strokePhase * Math.PI) * 0.12;
      this.frogMesh.scale.set(1.0 / Math.sqrt(stretch), stretch, 1.0);
    } else if (f.state === "sitting") {
      // Gentle living breath cycle (subtle flank expansion + gulp puff)
      const breath = Math.sin(time * 2.3) * 0.025;
      const gulpBoost = f.gulpTimer > 0 ? Math.sin((f.gulpTimer / 0.45) * Math.PI) * 0.08 : 0;
      this.frogMesh.scale.set(1.0 + breath + gulpBoost, 1.0 - breath * 0.4 + gulpBoost * 0.5, 1.0);
      this.frogShadowMesh.position.set(f.x + 1.6, f.y + 2.4, 0.04);
      this.frogShadowMesh.rotation.z = f.facingAngle - Math.PI * 0.5;
      this.frogShadowMesh.scale.set(1.0 + breath, 1.0, 1.0);
    } else {
      const jumpStretch = 1.0 + Math.min(0.14, f.z * 0.01);
      this.frogMesh.scale.set(1.0 / Math.sqrt(jumpStretch), jumpStretch, 1.0);
      const shadowLift = 1.0 + f.z * 0.08;
      this.frogShadowMesh.position.set(f.x + 1.8 * shadowLift, f.y + 2.8 * shadowLift, 0.04);
      this.frogShadowMesh.rotation.z = f.facingAngle - Math.PI * 0.5;
      this.frogShadowMesh.scale.setScalar(1.0 - Math.min(0.42, f.z * 0.022));
    }
  }

  /**
   * Handcrafted 32x32 Japanese Green Tree Frog (Amagaeru) pixel art sprites
   * with dark moss silhouette contour, multi-tone botanical shading,
   * golden iris eyes with natural blink, and animated swimming kicks.
   */
  public redrawFrog(force = false): void {
    const f = this.frog;
    const isSwimming = f.state === "swimming" || f.state === "migrating_swim";
    const swimKickPhase = isSwimming
      ? ((f.swimStrokeTimer * (f.state === "swimming" ? 3.2 : 2.4)) % 1.0 < 0.45 ? 1 : 0)
      : 0;
    const poseKey =
      f.state === "despawned"
        ? "despawned"
        : f.state === "jumping" ||
            f.state === "scared_dive" ||
            f.state === "migrating_dive" ||
            f.state === "migrating_land"
          ? "jump"
          : isSwimming
            ? `swim_${swimKickPhase}`
            : `sit_${f.state === "tongue_strike" ? 1 : 0}_${this.frogIsBlinking ? 1 : 0}_${f.gulpTimer > 0 ? 1 : 0}`;

    if (!force && poseKey === this.lastFrogSpriteKey) return;
    this.lastFrogSpriteKey = poseKey;

    const ctx = this.frogCtx;
    ctx.clearRect(0, 0, FROG_SPRITE_SIZE, FROG_SPRITE_SIZE);

    if (f.state === "despawned") {
      this.frogTexture.needsUpdate = true;
      return;
    }

    const px = (x: number, y: number, color: string): void => {
      ctx.fillStyle = color;
      ctx.fillRect(Math.floor(x), Math.floor(y), 1, 1);
    };
    const rect = (x: number, y: number, w: number, h: number, color: string): void => {
      ctx.fillStyle = color;
      ctx.fillRect(Math.floor(x), Math.floor(y), Math.floor(w), Math.floor(h));
    };

    // Rich Japanese Amagaeru Tree Frog Palette
    const C_OUTLINE = "#10351f";    // Deep forest contour
    const C_SHADOW = "#1b6b38";     // Shaded jade flank
    const C_BODY = "#34b857";       // Lush meadow green
    const C_LIGHT = "#6ee075";      // Sunlit dorsal ridge
    const C_STRIPE = "#bef264";     // Delicate chartreuse back highlight
    const C_SPOT = "#165930";       // Organic mossy dorsal flecks
    const C_FOOT = "#4ade80";       // Webbed toe pads
    const C_BELLY = "#fef3c7";      // Warm cream chin/throat
    const C_CHEEK = "#f9a8d4";      // Subtle rosy blush pixel
    const C_EYE_GOLD = "#fbbf24";   // Warm amber-gold iris
    const C_EYE_PUPIL = "#0b1220";  // Deep obsidian pupil
    const C_EYE_GLINT = "#ffffff";  // Crisp specular glint
    const C_LID = "#228b44";        // Closed eyelid green
    const C_MOUTH = "#e11d48";      // Open tongue cavity

    const drawEyes = (yBase: number, xLeft: number, xRight: number, blinking: boolean): void => {
      // Left eye socket
      rect(xLeft, yBase, 4, 4, C_OUTLINE);
      if (blinking) {
        rect(xLeft + 1, yBase + 1, 2, 2, C_LID);
        rect(xLeft + 1, yBase + 2, 2, 1, C_OUTLINE);
      } else {
        rect(xLeft + 1, yBase + 1, 2, 2, C_EYE_GOLD);
        px(xLeft + 2, yBase + 1, C_EYE_PUPIL);
        px(xLeft + 1, yBase + 1, C_EYE_GLINT);
      }
      // Right eye socket
      rect(xRight, yBase, 4, 4, C_OUTLINE);
      if (blinking) {
        rect(xRight + 1, yBase + 1, 2, 2, C_LID);
        rect(xRight + 1, yBase + 2, 2, 1, C_OUTLINE);
      } else {
        rect(xRight + 1, yBase + 1, 2, 2, C_EYE_GOLD);
        px(xRight + 1, yBase + 1, C_EYE_PUPIL);
        px(xRight + 2, yBase + 1, C_EYE_GLINT);
      }
    };

    if (poseKey === "jump") {
      // JUMPING POSE: Streamlined leaping body with outstretched webbed hind legs
      // Extended back legs + webbed toes
      rect(7, 21, 5, 7, C_OUTLINE);
      rect(8, 22, 3, 5, C_BODY);
      px(8, 23, C_LIGHT);
      rect(5, 27, 4, 2, C_OUTLINE);
      px(6, 27, C_FOOT); px(8, 28, C_FOOT);

      rect(20, 21, 5, 7, C_OUTLINE);
      rect(21, 22, 3, 5, C_BODY);
      px(23, 23, C_LIGHT);
      rect(23, 27, 4, 2, C_OUTLINE);
      px(25, 27, C_FOOT); px(23, 28, C_FOOT);

      // Front arms reaching gracefully forward
      rect(7, 7, 4, 6, C_OUTLINE);
      rect(8, 8, 2, 4, C_BODY);
      px(7, 6, C_FOOT); px(9, 6, C_FOOT);

      rect(21, 7, 4, 6, C_OUTLINE);
      rect(22, 8, 2, 4, C_BODY);
      px(22, 6, C_FOOT); px(24, 6, C_FOOT);

      // Aerodynamic torso with dark moss contour
      rect(10, 9, 12, 14, C_OUTLINE);
      rect(11, 10, 10, 12, C_SHADOW);
      rect(12, 10, 8, 11, C_BODY);
      rect(13, 11, 6, 8, C_LIGHT);
      rect(15, 12, 2, 6, C_STRIPE);
      px(13, 14, C_SPOT); px(18, 15, C_SPOT); px(14, 18, C_SPOT);

      // Head & rounded snout
      rect(11, 5, 10, 6, C_OUTLINE);
      rect(12, 6, 8, 4, C_BODY);
      rect(13, 6, 6, 2, C_LIGHT);
      rect(14, 5, 4, 1, C_BELLY);
      drawEyes(4, 9, 19, false);
    } else if (isSwimming) {
      // SWIMMING POSE: Graceful 2-frame breaststroke kick
      if (swimKickPhase === 1) {
        // Power kick: splayed extended webbed legs
        rect(4, 20, 7, 5, C_OUTLINE);
        rect(5, 21, 5, 3, C_BODY);
        px(3, 23, C_FOOT); px(4, 25, C_FOOT); px(6, 25, C_FOOT);

        rect(21, 20, 7, 5, C_OUTLINE);
        rect(22, 21, 5, 3, C_BODY);
        px(28, 23, C_FOOT); px(27, 25, C_FOOT); px(25, 25, C_FOOT);
      } else {
        // Glide / tuck: hind legs drawn neatly beside flanks
        rect(6, 17, 5, 6, C_OUTLINE);
        rect(7, 18, 3, 4, C_BODY);
        px(6, 22, C_FOOT);

        rect(21, 17, 5, 6, C_OUTLINE);
        rect(22, 18, 3, 4, C_BODY);
        px(25, 22, C_FOOT);
      }

      // Paddling front limbs
      rect(7, 10, 4, 4, C_OUTLINE);
      rect(8, 11, 2, 2, C_BODY);
      rect(21, 10, 4, 4, C_OUTLINE);
      rect(22, 11, 2, 2, C_BODY);

      // Oval streamlined torso
      rect(10, 10, 12, 12, C_OUTLINE);
      rect(11, 11, 10, 10, C_SHADOW);
      rect(12, 11, 8, 9, C_BODY);
      rect(13, 12, 6, 6, C_LIGHT);
      rect(15, 13, 2, 4, C_STRIPE);
      px(13, 15, C_SPOT); px(18, 15, C_SPOT);

      // Head peeking above water line
      rect(11, 6, 10, 6, C_OUTLINE);
      rect(12, 7, 8, 4, C_BODY);
      rect(14, 7, 4, 2, C_LIGHT);
      drawEyes(5, 9, 19, false);
    } else {
      // SITTING / IDLE POSE: Cute plump rounded Japanese tree frog on lily pad
      const gulping = f.gulpTimer > 0;

      // 1. Folded muscular hind thighs tucked snugly on both sides
      rect(5, 16, 6, 9, C_OUTLINE);
      rect(6, 17, 4, 7, C_SHADOW);
      rect(6, 17, 3, 5, C_BODY);
      px(7, 18, C_LIGHT);
      // Left webbed foot peeking forward
      rect(4, 23, 5, 3, C_OUTLINE);
      rect(5, 24, 3, 1, C_FOOT);
      px(4, 24, C_FOOT);

      rect(21, 16, 6, 9, C_OUTLINE);
      rect(22, 17, 4, 7, C_SHADOW);
      rect(23, 17, 3, 5, C_BODY);
      px(24, 18, C_LIGHT);
      // Right webbed foot
      rect(23, 23, 5, 3, C_OUTLINE);
      rect(24, 24, 3, 1, C_FOOT);
      px(27, 24, C_FOOT);

      // 2. Plump rounded torso with layered botanical shading
      rect(9, 12, 14, 13, C_OUTLINE);
      rect(10, 11, 12, 14, C_OUTLINE);
      rect(10, 13, 12, 11, C_SHADOW);
      rect(11, 12, 10, 11, C_BODY);
      rect(12, 13, 8, 8, C_LIGHT);
      rect(14, 14, 4, 6, C_STRIPE);
      // Warm cream under-rump edge
      rect(13, 22, 6, 2, C_BELLY);

      // Subtle symmetrical mossy back markings
      px(12, 15, C_SPOT); px(19, 15, C_SPOT);
      px(13, 18, C_SPOT); px(18, 18, C_SPOT);
      px(15, 20, C_SPOT); px(16, 20, C_SPOT);

      // 3. Cute front hands resting neatly ahead of torso
      rect(7, 13, 4, 5, C_OUTLINE);
      rect(8, 14, 2, 3, C_BODY);
      px(7, 12, C_FOOT); px(9, 12, C_FOOT);

      rect(21, 13, 4, 5, C_OUTLINE);
      rect(22, 14, 2, 3, C_BODY);
      px(22, 12, C_FOOT); px(24, 12, C_FOOT);

      // 4. Rounded Head & Expressive Snout (puffs cheeks gently during gulp!)
      const headX = gulping ? 9 : 10;
      const headW = gulping ? 14 : 12;
      rect(headX, 7, headW, 7, C_OUTLINE);
      rect(headX + 1, 8, headW - 2, 5, C_BODY);
      rect(12, 8, 8, 3, C_LIGHT);
      // Cream throat/lip glint
      rect(13, 7, 6, 1, C_BELLY);
      // Subtle rosy cheek accent
      px(headX + 1, 11, C_CHEEK);
      px(headX + headW - 2, 11, C_CHEEK);

      if (f.state === "tongue_strike") {
        rect(13, 6, 6, 3, C_OUTLINE);
        rect(14, 7, 4, 2, C_MOUTH);
      }

      // 5. Expressive raised golden eyes (blinking periodically)
      drawEyes(5, 9, 19, this.frogIsBlinking && f.state !== "tongue_strike");
    }

    this.frogTexture.needsUpdate = true;
  }

  private updateFireflies(dt: number, time: number, isNight: boolean): void {
    if (!isNight) {
      this.ffMesh.visible = false;
      return;
    }
    this.ffMesh.visible = true;
    this.ffMaterial.uniforms.uTime.value = time;

    const marginX = 32;
    const marginY = 24;
    const maxSpeed = 14.0;
    const minSpeed = 4.5;

    for (let i = 0; i < this.fireflies.length; i++) {
      const ff = this.fireflies[i];
      ff.flashPhase = (ff.flashPhase + dt * ff.flashFrequency) % (Math.PI * 2);
      ff.altitudePhase = (ff.altitudePhase + dt * (1.3 + (ff.id % 3) * 0.25)) % (Math.PI * 2);

      // Smooth multi-harmonic wandering steering (organic lazy curves)
      const wanderTorque =
        Math.sin(time * 0.72 + ff.id * 2.31) * 1.15 +
        Math.cos(time * 0.41 + ff.id * 4.17) * 0.65;
      ff.driftAngle += wanderTorque * dt;

      const targetSpeed = 8.5 + Math.sin(time * 0.95 + ff.id * 1.7) * 3.2;
      let ax = (Math.cos(ff.driftAngle) * targetSpeed - ff.vx) * 1.8;
      let ay = (Math.sin(ff.driftAngle) * targetSpeed - ff.vy) * 1.8;

      // Soft inward restoring force prevents edge trapping or abrupt wall bounces
      if (ff.x < marginX) {
        ax += (marginX - ff.x) * 2.6;
      } else if (ff.x > CANVAS_WIDTH - marginX) {
        ax -= (ff.x - (CANVAS_WIDTH - marginX)) * 2.6;
      }
      if (ff.y < marginY) {
        ay += (marginY - ff.y) * 2.6;
      } else if (ff.y > CANVAS_HEIGHT - marginY) {
        ay -= (ff.y - (CANVAS_HEIGHT - marginY)) * 2.6;
      }

      ff.vx += ax * dt;
      ff.vy += ay * dt;

      const speed = Math.hypot(ff.vx, ff.vy);
      if (speed > maxSpeed) {
        const s = maxSpeed / speed;
        ff.vx *= s;
        ff.vy *= s;
      } else if (speed < minSpeed && speed > 0.001) {
        const s = minSpeed / speed;
        ff.vx *= s;
        ff.vy *= s;
      }
      ff.driftAngle = Math.atan2(ff.vy, ff.vx);

      ff.x = clamp(ff.x + ff.vx * dt, 10, CANVAS_WIDTH - 10);
      ff.y = clamp(ff.y + ff.vy * dt, 10, CANVAS_HEIGHT - 10);
    }
  }

  private commitFireflyGeometry(time: number, isNight: boolean): void {
    if (!isNight) {
      if (this.lastFfVertCursor !== 0) {
        this.ffGeometry.setDrawRange(0, 0);
        this.lastFfVertCursor = 0;
      }
      return;
    }

    let cursor = 0;
    for (let i = 0; i < this.fireflies.length; i++) {
      if (cursor + 12 > PondFaunaPass.MAX_FF_VERTS) break;
      const ff = this.fireflies[i];

      const flash = evaluateFireflyFlash(ff.flashPhase);
      const ember = 0.14 + 0.06 * Math.sin(time * 1.8 + ff.id * 1.9);
      const brightness = clamp(ember + flash * 0.86, 0, 1);

      // Gentle vertical bobbing height above the pond surface
      const bobY = Math.sin(ff.altitudePhase) * 2.6;
      const orbRadius = ff.haloRadius * (1.85 + flash * 0.55);

      // 1. Soft water-surface reflection shimmer directly below the firefly
      const reflRx = orbRadius * 1.15;
      const reflRy = orbRadius * 0.58;
      cursor = this.writeFireflyQuad(
        cursor,
        ff.x,
        ff.y + 5.2 + bobY * 0.55,
        reflRx,
        reflRy,
        0.13,
        ff.color.r,
        ff.color.g,
        ff.color.b,
        brightness,
        1.0,
        ff.flashPhase,
      );

      // 2. Main soft radial bioluminescent orb
      cursor = this.writeFireflyQuad(
        cursor,
        ff.x,
        ff.y - bobY,
        orbRadius,
        orbRadius,
        0.16,
        ff.color.r,
        ff.color.g,
        ff.color.b,
        brightness,
        0.0,
        ff.flashPhase,
      );
    }

    this.lastFfVertCursor = cursor;
    this.ffPosAttr.clearUpdateRanges();
    this.ffPosAttr.addUpdateRange(0, cursor * 3);
    this.ffPosAttr.needsUpdate = true;

    this.ffUvAttr.clearUpdateRanges();
    this.ffUvAttr.addUpdateRange(0, cursor * 2);
    this.ffUvAttr.needsUpdate = true;

    this.ffColAttr.clearUpdateRanges();
    this.ffColAttr.addUpdateRange(0, cursor * 3);
    this.ffColAttr.needsUpdate = true;

    this.ffIntensityAttr.clearUpdateRanges();
    this.ffIntensityAttr.addUpdateRange(0, cursor);
    this.ffIntensityAttr.needsUpdate = true;

    this.ffIsReflAttr.clearUpdateRanges();
    this.ffIsReflAttr.addUpdateRange(0, cursor);
    this.ffIsReflAttr.needsUpdate = true;

    this.ffPhaseAttr.clearUpdateRanges();
    this.ffPhaseAttr.addUpdateRange(0, cursor);
    this.ffPhaseAttr.needsUpdate = true;

    this.ffGeometry.setDrawRange(0, cursor);
  }

  public getDragonflies(): readonly Dragonfly[] {
    return this.dragonflies;
  }

  public getFireflies(): readonly Firefly[] {
    return this.fireflies;
  }

  public dispose(): void {
    this.frogMesh.geometry.dispose();
    (this.frogMesh.material as THREE.Material).dispose();
    this.frogShadowMesh.geometry.dispose();
    (this.frogShadowMesh.material as THREE.Material).dispose();
    this.frogTexture.dispose();

    this.dfGeometry.dispose();
    (this.dfMesh.material as THREE.Material).dispose();
    this.dfShadowGeometry.dispose();
    (this.dfShadowMesh.material as THREE.Material).dispose();

    this.ffGeometry.dispose();
    this.ffMaterial.dispose();

    this.tongueGeometry.dispose();
    (this.tongueMesh.material as THREE.Material).dispose();
  }
}
