import * as THREE from "three";
import { CANVAS_HEIGHT, CANVAS_WIDTH, MAX_RIPPLES } from "./config";
import { clamp, type Vec2, vec } from "./math";
import type { LotusLeavesPass } from "./lotus-leaves";
import type { RippleSystem } from "./ripple-system";
import type { School } from "./school";

export type SeasonMode = "auto" | "spring" | "summer" | "autumn" | "winter" | "off";
export type ActiveSeason = "spring" | "summer" | "autumn" | "winter" | "off";

export function resolveEffectiveSeason(
  mode: SeasonMode,
  date: Date = new Date(),
): ActiveSeason {
  if (mode !== "auto") return mode;
  const month = date.getMonth(); // 0 = Jan ... 11 = Dec
  if (month >= 2 && month <= 4) return "spring";
  if (month >= 5 && month <= 7) return "summer";
  if (month >= 8 && month <= 10) return "autumn";
  return "winter";
}

interface SeasonalParticle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  altitude: number;
  fallSpeed: number;
  rotation: number;
  spinSpeed: number;
  flutterPhase: number;
  flutterFreq: number;
  size: number;
  age: number;
  floatLifetime: number;
  landed: boolean;
  shape: number; // 0 = sakura/lotus petal, 1 = momiji maple leaf, 2 = snowflake
  r: number;
  g: number;
  b: number;
}

const MAX_PARTICLES = 56;
const VERTS_PER_PARTICLE = 6;
const MAX_VERTS = MAX_PARTICLES * VERTS_PER_PARTICLE;

const SPRING_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [1.0, 0.84, 0.89], // Soft sakura pink
  [1.0, 0.73, 0.80], // Blossom rose
  [1.0, 0.92, 0.95], // Pale cherry petal
  [0.97, 0.62, 0.73], // Deep sakura blush
];

const SUMMER_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [1.0, 0.93, 0.94], // Pale ivory lotus petal
  [0.99, 0.78, 0.84], // Soft pink lotus petal
  [1.0, 0.88, 0.80], // Warm sunlit cream petal
];

const AUTUMN_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.88, 0.22, 0.16], // Crimson Momiji
  [0.93, 0.38, 0.11], // Vermilion maple
  [0.95, 0.62, 0.12], // Golden ginkgo/amber maple
  [0.74, 0.14, 0.14], // Deep autumn scarlet
];

const WINTER_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.94, 0.98, 1.0],
  [0.86, 0.94, 1.0],
  [1.0, 1.0, 1.0],
];

const seasonalVertexShader = /* glsl */ `
  attribute vec2 aUv;
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aShape;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vShape;

  void main() {
    vUv = aUv;
    vColor = aColor;
    vAlpha = aAlpha;
    vShape = aShape;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const seasonalFragmentShader = /* glsl */ `
  precision highp float;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vShape;

  void main() {
    if (vAlpha <= 0.004) discard;
    vec2 p = vUv;

    if (vShape < 0.5) {
      // Sakura / Lotus notched petal silhouette
      float y = p.y;
      float halfW = (0.58 + 0.26 * y) * sqrt(max(0.0, 1.0 - y * y * 1.08));
      // Delicate V-notch at the petal tip (y > 0.45)
      float tipNotch = smoothstep(0.32, 0.88, y) * exp(-abs(p.x) * 7.5) * 0.34;
      float d = abs(p.x) - halfW;
      float topClip = y - (0.86 - tipNotch);
      float botClip = -0.82 - y;
      float shapeDist = max(d, max(topClip, botClip));
      float mask = 1.0 - smoothstep(-0.08, 0.06, shapeDist);
      if (mask <= 0.01) discard;
      // Soft botanical shading from base vein toward pale tip
      float shade = mix(0.86, 1.06, clamp((y + 0.8) * 0.58, 0.0, 1.0));
      vec3 col = vColor * shade;
      gl_FragColor = vec4(col, mask * vAlpha);
      return;
    }

    if (vShape < 1.5) {
      // 5-lobe Japanese Momiji maple leaf silhouette
      vec2 q = p - vec2(0.0, -0.18);
      float r = length(q);
      float ang = atan(q.x, q.y); // 0 is top center lobe
      // Symmetric 5 lobes around top axis
      float absA = abs(ang);
      float lobeCenter = exp(-pow(absA * 3.1, 2.0)) * 0.86;
      float lobeMid = exp(-pow((absA - 0.92) * 3.4, 2.0)) * 0.74;
      float lobeLow = exp(-pow((absA - 1.78) * 3.8, 2.0)) * 0.50;
      float radius = max(0.24, max(lobeCenter, max(lobeMid, lobeLow)));
      // Delicate slender stem pointing down
      float stem = (p.y < -0.16 && p.y > -0.85) ? (1.0 - smoothstep(0.035, 0.085, abs(p.x))) : 0.0;
      float leafMask = 1.0 - smoothstep(radius - 0.09, radius + 0.05, r);
      float mask = max(leafMask, stem * 0.85);
      if (mask <= 0.01) discard;
      // Subtle darker central veins and warmer edge tint
      float vein = exp(-abs(sin(ang * 2.5)) * 10.0) * smoothstep(0.65, 0.05, r);
      vec3 col = vColor * (0.94 + 0.14 * r - 0.14 * vein);
      gl_FragColor = vec4(col, mask * vAlpha);
      return;
    }

    // 6-fold crystalline winter snowflake
    float r = length(p);
    if (r >= 0.98) discard;
    float ang = atan(p.y, p.x);
    float sector = abs(mod(ang + 0.52359878, 1.04719755) - 0.52359878);
    float armDist = sin(sector) * r;
    float arm = (1.0 - smoothstep(0.05, 0.14, armDist)) * smoothstep(0.92, 0.15, r);
    // Tiny crystalline side barbs
    float barb = (1.0 - smoothstep(0.04, 0.12, abs(armDist - max(0.0, r - 0.35) * 0.55))) *
      smoothstep(0.82, 0.32, r) * smoothstep(0.25, 0.42, r);
    float core = exp(-r * r * 11.0);
    float mask = clamp(core * 0.95 + arm * 0.78 + barb * 0.52, 0.0, 1.0) * smoothstep(0.98, 0.3, r);
    if (mask <= 0.01) discard;
    gl_FragColor = vec4(vColor, mask * vAlpha);
  }
`;

export class SeasonalDriftPass {
  public readonly group = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();

  private mode: SeasonMode = "auto";
  private resolvedSeason: ActiveSeason = resolveEffectiveSeason("auto");
  private densityScale = 1.0;
  private windSpeedScale = 1.0;

  private readonly particles: SeasonalParticle[] = Array.from({ length: MAX_PARTICLES }, () => ({
    active: false,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    altitude: 0,
    fallSpeed: 10,
    rotation: 0,
    spinSpeed: 0,
    flutterPhase: 0,
    flutterFreq: 2,
    size: 3,
    age: 0,
    floatLifetime: 12,
    landed: false,
    shape: 0,
    r: 1,
    g: 0.85,
    b: 0.9,
  }));

  private readonly positions = new Float32Array(MAX_VERTS * 3);
  private readonly uvs = new Float32Array(MAX_VERTS * 2);
  private readonly colors = new Float32Array(MAX_VERTS * 3);
  private readonly alphas = new Float32Array(MAX_VERTS);
  private readonly shapes = new Float32Array(MAX_VERTS);
  private readonly geometry = new THREE.BufferGeometry();
  private readonly posAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly alphaAttr: THREE.BufferAttribute;
  private readonly shapeAttr: THREE.BufferAttribute;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;

  private readonly shadowPositions = new Float32Array(MAX_VERTS * 3);
  private readonly shadowUvs = new Float32Array(MAX_VERTS * 2);
  private readonly shadowColors = new Float32Array(MAX_VERTS * 3);
  private readonly shadowAlphas = new Float32Array(MAX_VERTS);
  private readonly shadowShapes = new Float32Array(MAX_VERTS);
  private readonly shadowGeometry = new THREE.BufferGeometry();
  private readonly shadowPosAttr: THREE.BufferAttribute;
  private readonly shadowUvAttr: THREE.BufferAttribute;
  private readonly shadowColAttr: THREE.BufferAttribute;
  private readonly shadowAlphaAttr: THREE.BufferAttribute;
  private readonly shadowShapeAttr: THREE.BufferAttribute;
  private readonly shadowMaterial: THREE.ShaderMaterial;
  private readonly shadowMesh: THREE.Mesh;

  private lastVertCursor = -1;
  private lastShadowCursor = -1;
  private lastDateCheckTime = -1;
  private landingRippleCooldown = 0;

  // Pre-allocated ripple scratch arrays (zero GC per frame)
  private readonly rippleX = new Float64Array(MAX_RIPPLES);
  private readonly rippleY = new Float64Array(MAX_RIPPLES);
  private readonly rippleR = new Float64Array(MAX_RIPPLES);
  private readonly rippleS = new Float64Array(MAX_RIPPLES);
  private readonly rippleScratchPos: Vec2 = vec(0, 0);

  public constructor() {
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.uvAttr = new THREE.BufferAttribute(this.uvs, 2);
    this.colAttr = new THREE.BufferAttribute(this.colors, 3);
    this.alphaAttr = new THREE.BufferAttribute(this.alphas, 1);
    this.shapeAttr = new THREE.BufferAttribute(this.shapes, 1);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.shapeAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry.setAttribute("position", this.posAttr);
    this.geometry.setAttribute("aUv", this.uvAttr);
    this.geometry.setAttribute("aColor", this.colAttr);
    this.geometry.setAttribute("aAlpha", this.alphaAttr);
    this.geometry.setAttribute("aShape", this.shapeAttr);

    this.material = new THREE.ShaderMaterial({
      vertexShader: seasonalVertexShader,
      fragmentShader: seasonalFragmentShader,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 16;
    this.group.add(this.mesh);

    this.shadowPosAttr = new THREE.BufferAttribute(this.shadowPositions, 3);
    this.shadowUvAttr = new THREE.BufferAttribute(this.shadowUvs, 2);
    this.shadowColAttr = new THREE.BufferAttribute(this.shadowColors, 3);
    this.shadowAlphaAttr = new THREE.BufferAttribute(this.shadowAlphas, 1);
    this.shadowShapeAttr = new THREE.BufferAttribute(this.shadowShapes, 1);
    this.shadowPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.shadowUvAttr.setUsage(THREE.DynamicDrawUsage);
    this.shadowColAttr.setUsage(THREE.DynamicDrawUsage);
    this.shadowAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.shadowShapeAttr.setUsage(THREE.DynamicDrawUsage);

    this.shadowGeometry.setAttribute("position", this.shadowPosAttr);
    this.shadowGeometry.setAttribute("aUv", this.shadowUvAttr);
    this.shadowGeometry.setAttribute("aColor", this.shadowColAttr);
    this.shadowGeometry.setAttribute("aAlpha", this.shadowAlphaAttr);
    this.shadowGeometry.setAttribute("aShape", this.shadowShapeAttr);

    this.shadowMaterial = new THREE.ShaderMaterial({
      vertexShader: seasonalVertexShader,
      fragmentShader: seasonalFragmentShader,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.shadowMesh = new THREE.Mesh(this.shadowGeometry, this.shadowMaterial);
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.renderOrder = 4;
    this.shadowGroup.add(this.shadowMesh);

    this.reseedParticles();
  }

  public setSeasonMode(mode: SeasonMode): void {
    const nextResolved = resolveEffectiveSeason(mode);
    const changed = this.mode !== mode || this.resolvedSeason !== nextResolved;
    this.mode = mode;
    this.resolvedSeason = nextResolved;
    if (changed) {
      this.reseedParticles();
    }
  }

  public getSeasonMode(): SeasonMode {
    return this.mode;
  }

  public getEffectiveSeason(): ActiveSeason {
    return this.resolvedSeason;
  }

  public setDensity(scale: number): void {
    this.densityScale = clamp(scale, 0.1, 2.0);
    this.syncActiveParticleCount();
  }

  public getDensity(): number {
    return this.densityScale;
  }

  public setWindSpeed(scale: number): void {
    this.windSpeedScale = clamp(scale, 0.0, 2.0);
  }

  public getWindSpeed(): number {
    return this.windSpeedScale;
  }

  public getTargetParticleCount(): number {
    if (this.resolvedSeason === "off") return 0;
    const base =
      this.resolvedSeason === "winter"
        ? 28
        : this.resolvedSeason === "spring"
          ? 22
          : this.resolvedSeason === "autumn"
            ? 18
            : 10; // summer subtle lotus petals
    return clamp(Math.round(base * this.densityScale), 2, MAX_PARTICLES);
  }

  public getActiveParticleCount(): number {
    let count = 0;
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      if (this.particles[i].active) count += 1;
    }
    return count;
  }

  public getParticles(): readonly SeasonalParticle[] {
    return this.particles;
  }

  public resize(widthScale: number, heightScale: number): void {
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.x *= widthScale;
      p.y *= heightScale;
    }
  }

  private spawnParticle(p: SeasonalParticle, initialSpread: boolean): void {
    const season = this.resolvedSeason;
    const palette =
      season === "spring"
        ? SPRING_PALETTE
        : season === "autumn"
          ? AUTUMN_PALETTE
          : season === "winter"
            ? WINTER_PALETTE
            : SUMMER_PALETTE;
    const color = palette[Math.floor(Math.random() * palette.length)];

    p.active = true;
    p.r = color[0];
    p.g = color[1];
    p.b = color[2];
    p.shape = season === "autumn" ? 1 : season === "winter" ? 2 : 0;

    if (initialSpread) {
      p.x = Math.random() * CANVAS_WIDTH;
      p.y = Math.random() * CANVAS_HEIGHT;
      // Mix of airborne and already floating on the pond at startup
      const startLanded = season !== "winter" && Math.random() < 0.55;
      p.landed = startLanded;
      p.altitude = startLanded ? 0 : 4 + Math.random() * 28;
      p.age = startLanded ? Math.random() * 8.0 : 0;
    } else {
      // When wind is nearly calm, spawn inside the viewport so particles drift gently down everywhere
      if (this.windSpeedScale < 0.15) {
        p.x = 8 + Math.random() * Math.max(20, CANVAS_WIDTH - 16);
        p.y = 6 + Math.random() * Math.max(20, CANVAS_HEIGHT * 0.85);
      } else if (Math.random() < 0.65) {
        p.x = -12 + Math.random() * (CANVAS_WIDTH * 0.92);
        p.y = -8 + Math.random() * (CANVAS_HEIGHT * 0.35);
      } else {
        p.x = -10;
        p.y = Math.random() * CANVAS_HEIGHT * 0.85;
      }
      p.landed = false;
      p.altitude = 18 + Math.random() * 24;
      p.age = 0;
    }

    p.fallSpeed =
      season === "winter"
        ? 8.0 + Math.random() * 6.0
        : season === "autumn"
          ? 5.0 + Math.random() * 3.5
          : 5.5 + Math.random() * 4.0;
    p.vx = (6.0 + Math.random() * 7.0) * this.windSpeedScale;
    p.vy = (2.2 + Math.random() * 3.6) * (0.4 + 0.6 * this.windSpeedScale);
    p.rotation = Math.random() * Math.PI * 2;
    p.spinSpeed = (Math.random() - 0.5) * (season === "autumn" ? 1.4 : 2.1);
    p.flutterPhase = Math.random() * Math.PI * 2;
    p.flutterFreq = 1.4 + Math.random() * 1.5;
    p.size =
      season === "autumn"
        ? 4.6 + Math.random() * 2.2
        : season === "winter"
          ? 2.6 + Math.random() * 1.8
          : 3.1 + Math.random() * 1.5;
    p.floatLifetime =
      season === "winter" ? 0.55 : season === "autumn" ? 18 + Math.random() * 12 : 14 + Math.random() * 10;
  }

  private reseedParticles(): void {
    const target = this.getTargetParticleCount();
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      if (i < target) {
        this.spawnParticle(this.particles[i], true);
      } else {
        this.particles[i].active = false;
      }
    }
  }

  private syncActiveParticleCount(): void {
    const target = this.getTargetParticleCount();
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      if (i < target) {
        if (!this.particles[i].active) {
          this.spawnParticle(this.particles[i], false);
        }
      } else {
        this.particles[i].active = false;
      }
    }
  }

  public update(
    dt: number,
    time: number,
    ripples?: RippleSystem | null,
    school?: School | null,
    lotusLeaves?: LotusLeavesPass | null,
  ): void {
    // Re-evaluate auto date season periodically (every 60s)
    if (this.mode === "auto" && (this.lastDateCheckTime < 0 || time - this.lastDateCheckTime >= 60)) {
      this.lastDateCheckTime = time;
      const next = resolveEffectiveSeason("auto");
      if (next !== this.resolvedSeason) {
        this.resolvedSeason = next;
        this.reseedParticles();
      }
    }

    if (this.resolvedSeason === "off") {
      this.mesh.visible = false;
      this.shadowMesh.visible = false;
      if (this.lastVertCursor !== 0) {
        this.geometry.setDrawRange(0, 0);
        this.shadowGeometry.setDrawRange(0, 0);
        this.lastVertCursor = 0;
        this.lastShadowCursor = 0;
      }
      return;
    }

    this.mesh.visible = true;
    this.shadowMesh.visible = true;
    this.landingRippleCooldown = Math.max(0, this.landingRippleCooldown - dt);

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
        const strength = rip.strength * (1 - rip.age / lifetime) * (isTouch ? 1.0 : 0.4);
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

    const wind = this.windSpeedScale;
    const waterDrag = Math.exp(-2.8 * dt);
    const targetCount = this.getTargetParticleCount();

    let vertCursor = 0;
    let shadowCursor = 0;

    for (let i = 0; i < targetCount; i += 1) {
      const p = this.particles[i];
      if (!p.active) {
        this.spawnParticle(p, false);
      }

      p.flutterPhase += dt * p.flutterFreq;

      if (!p.landed) {
        // Airborne descent with wind breeze and organic tumbling flutter
        p.altitude -= p.fallSpeed * dt;
        const gustX = (8.5 + Math.sin(time * 0.45 + p.flutterPhase) * 4.5) * wind;
        const gustY = (3.4 + Math.cos(time * 0.62 + p.flutterPhase * 1.2) * 2.4) * (0.35 + 0.65 * wind);
        p.vx += (gustX - p.vx) * Math.min(1, dt * 2.0);
        p.vy += (gustY - p.vy) * Math.min(1, dt * 2.0);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rotation += p.spinSpeed * dt;

        if (p.altitude <= 0) {
          p.altitude = 0;
          p.landed = true;
          p.age = 0;
          // Emit an occasional delicate micro-ripple upon landing on water
          if (
            ripples &&
            this.landingRippleCooldown <= 0 &&
            p.x > 16 &&
            p.x < CANVAS_WIDTH - 16 &&
            p.y > 16 &&
            p.y < CANVAS_HEIGHT - 16
          ) {
            this.landingRippleCooldown = 0.65;
            this.rippleScratchPos.x = p.x;
            this.rippleScratchPos.y = p.y;
            ripples.trigger("mouth", this.rippleScratchPos, 0.35);
          }
        }
      } else {
        // Floating on water surface (or melting softly for snow)
        p.age += dt;
        const driftX = 3.2 * wind;
        const driftY = 1.0 * wind;
        p.vx = (p.vx - driftX) * waterDrag + driftX;
        p.vy = (p.vy - driftY) * waterDrag + driftY;

        if (this.resolvedSeason !== "winter") {
          // Physical wave push from passing water ripples
          for (let rIdx = 0; rIdx < activeRippleCount; rIdx += 1) {
            const dx = p.x - this.rippleX[rIdx];
            const dy = p.y - this.rippleY[rIdx];
            const waveR = this.rippleR[rIdx];
            const reach = waveR + 18;
            if (Math.abs(dx) >= reach || Math.abs(dy) >= reach) continue;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const band = Math.abs(dist - waveR);
            if (band < 16 && dist > 0.5) {
              const push = Math.exp(-(band * band) / 64) * this.rippleS[rIdx] * 48 * dt;
              p.vx += (dx / dist) * push;
              p.vy += (dy / dist) * push;
              p.rotation += ((dx - dy) / dist) * push * 0.04;
            }
          }

          // Gentle parting when shallow koi (including active visitors) swim underneath
          if (school) {
            const fishList = school.fish;
            const partByFish = (idx: number): void => {
              const fish = fishList[idx];
              if (!fish || fish.depth > 0.45) return;
              const dx = p.x - fish.position.x;
              if (Math.abs(dx) > 20) return;
              const dy = p.y - fish.position.y;
              if (Math.abs(dy) > 20) return;
              const dSq = dx * dx + dy * dy;
              if (dSq > 1 && dSq < 360) {
                const d = Math.sqrt(dSq);
                const push = (1 - d / 19) * 32 * dt;
                p.vx += (dx / d) * push;
                p.vy += (dy / d) * push;
              }
            };
            for (let fIdx = 0; fIdx < school.count; fIdx += 1) {
              partByFish(fIdx);
            }
            for (let v = 0; v < school.visitorIndices.length; v += 1) {
              if (school.visitorActive[v]) partByFish(school.visitorIndices[v]);
            }
          }
        }

        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rotation += p.spinSpeed * 0.16 * dt;

        // Floating petals & autumn leaves glide organically around lily pads rather than sailing over them
        if (this.resolvedSeason !== "winter" && lotusLeaves) {
          const leafCount = lotusLeaves.getLeafCount();
          for (let lIdx = 0; lIdx < leafCount; lIdx += 1) {
            const leaf = lotusLeaves.getLeafState(lIdx);
            if (!leaf) continue;
            const minDist = leaf.radius * 1.05 + p.size * 0.6;
            const dx = p.x - leaf.center.x;
            const dy = p.y - leaf.center.y;
            if (Math.abs(dx) >= minDist || Math.abs(dy) >= minDist) continue;
            const dSq = dx * dx + dy * dy;
            if (dSq >= minDist * minDist) continue;
            const d = Math.sqrt(dSq);
            const nx = d > 0.001 ? dx / d : 1;
            const ny = d > 0.001 ? dy / d : 0;
            p.x = leaf.center.x + nx * minDist;
            p.y = leaf.center.y + ny * minDist;
            // Slide tangentially along the leaf rim
            const vn = p.vx * nx + p.vy * ny;
            if (vn < 0) {
              p.vx -= vn * nx;
              p.vy -= vn * ny;
            }
          }
        }
      }

      // Recycle if drifted off-screen or finished floating lifetime
      if (
        p.age >= p.floatLifetime ||
        p.x > CANVAS_WIDTH + 24 ||
        p.x < -30 ||
        p.y > CANVAS_HEIGHT + 24 ||
        p.y < -30
      ) {
        this.spawnParticle(p, false);
        continue;
      }

      // Compute smooth fade-in and fade-out alpha
      let alpha = 0.92;
      if (!p.landed) {
        alpha = clamp((42 - p.altitude) / 10, 0.25, 0.94);
      } else {
        const lifeFrac = p.age / Math.max(0.05, p.floatLifetime);
        if (this.resolvedSeason === "winter") {
          alpha = (1 - lifeFrac) * 0.85;
        } else if (lifeFrac > 0.78) {
          alpha = (1 - (lifeFrac - 0.78) / 0.22) * 0.92;
        }
      }

      // 3D airborne tumble foreshortening when falling; flat on water when landed
      const scaleX = p.size * (p.landed ? 1.0 : 0.72 + 0.28 * Math.abs(Math.cos(p.flutterPhase)));
      const scaleY = p.size * (p.landed ? 1.0 : 0.65 + 0.35 * Math.abs(Math.sin(p.flutterPhase * 0.85)));
      const cosR = Math.cos(p.rotation);
      const sinR = Math.sin(p.rotation);
      const renderX = p.x;
      const renderY = p.y - p.altitude * 0.85;
      const z = p.landed ? 0.08 : 0.22;

      vertCursor = this.writeRotatedQuad(
        this.positions,
        this.uvs,
        this.colors,
        this.alphas,
        this.shapes,
        vertCursor,
        renderX,
        renderY,
        scaleX,
        scaleY,
        cosR,
        sinR,
        z,
        p.r,
        p.g,
        p.b,
        alpha,
        p.shape,
      );

      // Soft contact/parallax shadow (skip for winter snowflakes)
      if (this.resolvedSeason !== "winter") {
        const shOffX = 1.6 + p.altitude * 0.24;
        const shOffY = 2.2 + p.altitude * 0.34;
        const shAlpha = alpha * (p.landed ? 0.22 : Math.max(0.06, 0.20 - p.altitude * 0.004));
        shadowCursor = this.writeRotatedQuad(
          this.shadowPositions,
          this.shadowUvs,
          this.shadowColors,
          this.shadowAlphas,
          this.shadowShapes,
          shadowCursor,
          p.x + shOffX,
          p.y + shOffY,
          scaleX * 0.95,
          scaleY * 0.95,
          cosR,
          sinR,
          0.02,
          0.03,
          0.09,
          0.11,
          shAlpha,
          p.shape,
        );
      }
    }

    this.geometry.setDrawRange(0, vertCursor);
    if (vertCursor > 0 || this.lastVertCursor !== 0) {
      this.lastVertCursor = vertCursor;
      if (vertCursor > 0) {
        this.posAttr.clearUpdateRanges();
        this.posAttr.addUpdateRange(0, vertCursor * 3);
        this.posAttr.needsUpdate = true;
        this.uvAttr.clearUpdateRanges();
        this.uvAttr.addUpdateRange(0, vertCursor * 2);
        this.uvAttr.needsUpdate = true;
        this.colAttr.clearUpdateRanges();
        this.colAttr.addUpdateRange(0, vertCursor * 3);
        this.colAttr.needsUpdate = true;
        this.alphaAttr.clearUpdateRanges();
        this.alphaAttr.addUpdateRange(0, vertCursor);
        this.alphaAttr.needsUpdate = true;
        this.shapeAttr.clearUpdateRanges();
        this.shapeAttr.addUpdateRange(0, vertCursor);
        this.shapeAttr.needsUpdate = true;
      }
    }

    this.shadowGeometry.setDrawRange(0, shadowCursor);
    if (shadowCursor > 0 || this.lastShadowCursor !== 0) {
      this.lastShadowCursor = shadowCursor;
      if (shadowCursor > 0) {
        this.shadowPosAttr.clearUpdateRanges();
        this.shadowPosAttr.addUpdateRange(0, shadowCursor * 3);
        this.shadowPosAttr.needsUpdate = true;
        this.shadowUvAttr.clearUpdateRanges();
        this.shadowUvAttr.addUpdateRange(0, shadowCursor * 2);
        this.shadowUvAttr.needsUpdate = true;
        this.shadowColAttr.clearUpdateRanges();
        this.shadowColAttr.addUpdateRange(0, shadowCursor * 3);
        this.shadowColAttr.needsUpdate = true;
        this.shadowAlphaAttr.clearUpdateRanges();
        this.shadowAlphaAttr.addUpdateRange(0, shadowCursor);
        this.shadowAlphaAttr.needsUpdate = true;
        this.shadowShapeAttr.clearUpdateRanges();
        this.shadowShapeAttr.addUpdateRange(0, shadowCursor);
        this.shadowShapeAttr.needsUpdate = true;
      }
    }
  }

  private writeRotatedQuad(
    posBuf: Float32Array,
    uvBuf: Float32Array,
    colBuf: Float32Array,
    alphaBuf: Float32Array,
    shapeBuf: Float32Array,
    cursor: number,
    cx: number,
    cy: number,
    sx: number,
    sy: number,
    cosR: number,
    sinR: number,
    z: number,
    r: number,
    g: number,
    b: number,
    alpha: number,
    shape: number,
  ): number {
    const ux = cosR * sx;
    const uy = sinR * sx;
    const vx = -sinR * sy;
    const vy = cosR * sy;

    const x0 = cx - ux - vx; const y0 = cy - uy - vy;
    const x1 = cx + ux - vx; const y1 = cy + uy - vy;
    const x2 = cx + ux + vx; const y2 = cy + uy + vy;
    const x3 = cx - ux + vx; const y3 = cy - uy + vy;

    let p = cursor * 3;
    let u = cursor * 2;
    let c = cursor * 3;

    posBuf[p++] = x0; posBuf[p++] = y0; posBuf[p++] = z;
    posBuf[p++] = x1; posBuf[p++] = y1; posBuf[p++] = z;
    posBuf[p++] = x2; posBuf[p++] = y2; posBuf[p++] = z;
    posBuf[p++] = x0; posBuf[p++] = y0; posBuf[p++] = z;
    posBuf[p++] = x2; posBuf[p++] = y2; posBuf[p++] = z;
    posBuf[p++] = x3; posBuf[p++] = y3; posBuf[p++] = z;

    uvBuf[u++] = -1; uvBuf[u++] = -1;
    uvBuf[u++] = 1;  uvBuf[u++] = -1;
    uvBuf[u++] = 1;  uvBuf[u++] = 1;
    uvBuf[u++] = -1; uvBuf[u++] = -1;
    uvBuf[u++] = 1;  uvBuf[u++] = 1;
    uvBuf[u++] = -1; uvBuf[u++] = 1;

    for (let i = 0; i < 6; i += 1) {
      colBuf[c++] = r;
      colBuf[c++] = g;
      colBuf[c++] = b;
      alphaBuf[cursor + i] = alpha;
      shapeBuf[cursor + i] = shape;
    }
    return cursor + 6;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.shadowGeometry.dispose();
    this.shadowMaterial.dispose();
  }
}
