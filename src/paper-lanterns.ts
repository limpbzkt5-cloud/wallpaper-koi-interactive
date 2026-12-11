import * as THREE from "three";
import { CANVAS_HEIGHT, CANVAS_WIDTH, MAX_RIPPLES } from "./config";
import { clamp, type Vec2, vec } from "./math";
import type { RippleSystem } from "./ripple-system";
import type { WeatherPresetId } from "./weather";

export type LanternMode = "auto" | "always" | "off";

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
}

const MAX_LANTERNS = 7; // Up to 5 ambient lanterns + 2 user-released buffer slots
const LANTERN_SPRITE_SIZE = 28;
const LANTERN_WORLD_SIZE = 19;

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
 * washi walls, dark cedar raft base, and additive shimmering water reflections.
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

  // Pre-allocated ripple scratch arrays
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

  public resize(widthScale: number, heightScale: number): void {
    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      const l = this.lanterns[i];
      if (!l.active) continue;
      l.x *= widthScale;
      l.y *= heightScale;
    }
  }

  /**
   * Releases a floating Toro Nagashi paper lantern at the user's pointer position.
   */
  public spawnLanternAt(pos: Vec2, ripples?: RippleSystem | null): boolean {
    if (this.mode === "off") return false;

    let slot = -1;
    for (let i = 0; i < MAX_LANTERNS; i += 1) {
      if (!this.lanterns[i].active) {
        slot = i;
        break;
      }
    }
    if (slot < 0) {
      // Retire oldest active lantern slot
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

    if (ripples) {
      this.scratchPos.x = l.x;
      this.scratchPos.y = l.y;
      ripples.trigger("mouth", this.scratchPos, 0.8);
    }
    return true;
  }

  private spawnAmbientLantern(slot: number, initialSpread: boolean): void {
    const l = this.lanterns[slot];
    l.active = true;
    l.isUserSpawned = false;
    l.retiring = false;
    if (initialSpread) {
      l.x = 45 + Math.random() * Math.max(60, CANVAS_WIDTH - 90);
      l.y = 42 + Math.random() * Math.max(50, CANVAS_HEIGHT - 84);
    } else {
      l.x = -16;
      l.y = 38 + Math.random() * Math.max(50, CANVAS_HEIGHT - 76);
    }
    l.vx = 4.2 + Math.random() * 2.4;
    l.vy = (Math.random() - 0.5) * 1.4;
    l.age = 0;
    l.opacity = 0;
    l.bobPhase = Math.random() * Math.PI * 2;
    l.scale = 0.92 + Math.random() * 0.16;
  }

  public update(
    dt: number,
    time: number,
    weatherId: WeatherPresetId,
    ripples?: RippleSystem | null,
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
          this.spawnAmbientLantern(i, activeAmbient === 0 && time < 1.5);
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

      l.age += dt;
      l.bobPhase += dt * 1.45;

      // Calm current drift with gentle wave push from ripples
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

      l.x += l.vx * dt;
      l.y = clamp(l.y + l.vy * dt, 24, CANVAS_HEIGHT - 24);

      if (l.x > CANVAS_WIDTH + 22) {
        if (!l.isUserSpawned && ambientAllowed && !l.retiring) {
          // Seamlessly wrap around from the left bank
          l.x = -18;
          l.y = 38 + Math.random() * Math.max(50, CANVAS_HEIGHT - 76);
          l.opacity = 0;
        } else {
          l.active = false;
          spriteMesh.visible = false;
          shMesh.visible = false;
          continue;
        }
      }

      // Smooth fade-in and retire fade-out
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

      // Write shimmering warm water reflection glow quad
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
