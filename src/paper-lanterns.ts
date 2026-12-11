import * as THREE from "three";
import { CANVAS_HEIGHT, CANVAS_WIDTH, MAX_RIPPLES, SPINE_NODES } from "./config";
import { clamp, type Vec2, vec } from "./math";
import { FishMutation } from "./mutations";
import type { LotusLeavesPass } from "./lotus-leaves";
import type { PixelBoat } from "./pixel-boat";
import { BOAT_BASE_HEIGHT, BOAT_BASE_WIDTH } from "./pixel-boat";
import type { PondClock } from "./pond-clock";
import type { PondFaunaPass } from "./pond-fauna";
import type { RippleSystem } from "./ripple-system";
import type { School } from "./school";
import type { WeatherPresetId } from "./weather";

export type LanternMode = "auto" | "always" | "off";

export interface LanternObstacles {
  lotusLeaves?: LotusLeavesPass | null;
  boat?: PixelBoat | null;
  school?: School | null;
  pondClock?: PondClock | null;
  pondFauna?: PondFaunaPass | null;
}

export interface FloatingLantern {
  active: boolean;
  isUserSpawned: boolean;
  retiring: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  opacity: number;
  seed: number;
  bobPhase: number;
  scale: number;
  wakeCooldown: number;
}

const MAX_LANTERNS = 7; // Up to 5 ambient lanterns + 2 user-released buffer slots
const LANTERN_SPRITE_SIZE = 28;
const LANTERN_WORLD_SIZE = 19;
// Physical hitbox radius of the cedar raft & eaves in pond units at scale = 1
export const LANTERN_HITBOX_RADIUS = 8.0;

const lanternGlowVertexShader = /* glsl */ `
  attribute vec2 aUv;
  attribute float aIntensity;
  attribute float aSeed;

  varying vec2 vUv;
  varying float vIntensity;
  varying float vSeed;

  void main() {
    vUv = aUv;
    vIntensity = aIntensity;
    vSeed = aSeed;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const lanternGlowFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;

  varying vec2 vUv;
  varying float vIntensity;
  varying float vSeed;

  void main() {
    if (vIntensity <= 0.002) discard;
    float r = length(vUv);
    if (r >= 1.0) discard;

    // Gentle rippling water shimmer beneath the floating Toro Nagashi lantern
    float shimmer = 0.84 + 0.16 * sin(vUv.y * 13.0 - uTime * 2.6 + vSeed * 5.0);
    float r2 = vUv.x * vUv.x * 1.15 + vUv.y * vUv.y * 1.65;
    float edgeMask = smoothstep(1.0, 0.18, r);
    float core = exp(-r2 * 6.5);
    float pool = exp(-r2 * 2.0) * edgeMask;

    float alpha = (core * 0.55 + pool * 0.36) * shimmer * vIntensity;
    if (alpha <= 0.002) discard;

    vec3 outerAmber = vec3(1.0, 0.54, 0.16);
    vec3 innerGold = vec3(1.0, 0.88, 0.52);
    vec3 color = mix(outerAmber, innerGold, clamp(core * 1.2, 0.0, 1.0));
    gl_FragColor = vec4(color * alpha, alpha);
  }
`;

function createLanternCanvas(size: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.imageSmoothingEnabled = false;
      return { canvas, ctx };
    }
  }
  const mockCtx = {
    clearRect: () => {},
    fillRect: () => {},
    fillStyle: "#000",
    imageSmoothingEnabled: false,
  } as unknown as CanvasRenderingContext2D;
  const mockCanvas = {
    width: size,
    height: size,
    getContext: () => mockCtx,
  } as unknown as HTMLCanvasElement;
  return { canvas: mockCanvas, ctx: mockCtx };
}

/**
 * Handcrafted Toro Nagashi floating Japanese paper lanterns with warm glowing
 * washi walls, dark cedar raft base, additive shimmering water reflections,
 * and solid physical collision avoidance against lotus leaves, boat, ice blocks,
 * floating clock, swimming frog, and other lanterns.
 */
export class PaperLanternsPass {
  public readonly group = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  private mode: LanternMode = "auto";
  private targetAmbientCount = 2;

  private readonly lanterns: FloatingLantern[] = Array.from({ length: MAX_LANTERNS }, (_, i) => ({
    active: false,
    isUserSpawned: false,
    retiring: false,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    age: 0,
    opacity: 0,
    seed: i * 1.73 + 0.5,
    bobPhase: i * 1.37,
    scale: 1.0,
    wakeCooldown: 0,
  }));

  private readonly spriteTexture: THREE.CanvasTexture;
  private readonly spriteGeometry: THREE.PlaneGeometry;
  private readonly spriteMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly spriteMeshes: THREE.Mesh[] = [];
  private readonly shadowMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly shadowMeshes: THREE.Mesh[] = [];

  // Shared additive water glow layer for all lanterns (1 draw call)
  private readonly glowPositions = new Float32Array(MAX_LANTERNS * 6 * 3);
  private readonly glowUvs = new Float32Array(MAX_LANTERNS * 6 * 2);
  private readonly glowIntensities = new Float32Array(MAX_LANTERNS * 6);
  private readonly glowSeeds = new Float32Array(MAX_LANTERNS * 6);
  private readonly glowGeometry = new THREE.BufferGeometry();
  private readonly glowPosAttr: THREE.BufferAttribute;
  private readonly glowUvAttr: THREE.BufferAttribute;
  private readonly glowIntensityAttr: THREE.BufferAttribute;
  private readonly glowSeedAttr: THREE.BufferAttribute;
  private readonly glowMaterial: THREE.ShaderMaterial;
  private readonly glowMesh: THREE.Mesh;
  private lastGlowCursor = -1;

  // Pre-allocated ripple scratch arrays (zero per-frame GC)
  private readonly rippleX = new Float64Array(MAX_RIPPLES);
  private readonly rippleY = new Float64Array(MAX_RIPPLES);
  private readonly rippleR = new Float64Array(MAX_RIPPLES);
  private readonly rippleS = new Float64Array(MAX_RIPPLES);
  private readonly scratchPos: Vec2 = vec(0, 0);

  public constructor() {
    const { canvas, ctx } = createLanternCanvas(LANTERN_SPRITE_SIZE);
    this.drawLanternSprite(ctx);

    this.spriteTexture = new THREE.CanvasTexture(canvas);
    this.spriteTexture.magFilter = THREE.NearestFilter;
    this.spriteTexture.minFilter = THREE.NearestFilter;
    this.spriteTexture.generateMipmaps = false;

    this.spriteGeometry = new THREE.PlaneGeometry(LANTERN_WORLD_SIZE, LANTERN_WORLD_SIZE);

    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.spriteTexture,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(this.spriteGeometry, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = 19;
      this.group.add(mesh);
      this.spriteMaterials.push(mat);
      this.spriteMeshes.push(mesh);

      const shMat = new THREE.MeshBasicMaterial({
        map: this.spriteTexture,
        color: 0x091318,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      const shMesh = new THREE.Mesh(this.spriteGeometry, shMat);
      shMesh.frustumCulled = false;
      shMesh.visible = false;
      shMesh.renderOrder = 5;
      this.shadowGroup.add(shMesh);
      this.shadowMaterials.push(shMat);
      this.shadowMeshes.push(shMesh);
    }

    this.glowPosAttr = new THREE.BufferAttribute(this.glowPositions, 3);
    this.glowUvAttr = new THREE.BufferAttribute(this.glowUvs, 2);
    this.glowIntensityAttr = new THREE.BufferAttribute(this.glowIntensities, 1);
    this.glowSeedAttr = new THREE.BufferAttribute(this.glowSeeds, 1);
    this.glowPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.glowUvAttr.setUsage(THREE.DynamicDrawUsage);
    this.glowIntensityAttr.setUsage(THREE.DynamicDrawUsage);
    this.glowSeedAttr.setUsage(THREE.DynamicDrawUsage);

    this.glowGeometry.setAttribute("position", this.glowPosAttr);
    this.glowGeometry.setAttribute("aUv", this.glowUvAttr);
    this.glowGeometry.setAttribute("aIntensity", this.glowIntensityAttr);
    this.glowGeometry.setAttribute("aSeed", this.glowSeedAttr);

    this.glowMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: lanternGlowVertexShader,
      fragmentShader: lanternGlowFragmentShader,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.glowMesh = new THREE.Mesh(this.glowGeometry, this.glowMaterial);
    this.glowMesh.frustumCulled = false;
    this.glowMesh.renderOrder = 17;
    this.group.add(this.glowMesh);
  }

  public setMode(mode: LanternMode): void {
    this.mode = mode;
    if (mode === "off") {
      for (let i = 0; i < MAX_LANTERNS; i += 1) {
        if (this.lanterns[i].active) {
          this.lanterns[i].retiring = true;
        }
      }
    }
  }

  public getMode(): LanternMode {
    return this.mode;
  }

  public setTargetCount(count: number): void {
    this.targetAmbientCount = clamp(Math.round(count), 1, 5);
  }

  public getTargetCount(): number {
    return this.targetAmbientCount;
  }

  public getActiveCount(): number {
    let n = 0;
    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      if (this.lanterns[i].active && !this.lanterns[i].retiring) n += 1;
    }
    return n;
  }

  public getLanterns(): readonly FloatingLantern[] {
    return this.lanterns;
  }

  public resize(widthScale: number, heightScale: number): void {
    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      const l = this.lanterns[i];
      if (!l.active) continue;
      l.x *= widthScale;
      l.y *= heightScale;
    }
  }

  /**
   * Releases a floating Toro Nagashi paper lantern at the user's pointer position,
   * automatically sliding it clear of any lily pad, boat, or other obstacle hitbox.
   */
  public spawnLanternAt(
    pos: Vec2,
    ripples?: RippleSystem | null,
    obstacles?: LanternObstacles | null,
  ): boolean {
    if (this.mode === "off") return false;

    let slot = -1;
    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      if (!this.lanterns[i].active) {
        slot = i;
        break;
      }
    }
    if (slot < 0) {
      let oldestAge = -1;
      for (let i = 0; i < MAX_LANTERNS; i += 1) {
        if (this.lanterns[i].age > oldestAge) {
          oldestAge = this.lanterns[i].age;
          slot = i;
        }
      }
    }
    if (slot < 0) return false;

    const l = this.lanterns[slot];
    l.active = true;
    l.isUserSpawned = true;
    l.retiring = false;
    l.x = clamp(pos.x, 18, CANVAS_WIDTH - 18);
    l.y = clamp(pos.y, 18, CANVAS_HEIGHT - 18);
    l.vx = 4.5 + Math.random() * 2.5;
    l.vy = (Math.random() - 0.5) * 1.8;
    l.age = 0;
    l.opacity = 0.05;
    l.bobPhase = Math.random() * Math.PI * 2;
    l.scale = 0.94 + Math.random() * 0.14;
    l.wakeCooldown = 0.6;

    if (obstacles) {
      for (let pass = 0; pass < 4; pass += 1) {
        this.resolvePairwiseLanterns();
        this.resolveStaticHitboxes(l, obstacles);
      }
    }

    if (ripples) {
      this.scratchPos.x = l.x;
      this.scratchPos.y = l.y;
      ripples.trigger("mouth", this.scratchPos, 0.8);
    }
    return true;
  }

  private isPositionClear(
    x: number,
    y: number,
    lanternRadius: number,
    ignoreSlot: number,
    obstacles?: LanternObstacles | null,
  ): boolean {
    if (obstacles?.lotusLeaves) {
      const leafCount = obstacles.lotusLeaves.getLeafCount();
      for (let i = 0; i < leafCount; i += 1) {
        const leaf = obstacles.lotusLeaves.getLeafState(i);
        if (!leaf) continue;
        const minDist = leaf.radius * 1.07 + lanternRadius + 3.0;
        const dx = x - leaf.center.x;
        const dy = y - leaf.center.y;
        if (dx * dx + dy * dy < minDist * minDist) return false;
      }
    }

    if (obstacles?.boat && obstacles.boat.options.scale > 0.001 && obstacles.boat.group.visible) {
      const s = obstacles.boat.options.scale;
      const halfLen = BOAT_BASE_WIDTH * 0.24 * s;
      const capR = BOAT_BASE_HEIGHT * 0.36 * s + lanternRadius + 3.5;
      const bx = obstacles.boat.options.position.x;
      const by = obstacles.boat.options.position.y;
      const clampedX = clamp(x - bx, -halfLen, halfLen);
      const dx = x - (bx + clampedX);
      const dy = y - by;
      if (dx * dx + dy * dy < capR * capR) return false;
    }

    if (
      obstacles?.pondClock &&
      obstacles.pondClock.options.enabled &&
      obstacles.pondClock.options.mode === "floating"
    ) {
      const cx = obstacles.pondClock.mesh.position.x;
      const cy = obstacles.pondClock.mesh.position.y;
      const padX = 64 + lanternRadius + 3.5;
      const padY = 26 + lanternRadius + 3.5;
      if (Math.abs(x - cx) < padX && Math.abs(y - cy) < padY) return false;
    }

    if (obstacles?.school) {
      const school = obstacles.school;
      const fishList = school.fish;
      const checkFrozen = (idx: number): boolean => {
        const fish = fishList[idx];
        if (!fish || fish.mutation !== FishMutation.Frozen) return false;
        const tail = fish.spine[SPINE_NODES - 1];
        const iceX = (fish.position.x + tail.x) * 0.5;
        const iceY = (fish.position.y + tail.y) * 0.5;
        const minDist = Math.max(16.0, fish.bodyLength * 0.48) + lanternRadius + 3.0;
        const dx = x - iceX;
        const dy = y - iceY;
        return dx * dx + dy * dy < minDist * minDist;
      };
      for (let i = 0; i < school.count; i += 1) {
        if (checkFrozen(i)) return false;
      }
      for (let v = 0; v < school.visitorIndices.length; v += 1) {
        if (school.visitorActive[v] && checkFrozen(school.visitorIndices[v])) return false;
      }
    }

    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      if (i === ignoreSlot) continue;
      const other = this.lanterns[i];
      if (!other.active) continue;
      const minDist = (other.scale * LANTERN_HITBOX_RADIUS) + lanternRadius + 6.0;
      const dx = x - other.x;
      const dy = y - other.y;
      if (dx * dx + dy * dy < minDist * minDist) return false;
    }

    return true;
  }

  private spawnAmbientLantern(
    slot: number,
    initialSpread: boolean,
    obstacles?: LanternObstacles | null,
  ): void {
    const l = this.lanterns[slot];
    l.active = true;
    l.isUserSpawned = false;
    l.retiring = false;
    l.scale = 0.92 + Math.random() * 0.16;
    const radius = LANTERN_HITBOX_RADIUS * l.scale;

    let spawnX = -16;
    const bankMinY = Math.max(66, CANVAS_HEIGHT * 0.25);
    const bankMaxY = Math.min(CANVAS_HEIGHT - 58, CANVAS_HEIGHT * 0.78);
    let spawnY = bankMinY + Math.random() * Math.max(30, bankMaxY - bankMinY);

    // Search for an unobstructed open-water lane before placing the lantern
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const candX = initialSpread
        ? 55 + Math.random() * Math.max(60, CANVAS_WIDTH - 110)
        : -16;
      const candY = initialSpread
        ? 34 + Math.random() * Math.max(50, CANVAS_HEIGHT - 68)
        : bankMinY + Math.random() * Math.max(30, bankMaxY - bankMinY);
      if (this.isPositionClear(candX, candY, radius, slot, obstacles)) {
        spawnX = candX;
        spawnY = candY;
        break;
      }
    }

    l.x = spawnX;
    l.y = spawnY;
    l.vx = 4.2 + Math.random() * 2.4;
    l.vy = (Math.random() - 0.5) * 1.4;
    l.age = 0;
    l.opacity = 0;
    l.bobPhase = Math.random() * Math.PI * 2;
    l.wakeCooldown = 0.8;

    if (obstacles) {
      for (let pass = 0; pass < 3; pass += 1) {
        this.resolvePairwiseLanterns();
        this.resolveStaticHitboxes(l, obstacles);
      }
      // Keep left-bank wraps smoothly off-edge instead of popping inside the viewport
      if (!initialSpread && l.x > -6) {
        l.x = -16;
      }
    }
  }

  /**
   * Applies smooth hydrodynamic tangential flow steering around a circular obstacle
   * so lanterns glide naturally around lily pads, boat, ice blocks, and peers without snagging.
   */
  private applyCircleAvoidance(
    l: FloatingLantern,
    obsX: number,
    obsY: number,
    obsRadius: number,
    lanternRadius: number,
    dt: number,
  ): void {
    const dx = l.x - obsX;
    const dy = l.y - obsY;
    const minDist = obsRadius + lanternRadius + 2.5;
    const avoidDist = minDist + 16.0;
    if (Math.abs(dx) >= avoidDist || Math.abs(dy) >= avoidDist) return;

    const distSq = dx * dx + dy * dy;
    if (distSq >= avoidDist * avoidDist) return;

    const dist = Math.sqrt(distSq);
    const nx = dist > 0.001 ? dx / dist : 0;
    const ny = dist > 0.001 ? dy / dist : (l.y < CANVAS_HEIGHT * 0.5 ? 1 : -1);

    const proximity = clamp((avoidDist - dist) / (avoidDist - minDist), 0, 1.5);
    const pushAccel = proximity * proximity * 26.0 * dt;
    l.vx += nx * pushAccel;
    l.vy += ny * pushAccel;

    // Add tangential slip around the obstacle toward the clearer side (prevents head-on stalling)
    const approaching = l.vx * nx + l.vy * ny;
    if (approaching < 1.5) {
      // Tangent vectors: (-ny, nx) and (ny, -nx). Choose the one with positive rightward progress (or toward pond center)
      const t1x = -ny;
      const t1y = nx;
      const score1 = t1x * 1.0 + t1y * ((CANVAS_HEIGHT * 0.5 - obsY) * 0.01);
      const sign = score1 >= 0 ? 1 : -1;
      const tangAccel = proximity * 14.0 * dt;
      l.vx += t1x * sign * tangAccel;
      l.vy += t1y * sign * tangAccel;
    }
  }

  /**
   * Projects a lantern strictly outside a circular obstacle hitbox and deflects inward velocity.
   */
  private resolveCircleHitbox(
    l: FloatingLantern,
    obsX: number,
    obsY: number,
    minDist: number,
  ): void {
    const dx = l.x - obsX;
    const dy = l.y - obsY;
    if (Math.abs(dx) >= minDist || Math.abs(dy) >= minDist) return;
    const distSq = dx * dx + dy * dy;
    if (distSq >= minDist * minDist) return;

    const dist = Math.sqrt(distSq);
    let nx: number;
    let ny: number;
    if (dist > 0.001) {
      nx = dx / dist;
      ny = dy / dist;
    } else {
      nx = 0;
      ny = l.y <= CANVAS_HEIGHT * 0.5 ? 1 : -1;
    }

    l.x = obsX + nx * minDist;
    l.y = obsY + ny * minDist;

    // Remove inward radial velocity with gentle damped bounce
    const vn = l.vx * nx + l.vy * ny;
    if (vn < 0) {
      const restitution = 1.25;
      l.vx -= restitution * vn * nx;
      l.vy -= restitution * vn * ny;
    }
  }

  /**
   * Soft steering + hard hitbox against an axis-aligned rounded rectangle (floating clock HUD).
   */
  private resolveRoundedBoxHitbox(
    l: FloatingLantern,
    cx: number,
    cy: number,
    halfW: number,
    halfH: number,
    lanternRadius: number,
    dt: number,
    applySteering: boolean,
  ): void {
    const closestX = clamp(l.x, cx - halfW, cx + halfW);
    const closestY = clamp(l.y, cy - halfH, cy + halfH);

    // Handle point strictly inside the box by pushing out along nearest axis
    if (l.x > cx - halfW && l.x < cx + halfW && l.y > cy - halfH && l.y < cy + halfH) {
      const penLeft = l.x - (cx - halfW);
      const penRight = cx + halfW - l.x;
      const penTop = l.y - (cy - halfH);
      const penBottom = cy + halfH - l.y;
      const minPen = Math.min(penLeft, penRight, penTop, penBottom);
      const pad = lanternRadius + 3.0;
      if (minPen === penTop) {
        l.y = cy - halfH - pad;
        if (l.vy > 0) l.vy = -l.vy * 0.25;
      } else if (minPen === penBottom) {
        l.y = cy + halfH + pad;
        if (l.vy < 0) l.vy = -l.vy * 0.25;
      } else if (minPen === penLeft) {
        l.x = cx - halfW - pad;
        if (l.vx > 0) l.vx = -l.vx * 0.25;
      } else {
        l.x = cx + halfW + pad;
        if (l.vx < 0) l.vx = -l.vx * 0.25;
      }
      return;
    }

    if (applySteering) {
      this.applyCircleAvoidance(l, closestX, closestY, 0, lanternRadius + 2.0, dt);
    } else {
      this.resolveCircleHitbox(l, closestX, closestY, lanternRadius + 3.0);
    }
  }

  private applyObstacleSteering(
    l: FloatingLantern,
    slot: number,
    dt: number,
    obstacles?: LanternObstacles | null,
  ): void {
    const lanternRadius = LANTERN_HITBOX_RADIUS * l.scale;

    if (obstacles?.lotusLeaves) {
      const leafCount = obstacles.lotusLeaves.getLeafCount();
      for (let i = 0; i < leafCount; i += 1) {
        const leaf = obstacles.lotusLeaves.getLeafState(i);
        if (!leaf) continue;
        this.applyCircleAvoidance(l, leaf.center.x, leaf.center.y, leaf.radius * 1.07, lanternRadius, dt);
      }
    }

    if (obstacles?.boat && obstacles.boat.options.scale > 0.001 && obstacles.boat.group.visible) {
      const s = obstacles.boat.options.scale;
      const halfLen = BOAT_BASE_WIDTH * 0.24 * s;
      const capR = BOAT_BASE_HEIGHT * 0.36 * s;
      const bx = obstacles.boat.options.position.x;
      const by = obstacles.boat.options.position.y;
      const spineX = bx + clamp(l.x - bx, -halfLen, halfLen);
      this.applyCircleAvoidance(l, spineX, by, capR, lanternRadius + 1.0, dt);
    }

    if (obstacles?.pondFauna) {
      const frog = obstacles.pondFauna.frog;
      if (frog.state === "swimming" || frog.state === "migrating_swim") {
        this.applyCircleAvoidance(l, frog.x, frog.y, 8.5, lanternRadius, dt);
      }
    }

    if (obstacles?.school) {
      const school = obstacles.school;
      const fishList = school.fish;
      const steerFrozen = (idx: number): void => {
        const fish = fishList[idx];
        if (!fish || fish.mutation !== FishMutation.Frozen) return;
        const tail = fish.spine[SPINE_NODES - 1];
        const iceX = (fish.position.x + tail.x) * 0.5;
        const iceY = (fish.position.y + tail.y) * 0.5;
        const iceR = Math.max(16.0, fish.bodyLength * 0.48);
        this.applyCircleAvoidance(l, iceX, iceY, iceR, lanternRadius, dt);
      };
      for (let i = 0; i < school.count; i += 1) {
        steerFrozen(i);
      }
      for (let v = 0; v < school.visitorIndices.length; v += 1) {
        if (school.visitorActive[v]) steerFrozen(school.visitorIndices[v]);
      }
    }

    if (
      obstacles?.pondClock &&
      obstacles.pondClock.options.enabled &&
      obstacles.pondClock.options.mode === "floating"
    ) {
      const cx = obstacles.pondClock.mesh.position.x;
      const cy = obstacles.pondClock.mesh.position.y;
      this.resolveRoundedBoxHitbox(l, cx, cy, 64, 26, lanternRadius, dt, true);
    }

    // Soft separation from other active lanterns
    for (let j = 0; j < MAX_LANTERNS; j += 1) {
      if (j === slot) continue;
      const other = this.lanterns[j];
      if (!other.active) continue;
      this.applyCircleAvoidance(l, other.x, other.y, LANTERN_HITBOX_RADIUS * other.scale + 2.0, lanternRadius, dt);
    }
  }

  private resolvePairwiseLanterns(): void {
    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      const a = this.lanterns[i];
      if (!a.active) continue;
      for (let j = i + 1; j < MAX_LANTERNS; j += 1) {
        const b = this.lanterns[j];
        if (!b.active) continue;
        const minDist = (a.scale + b.scale) * LANTERN_HITBOX_RADIUS + 4.5;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        if (Math.abs(dx) >= minDist || Math.abs(dy) >= minDist) continue;
        const distSq = dx * dx + dy * dy;
        if (distSq >= minDist * minDist) continue;
        const dist = Math.sqrt(distSq);
        const nx = dist > 0.001 ? dx / dist : 1;
        const ny = dist > 0.001 ? dy / dist : 0;
        const overlap = (minDist - dist) * 0.5;
        a.x += nx * overlap;
        a.y += ny * overlap;
        b.x -= nx * overlap;
        b.y -= ny * overlap;
      }
    }
  }

  private resolveStaticHitboxes(
    l: FloatingLantern,
    obstacles?: LanternObstacles | null,
  ): void {
    const lanternRadius = LANTERN_HITBOX_RADIUS * l.scale;

    // 1. Floating Pond Clock HUD (resolved first so solid leaves & boat win any tight squeeze)
    if (
      obstacles?.pondClock &&
      obstacles.pondClock.options.enabled &&
      obstacles.pondClock.options.mode === "floating"
    ) {
      const cx = obstacles.pondClock.mesh.position.x;
      const cy = obstacles.pondClock.mesh.position.y;
      this.resolveRoundedBoxHitbox(l, cx, cy, 64, 26, lanternRadius, 0, false);
    }

    // 2. Swimming frog in open water
    if (obstacles?.pondFauna) {
      const frog = obstacles.pondFauna.frog;
      if (frog.state === "swimming" || frog.state === "migrating_swim") {
        this.resolveCircleHitbox(l, frog.x, frog.y, 8.5 + lanternRadius + 2.0);
      }
    }

    // 3. Frozen ice-cube koi obstacles (including active rare visitors)
    if (obstacles?.school) {
      const school = obstacles.school;
      const fishList = school.fish;
      const resolveFrozen = (idx: number): void => {
        const fish = fishList[idx];
        if (!fish || fish.mutation !== FishMutation.Frozen) return;
        const tail = fish.spine[SPINE_NODES - 1];
        const iceX = (fish.position.x + tail.x) * 0.5;
        const iceY = (fish.position.y + tail.y) * 0.5;
        const iceR = Math.max(16.0, fish.bodyLength * 0.48);
        this.resolveCircleHitbox(l, iceX, iceY, iceR + lanternRadius + 2.5);
      };
      for (let i = 0; i < school.count; i += 1) {
        resolveFrozen(i);
      }
      for (let v = 0; v < school.visitorIndices.length; v += 1) {
        if (school.visitorActive[v]) resolveFrozen(school.visitorIndices[v]);
      }
    }

    // 4. Wooden Pixel Boat hull capsule
    if (obstacles?.boat && obstacles.boat.options.scale > 0.001 && obstacles.boat.group.visible) {
      const s = obstacles.boat.options.scale;
      const halfLen = BOAT_BASE_WIDTH * 0.24 * s;
      const capR = BOAT_BASE_HEIGHT * 0.36 * s;
      const bx = obstacles.boat.options.position.x;
      const by = obstacles.boat.options.position.y;
      const spineX = bx + clamp(l.x - bx, -halfLen, halfLen);
      this.resolveCircleHitbox(l, spineX, by, capR + lanternRadius + 3.0);
    }

    // 5. Lotus leaves resolved last (1.07x covers scalloped petal wobble completely)
    if (obstacles?.lotusLeaves) {
      const leafCount = obstacles.lotusLeaves.getLeafCount();
      for (let i = 0; i < leafCount; i += 1) {
        const leaf = obstacles.lotusLeaves.getLeafState(i);
        if (!leaf) continue;
        this.resolveCircleHitbox(l, leaf.center.x, leaf.center.y, leaf.radius * 1.07 + lanternRadius + 2.5);
      }
    }

    // Keep comfortably inside vertical pond margins
    l.y = clamp(l.y, 18, CANVAS_HEIGHT - 18);
  }

  public update(
    dt: number,
    time: number,
    weatherId: WeatherPresetId,
    ripples?: RippleSystem | null,
    obstacles?: LanternObstacles | null,
  ): void {
    this.glowMaterial.uniforms.uTime.value = time;

    const ambientAllowed =
      this.mode === "always" ||
      (this.mode === "auto" && (weatherId === "sunset" || weatherId === "moonlight"));
    const desiredAmbient = ambientAllowed ? this.targetAmbientCount : 0;

    // Count non-retiring ambient lanterns and reconcile with desired target
    let activeAmbient = 0;
    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      const l = this.lanterns[i];
      if (l.active && !l.isUserSpawned && !l.retiring) {
        activeAmbient += 1;
      }
    }

    if (activeAmbient < desiredAmbient) {
      for (let i = 0; i < MAX_LANTERNS && activeAmbient < desiredAmbient; i += 1) {
        if (!this.lanterns[i].active) {
          this.spawnAmbientLantern(i, activeAmbient === 0 && time < 1.5, obstacles);
          activeAmbient += 1;
        }
      }
    } else if (activeAmbient > desiredAmbient) {
      for (let i = MAX_LANTERNS - 1; i >= 0 && activeAmbient > desiredAmbient; i -= 1) {
        const l = this.lanterns[i];
        if (l.active && !l.isUserSpawned && !l.retiring) {
          l.retiring = true;
          activeAmbient -= 1;
        }
      }
    }

    // Pre-extract active water ripples once per frame
    let activeRippleCount = 0;
    if (ripples) {
      const list = ripples.instances;
      for (let i = 0; i < list.length && activeRippleCount < MAX_RIPPLES; i += 1) {
        const rip = list[i];
        if (!rip.alive || rip.age < 0) continue;
        const isTouch = rip.type === "touch";
        const lifetime = isTouch ? 2.2 : rip.type === "mouth" ? 0.9 : 1.25;
        if (rip.age >= lifetime) continue;
        const strength = rip.strength * (1 - rip.age / lifetime) * (isTouch ? 1.0 : 0.35);
        if (strength <= 0.01) continue;
        const startR = isTouch ? 4.0 : 1.0;
        const speed = isTouch ? 62 : rip.type === "mouth" ? 17 : 30;
        this.rippleX[activeRippleCount] = rip.center.x;
        this.rippleY[activeRippleCount] = rip.center.y;
        this.rippleR[activeRippleCount] = startR + speed * rip.age;
        this.rippleS[activeRippleCount] = strength;
        activeRippleCount += 1;
      }
    }

    const drag = Math.exp(-2.2 * dt);
    const nightBoost = weatherId === "moonlight" ? 1.15 : weatherId === "sunset" ? 0.95 : 0.72;

    // 1. Physics integration & soft hydrodynamic obstacle avoidance
    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      const l = this.lanterns[i];
      if (!l.active) continue;

      l.age += dt;
      l.bobPhase += dt * 1.45;

      const baseVx = 4.6 + Math.sin(time * 0.3 + l.seed) * 0.9;
      const baseVy = Math.cos(time * 0.28 + l.seed * 1.3) * 1.1;
      l.vx = (l.vx - baseVx) * drag + baseVx;
      l.vy = (l.vy - baseVy) * drag + baseVy;

      for (let rIdx = 0; rIdx < activeRippleCount; rIdx += 1) {
        const dx = l.x - this.rippleX[rIdx];
        const dy = l.y - this.rippleY[rIdx];
        const waveR = this.rippleR[rIdx];
        const reach = waveR + 22;
        if (Math.abs(dx) >= reach || Math.abs(dy) >= reach) continue;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const band = Math.abs(dist - waveR);
        if (band < 18 && dist > 1.0) {
          const push = Math.exp(-(band * band) / 72) * this.rippleS[rIdx] * 24 * dt;
          l.vx += (dx / dist) * push;
          l.vy += (dy / dist) * push;
        }
      }

      // Soft steering around lily pads, boat, ice blocks, floating clock, swimming frog, & peers
      this.applyObstacleSteering(l, i, dt, obstacles);

      // Cap velocity so strong deflections stay serene and natural
      const spd = Math.hypot(l.vx, l.vy);
      if (spd > 28.0) {
        const inv = 28.0 / spd;
        l.vx *= inv;
        l.vy *= inv;
      }

      // Emit a subtle micro-wake ripple when waves or obstacle deflection nudge the lantern strongly
      l.wakeCooldown = Math.max(0, l.wakeCooldown - dt);
      if (
        ripples &&
        l.wakeCooldown <= 0 &&
        spd > 11.0 &&
        l.x > 16 &&
        l.x < CANVAS_WIDTH - 16 &&
        l.y > 16 &&
        l.y < CANVAS_HEIGHT - 16
      ) {
        l.wakeCooldown = 1.1;
        this.scratchPos.x = l.x;
        this.scratchPos.y = l.y;
        ripples.trigger("mouth", this.scratchPos, 0.22);
      }

      l.x += l.vx * dt;
      l.y = clamp(l.y + l.vy * dt, 18, CANVAS_HEIGHT - 18);
    }

    // 2. Hard 3-pass PBD positional hitbox enforcement:
    //    separate peer lanterns first, then strictly project outside static obstacles last.
    for (let pass = 0; pass < 3; pass += 1) {
      this.resolvePairwiseLanterns();
      for (let i = 0; i < MAX_LANTERNS; i += 1) {
        const l = this.lanterns[i];
        if (!l.active) continue;
        this.resolveStaticHitboxes(l, obstacles);
      }
    }

    // 3. Wrap/retire & commit sprite + glow visuals
    let glowCursor = 0;
    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      const l = this.lanterns[i];
      const spriteMesh = this.spriteMeshes[i];
      const spriteMat = this.spriteMaterials[i];
      const shMesh = this.shadowMeshes[i];
      const shMat = this.shadowMaterials[i];

      if (!l.active) {
        spriteMesh.visible = false;
        shMesh.visible = false;
        continue;
      }

      if (l.x > CANVAS_WIDTH + 22) {
        if (!l.isUserSpawned && ambientAllowed && !l.retiring) {
          this.spawnAmbientLantern(i, false, obstacles);
          spriteMesh.visible = false;
          shMesh.visible = false;
          continue;
        } else {
          l.active = false;
          spriteMesh.visible = false;
          shMesh.visible = false;
          continue;
        }
      }

      if (l.retiring) {
        l.opacity = Math.max(0, l.opacity - dt * 0.72);
        if (l.opacity <= 0.005) {
          l.active = false;
          l.retiring = false;
          spriteMesh.visible = false;
          shMesh.visible = false;
          continue;
        }
      } else {
        l.opacity = Math.min(1.0, l.opacity + dt * 0.85);
      }

      const bobY = Math.sin(l.bobPhase) * 1.1;
      const swayRot = Math.sin(l.bobPhase * 0.75 + l.seed) * 0.055;
      const flicker =
        0.88 +
        0.08 * Math.sin(time * 6.8 + l.seed * 3.1) +
        0.04 * Math.cos(time * 11.3 + l.seed * 1.7);

      spriteMesh.visible = true;
      spriteMesh.position.set(l.x, l.y + bobY, 0.14);
      spriteMesh.rotation.z = swayRot;
      spriteMesh.scale.setScalar(l.scale);
      spriteMat.opacity = l.opacity * 0.96;

      shMesh.visible = true;
      shMesh.position.set(l.x + 2.0, l.y + 3.2 + bobY * 0.4, 0.04);
      shMesh.rotation.z = swayRot;
      shMesh.scale.setScalar(l.scale * 0.96);
      shMat.opacity = l.opacity * 0.24;

      const rx = 20.0 * l.scale * (0.94 + 0.06 * flicker);
      const ry = 14.5 * l.scale * (0.94 + 0.06 * flicker);
      const gx = l.x;
      const gy = l.y + 4.5 + bobY * 0.5;
      const intensity = l.opacity * flicker * nightBoost;

      let p = glowCursor * 3;
      let u = glowCursor * 2;
      this.glowPositions[p++] = gx - rx; this.glowPositions[p++] = gy - ry; this.glowPositions[p++] = 0.11;
      this.glowPositions[p++] = gx + rx; this.glowPositions[p++] = gy - ry; this.glowPositions[p++] = 0.11;
      this.glowPositions[p++] = gx + rx; this.glowPositions[p++] = gy + ry; this.glowPositions[p++] = 0.11;
      this.glowPositions[p++] = gx - rx; this.glowPositions[p++] = gy - ry; this.glowPositions[p++] = 0.11;
      this.glowPositions[p++] = gx + rx; this.glowPositions[p++] = gy + ry; this.glowPositions[p++] = 0.11;
      this.glowPositions[p++] = gx - rx; this.glowPositions[p++] = gy + ry; this.glowPositions[p++] = 0.11;

      this.glowUvs[u++] = -1; this.glowUvs[u++] = -1;
      this.glowUvs[u++] = 1;  this.glowUvs[u++] = -1;
      this.glowUvs[u++] = 1;  this.glowUvs[u++] = 1;
      this.glowUvs[u++] = -1; this.glowUvs[u++] = -1;
      this.glowUvs[u++] = 1;  this.glowUvs[u++] = 1;
      this.glowUvs[u++] = -1; this.glowUvs[u++] = 1;

      for (let v = 0; v < 6; v += 1) {
        this.glowIntensities[glowCursor + v] = intensity;
        this.glowSeeds[glowCursor + v] = l.seed;
      }
      glowCursor += 6;
    }

    this.glowGeometry.setDrawRange(0, glowCursor);
    if (glowCursor > 0 || this.lastGlowCursor !== 0) {
      this.lastGlowCursor = glowCursor;
      if (glowCursor > 0) {
        this.glowPosAttr.clearUpdateRanges();
        this.glowPosAttr.addUpdateRange(0, glowCursor * 3);
        this.glowPosAttr.needsUpdate = true;
        this.glowUvAttr.clearUpdateRanges();
        this.glowUvAttr.addUpdateRange(0, glowCursor * 2);
        this.glowUvAttr.needsUpdate = true;
        this.glowIntensityAttr.clearUpdateRanges();
        this.glowIntensityAttr.addUpdateRange(0, glowCursor);
        this.glowIntensityAttr.needsUpdate = true;
        this.glowSeedAttr.clearUpdateRanges();
        this.glowSeedAttr.addUpdateRange(0, glowCursor);
        this.glowSeedAttr.needsUpdate = true;
      }
    }
  }

  /**
   * Handcrafted 28x28 top-3/4 pixel art Japanese Toro Nagashi floating lantern.
   */
  private drawLanternSprite(ctx: CanvasRenderingContext2D): void {
    ctx.clearRect(0, 0, LANTERN_SPRITE_SIZE, LANTERN_SPRITE_SIZE);
    const rect = (x: number, y: number, w: number, h: number, color: string): void => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };

    const C_WOOD_DARK = "#2d190e";
    const C_WOOD_MID = "#5a351e";
    const C_WOOD_LIGHT = "#855231";
    const C_LATTICE = "#9a3412";
    const C_WASHI_OUTER = "#f59e0b";
    const C_WASHI_MID = "#fcd34d";
    const C_WASHI_WARM = "#fef08a";
    const C_CORE = "#fffbeb";
    const C_WATER_RIM = "rgba(255, 226, 160, 0.35)";

    // 1. Subtle golden waterline reflection ring around cedar raft
    rect(4, 21, 20, 3, C_WATER_RIM);

    // 2. Cedar wooden floating raft base
    rect(5, 19, 18, 4, C_WOOD_DARK);
    rect(6, 20, 16, 2, C_WOOD_MID);
    rect(7, 19, 14, 1, C_WOOD_LIGHT);

    // 3. Glowing Washi paper lantern cube body
    rect(8, 7, 12, 13, C_WOOD_DARK);
    rect(9, 8, 10, 11, C_WASHI_OUTER);
    rect(10, 9, 8, 9, C_WASHI_MID);
    rect(11, 10, 6, 7, C_WASHI_WARM);
    // Warm flickering inner candle flame core
    rect(12, 12, 4, 4, C_CORE);
    rect(13, 11, 2, 1, C_CORE);

    // 4. Traditional delicate horizontal & vertical wooden lattice strips
    rect(9, 13, 10, 1, C_LATTICE);
    rect(13, 8, 2, 1, C_WOOD_MID);
    rect(8, 7, 1, 13, C_WOOD_DARK);
    rect(19, 7, 1, 13, C_WOOD_DARK);

    // 5. Traditional sloped cedar eaves / open top rim showing inner candlelight
    rect(7, 6, 14, 2, C_WOOD_DARK);
    rect(8, 6, 12, 1, C_WOOD_MID);
    rect(10, 5, 8, 2, C_WOOD_DARK);
    rect(11, 5, 6, 1, C_WASHI_WARM);
    rect(12, 5, 4, 1, C_CORE);
  }

  public dispose(): void {
    this.spriteTexture.dispose();
    this.spriteGeometry.dispose();
    for (const m of this.spriteMaterials) m.dispose();
    for (const m of this.shadowMaterials) m.dispose();
    this.glowGeometry.dispose();
    this.glowMaterial.dispose();
  }
}
