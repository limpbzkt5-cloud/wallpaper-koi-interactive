import * as THREE from "three";
import { clamp, wrapAngle, type Vec2 } from "./math";
import type { WeatherPresetId } from "./weather";

export interface WakeNode {
  pos: Vec2;
  forward: Vec2;
  normal: Vec2;
  age: number;
  maxAge: number;
  scale: number;
  speed: number;
  /** Cumulative arc length along the trail for stable, non-sliding shader noise UVs */
  arcLength: number;
  /** Speed-normalized wake intensity in [0, 1] at emission time */
  intensity: number;
  /** True when a spatial jump/gap occurred before this node so ribbons do not bridge across */
  breakBefore: boolean;
}

export interface FoamParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  age: number;
  maxAge: number;
  /** 1 = fine near-stern micro-bubble, 2 = soft Kelvin-edge sparkle */
  phase: 1 | 2 | 3 | 4;
}

export interface BoatWakeUpdateOptions {
  /** Monotonic simulation time in seconds for procedural water shimmer */
  time?: number;
  /** True while the user is dragging the boat */
  isDragging?: boolean;
  /** True while the boat is anchored/stationary */
  isAnchored?: boolean;
}

/**
 * Waterline geometry constants matching the pixel-art Funamori keel contact
 * (`SPRITE_PX_WIDTH = 80`, `SPRITE_PX_HEIGHT = 52`, keel/foam rows y = 46..49, x = 20..60).
 */
export const BOAT_WATERLINE_Y = 15.5;
export const BOAT_KEEL_HALF_LENGTH = 14.72; // 0.23 * BOAT_BASE_WIDTH (64)
export const BOAT_KEEL_HALF_DEPTH = 2.8;

/** Exact Kelvin wake half-angle tangent: tan(arcsin(1/3)) = 1 / (2 * sqrt(2)) ≈ 0.35355339 */
export const KELVIN_TAN_ANGLE = 1 / (2 * Math.SQRT2);

/** FPS-independent viscous drag decay rate for foam micro-bubbles (s^-1) */
export const FOAM_DRAG_RATE = 3.8;

/** Exponential heading smoothing rate (s^-1) preventing abrupt snaps at turns/apices */
const HEADING_SMOOTH_RATE = 5.5;

/** Maximum effective speed used for wake generation while dragging (pond units/s at scale 1) */
export const MAX_DRAG_WAKE_SPEED = 22.0;

const MIN_WAKE_SPEED = 0.6;
const MAX_WAKE_NODES = 64;
const MAX_FOAM_PARTICLES = 64;

// Capacity:
// Each ribbon segment between 2 nodes creates 3 quads = 18 vertices:
// - 1 quad for soft center slipstream (z = 0.02 -> vKind = 0)
// - 2 quads for port & starboard Kelvin V-wake arms (z = 0.03 -> vKind = 1)
// Max ribbon vertices = (MAX_WAKE_NODES - 1) * 18 = 1134
// Micro-bubble vertices = MAX_FOAM_PARTICLES * 6 = 384
// Total = 1518 vertices (down from 3330 in the legacy speedboat wake).
const MAX_VERTICES = (MAX_WAKE_NODES - 1) * 18 + MAX_FOAM_PARTICLES * 6;

interface WakeWeatherPalette {
  crest: readonly [number, number, number];
  trough: readonly [number, number, number];
  alphaScale: number;
}

const WAKE_WEATHER_PALETTES: Record<WeatherPresetId, WakeWeatherPalette> = {
  sunny: {
    crest: [0.95, 0.99, 1.0],
    trough: [0.06, 0.24, 0.22],
    alphaScale: 1.0,
  },
  "deep-clear": {
    crest: [0.90, 0.99, 1.0],
    trough: [0.03, 0.17, 0.22],
    alphaScale: 0.95,
  },
  overcast: {
    crest: [0.84, 0.90, 0.93],
    trough: [0.10, 0.18, 0.21],
    alphaScale: 0.85,
  },
  mist: {
    crest: [0.85, 0.94, 0.95],
    trough: [0.12, 0.24, 0.25],
    alphaScale: 0.80,
  },
  sunset: {
    crest: [1.0, 0.90, 0.78],
    trough: [0.14, 0.13, 0.20],
    alphaScale: 0.95,
  },
  moonlight: {
    crest: [0.74, 0.86, 1.0],
    trough: [0.02, 0.06, 0.14],
    alphaScale: 0.85,
  },
  rain: {
    crest: [0.80, 0.88, 0.92],
    trough: [0.07, 0.15, 0.19],
    alphaScale: 0.78,
  },
};

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes the continuous waterline stern emission point along the boat's submerged keel ellipse.
 * Slides smoothly around the hull waterline through elliptical orbit apices even when sprite
 * `facingLeft` flips instantaneously.
 */
export function computeWaterlineSternPos(
  boatX: number,
  boatY: number,
  dirX: number,
  dirY: number,
  scale: number,
  out: Vec2,
): Vec2 {
  const wlY = boatY + BOAT_WATERLINE_Y * scale;
  out.x = boatX - BOAT_KEEL_HALF_LENGTH * scale * dirX;
  out.y = wlY - BOAT_KEEL_HALF_DEPTH * scale * dirY;
  return out;
}

/**
 * Exact analytical exponential-drag step for a foam particle:
 *   v(t + dt) = v(t) * exp(-k * dt)
 *   x(t + dt) = x(t) + v(t) * (1 - exp(-k * dt)) / k
 * Guarantees identical velocity and position across arbitrary frame rates (20/30/60/144 FPS).
 */
export function integrateFoamDrag(
  particle: FoamParticle,
  dt: number,
  dragRate: number = FOAM_DRAG_RATE,
): void {
  if (dt <= 0) return;
  const decay = Math.exp(-dragRate * dt);
  const dispScale = dragRate > 1e-6 ? (1 - decay) / dragRate : dt;
  particle.x += particle.vx * dispScale;
  particle.y += particle.vy * dispScale;
  particle.vx *= decay;
  particle.vy *= decay;
}

export class BoatWakeTrail {
  public readonly mesh: THREE.Mesh;
  public readonly geometry: THREE.BufferGeometry;
  public readonly material: THREE.ShaderMaterial;

  private readonly nodes: WakeNode[] = [];
  private readonly foamParticles: FoamParticle[] = [];
  private readonly nodePool: WakeNode[] = [];
  private readonly foamPool: FoamParticle[] = [];

  private readonly lastEmitPos: Vec2 = { x: 0, y: 0 };
  private hasLastEmitPos = false;
  private smoothHeading = 0;
  private hasSmoothHeading = false;
  private cumulativeArcLength = 0;
  private pendingBreak = true;
  private foamAcc = 0;
  private localTime = 0;

  // Pre-allocated flat buffers for zero-allocation GPU streaming
  private readonly positions = new Float32Array(MAX_VERTICES * 3);
  private readonly colors = new Float32Array(MAX_VERTICES * 4);
  private readonly uvs = new Float32Array(MAX_VERTICES * 2);

  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly uCrestColor = new THREE.Color(0.95, 0.99, 1.0);
  private readonly uTroughColor = new THREE.Color(0.06, 0.24, 0.22);
  private lastVertCursor = -1;

  public constructor() {
    this.geometry = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.colAttr = new THREE.BufferAttribute(this.colors, 4);
    this.uvAttr = new THREE.BufferAttribute(this.uvs, 2);

    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry.setAttribute("position", this.posAttr);
    this.geometry.setAttribute("color", this.colAttr);
    this.geometry.setAttribute("uv", this.uvAttr);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uCrestColor: { value: this.uCrestColor },
        uTroughColor: { value: this.uTroughColor },
      },
      vertexShader: /* glsl */ `
        attribute vec4 color;
        varying vec4 vColor;
        varying vec2 vUv;
        varying float vKind;

        void main() {
          vColor = color;
          vUv = uv;
          // Encoded layer kind via z: 0.02 = slipstream (0), 0.03 = Kelvin arm (1), 0.04 = bubble (2)
          vKind = clamp((position.z - 0.02) * 100.0, 0.0, 2.0);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;

        uniform float uTime;
        uniform vec3 uCrestColor;
        uniform vec3 uTroughColor;

        varying vec4 vColor;
        varying vec2 vUv;
        varying float vKind;

        float valueNoise(vec2 p) {
          vec2 cell = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          // Evaluate each integer corner dot product independently so adjacent
          // cells produce bit-identical float32 hashes along shared borders.
          vec4 d = vec4(
            dot(cell, vec2(127.1, 311.7)),
            dot(cell + vec2(1.0, 0.0), vec2(127.1, 311.7)),
            dot(cell + vec2(0.0, 1.0), vec2(127.1, 311.7)),
            dot(cell + vec2(1.0, 1.0), vec2(127.1, 311.7))
          );
          vec4 h = fract(sin(d) * 43758.5453);
          return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
        }

        void main() {
          if (vKind > 1.5) {
            // Fine translucent trailing micro-bubble
            float dist = length(vUv - vec2(0.5));
            float circle = 1.0 - smoothstep(0.18, 0.50, dist);
            float alpha = vColor.a * circle;
            if (alpha <= 0.004) discard;
            gl_FragColor = vec4(uCrestColor, alpha);
            return;
          }

          float along = vUv.x;
          float across = vUv.y;

          if (vKind > 0.5) {
            // Slender Kelvin V-wake arm: subtle inner trough + thin rippled outer crest
            float n1 = valueNoise(vec2(along * 0.24 - uTime * 0.35, across * 3.4));
            float n2 = valueNoise(vec2(along * 0.58 + uTime * 0.22, across * 6.0 + 7.3));
            float ripple = (n1 * 0.65 + n2 * 0.35) - 0.5;

            float warpedAcross = across + ripple * 0.16;
            float edgeFade =
              smoothstep(0.0, 0.16, across) * (1.0 - smoothstep(0.84, 1.0, across));

            // Thin diverging wave crest toward outer edge (~0.62)
            float crestDist = (warpedAcross - 0.62) / 0.17;
            float crest = exp(-(crestDist * crestDist)) * (0.76 + 0.34 * n1);

            // Delicate secondary inner ripple (~0.44)
            float subDist = (warpedAcross - 0.44) / 0.13;
            float subCrest = exp(-(subDist * subDist)) * (0.20 + 0.18 * n2);

            // Subtle shadowed wave trough hugging inner slope (~0.29)
            float troughDist = (warpedAcross - 0.29) / 0.18;
            float trough = exp(-(troughDist * troughDist)) * 0.36;

            float brightPart = crest + subCrest;
            float totalWeight = (brightPart + trough) * edgeFade;
            float alpha = clamp(totalWeight * vColor.a, 0.0, 0.72);
            if (alpha <= 0.004) discard;

            float mixRatio = brightPart / max(brightPart + trough, 0.001);
            vec3 outColor = mix(uTroughColor, uCrestColor, mixRatio);
            gl_FragColor = vec4(outColor, alpha);
            return;
          }

          // Soft translucent center slipstream behind keel
          float nFlow = valueNoise(vec2(along * 0.18 - uTime * 0.28, across * 2.6 + 3.1));
          float nFine = valueNoise(vec2(along * 0.48 + uTime * 0.18, across * 5.2 - 4.7));
          float centerMask = sin(clamp(across, 0.0, 1.0) * 3.14159265);
          centerMask *= centerMask;
          float streak = 0.50 + 0.50 * (nFlow * 0.65 + nFine * 0.35);
          float alpha = vColor.a * centerMask * streak;
          if (alpha <= 0.004) discard;

          vec3 slipColor = mix(uTroughColor, uCrestColor, 0.58 + 0.28 * nFine);
          gl_FragColor = vec4(slipColor, alpha);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8; // Above water surface (0), beneath boat hull (20)
  }

  /**
   * Per-frame hydrodynamic wake simulation:
   * 1. Smooth velocity heading & enforce state-aware speed bounds (anchored/dragging)
   * 2. Emit continuous waterline Kelvin nodes with cumulative arc-length UVs
   * 3. Emit and integrate sparse trailing micro-bubbles with FPS-independent exponential drag
   * 4. Stream ribbons and micro-bubbles into pre-allocated GPU buffers
   */
  public update(
    dt: number,
    _boatPos: Vec2,
    _bowPos: Vec2,
    sternPos: Vec2,
    velocity: Vec2,
    scale: number,
    weatherId: WeatherPresetId = "sunny",
    options?: BoatWakeUpdateOptions,
  ): void {
    if (scale <= 0.001) {
      this.clear();
      return;
    }

    const safeDt = dt > 0 ? dt : 0;
    this.localTime = options?.time !== undefined ? options.time : this.localTime + safeDt;
    this.material.uniforms.uTime.value = this.localTime;

    const isAnchored = options?.isAnchored === true;
    const isDragging = options?.isDragging === true;

    const rawSpeed = Math.sqrt(velocity.x * velocity.x + velocity.y * velocity.y);
    const maxSpeed = isDragging ? MAX_DRAG_WAKE_SPEED * Math.max(0.5, scale) : Number.POSITIVE_INFINITY;
    const effectiveSpeed = isAnchored ? 0 : Math.min(rawSpeed, maxSpeed);

    // 1. Emit continuous Kelvin wake nodes when boat is gliding
    if (!isAnchored && effectiveSpeed >= MIN_WAKE_SPEED) {
      const targetAngle = Math.atan2(velocity.y, velocity.x);
      if (!this.hasSmoothHeading) {
        this.smoothHeading = targetAngle;
        this.hasSmoothHeading = true;
      } else if (safeDt > 0) {
        const blend = 1 - Math.exp(-HEADING_SMOOTH_RATE * safeDt);
        this.smoothHeading = wrapAngle(
          this.smoothHeading + wrapAngle(targetAngle - this.smoothHeading) * blend,
        );
      }

      const fwdX = Math.cos(this.smoothHeading);
      const fwdY = Math.sin(this.smoothHeading);
      const normX = -fwdY;
      const normY = fwdX;
      const speedIntensity = smoothstep(MIN_WAKE_SPEED, 12.0, effectiveSpeed);

      let shouldEmit = false;
      let distMoved = 0;
      let breakBefore = this.pendingBreak;

      if (!this.hasLastEmitPos) {
        shouldEmit = true;
        breakBefore = true;
      } else {
        const dx = sternPos.x - this.lastEmitPos.x;
        const dy = sternPos.y - this.lastEmitPos.y;
        distMoved = Math.sqrt(dx * dx + dy * dy);
        const maxContinuousStep = 14.0 * Math.max(0.5, scale);
        if (distMoved > maxContinuousStep) {
          // Teleport or drag-start discontinuity: start a fresh ribbon cleanly without bridging
          shouldEmit = true;
          breakBefore = true;
          distMoved = 0;
        } else if (distMoved >= Math.max(1.1, 1.6 * scale)) {
          shouldEmit = true;
        }
      }

      if (shouldEmit) {
        this.lastEmitPos.x = sternPos.x;
        this.lastEmitPos.y = sternPos.y;
        this.hasLastEmitPos = true;
        this.pendingBreak = false;
        this.cumulativeArcLength += distMoved;

        const node = this.acquireNode();
        node.pos.x = sternPos.x;
        node.pos.y = sternPos.y;
        node.forward.x = fwdX;
        node.forward.y = fwdY;
        node.normal.x = normX;
        node.normal.y = normY;
        node.age = 0;
        node.maxAge = 4.0 + 2.0 * speedIntensity;
        node.scale = scale;
        node.speed = effectiveSpeed;
        node.arcLength = this.cumulativeArcLength;
        node.intensity = speedIntensity;
        node.breakBefore = breakBefore;
        this.nodes.push(node);
      }

      // 2. Sparse, delicate trailing micro-bubbles behind the wooden stern
      const foamRate = (4.0 + 12.0 * speedIntensity) * (isDragging ? 0.85 : 1.0);
      this.foamAcc += safeDt * foamRate;
      if (this.foamAcc > 4.0) this.foamAcc = 4.0;

      while (this.foamAcc >= 1.0) {
        this.foamAcc -= 1.0;
        const isEdgeSparkle = Math.random() < 0.35;
        const side = Math.random() < 0.5 ? 1 : -1;
        const lateralOffset = isEdgeSparkle
          ? side * (1.8 + Math.random() * 1.4) * scale
          : (Math.random() - 0.5) * 2.2 * scale;
        const fanAngle = isEdgeSparkle
          ? side * (0.24 + Math.random() * 0.14)
          : (Math.random() - 0.5) * 0.14;
        const baseSpeed = (isEdgeSparkle ? 1.4 + Math.random() * 0.9 : 1.0 + Math.random() * 0.8) * scale;
        const size = (isEdgeSparkle ? 0.55 + Math.random() * 0.35 : 0.45 + Math.random() * 0.30) * scale;
        const maxAge = isEdgeSparkle ? 0.85 + Math.random() * 0.45 : 0.60 + Math.random() * 0.40;

        this.spawnMicroBubble(
          isEdgeSparkle ? 2 : 1,
          sternPos.x + normX * lateralOffset,
          sternPos.y + normY * lateralOffset,
          fwdX,
          fwdY,
          fanAngle,
          baseSpeed,
          size,
          maxAge,
        );
      }
    } else {
      // Stationary / anchored: stop emitting and mark break so resuming won't stretch across stale tail
      this.hasLastEmitPos = false;
      this.pendingBreak = true;
      this.foamAcc = 0;
    }

    // 3. Age and compact trail nodes in place (FIFO order preserved, retired nodes pooled)
    let writeNodeIdx = 0;
    for (let i = 0; i < this.nodes.length; i += 1) {
      const node = this.nodes[i];
      node.age += safeDt;
      if (node.age >= node.maxAge) {
        this.nodePool.push(node);
      } else {
        this.nodes[writeNodeIdx++] = node;
      }
    }
    this.nodes.length = writeNodeIdx;

    // 4. Age and integrate micro-bubbles with FPS-independent analytical exponential drag
    let writeFoamIdx = 0;
    for (let i = 0; i < this.foamParticles.length; i += 1) {
      const p = this.foamParticles[i];
      p.age += safeDt;
      if (p.age >= p.maxAge) {
        this.foamPool.push(p);
        continue;
      }
      integrateFoamDrag(p, safeDt, FOAM_DRAG_RATE);
      this.foamParticles[writeFoamIdx++] = p;
    }
    this.foamParticles.length = writeFoamIdx;

    // 5. Stream updated ribbons and micro-bubbles to GPU
    this.commitGeometry(weatherId);
  }

  private acquireNode(): WakeNode {
    if (this.nodes.length >= MAX_WAKE_NODES) {
      const oldest = this.nodes.shift()!;
      return oldest;
    }
    const recycled = this.nodePool.pop();
    if (recycled) return recycled;
    return {
      pos: { x: 0, y: 0 },
      forward: { x: 1, y: 0 },
      normal: { x: 0, y: 1 },
      age: 0,
      maxAge: 4.5,
      scale: 1,
      speed: 0,
      arcLength: 0,
      intensity: 0,
      breakBefore: false,
    };
  }

  private spawnMicroBubble(
    phase: 1 | 2,
    originX: number,
    originY: number,
    fwdX: number,
    fwdY: number,
    fanAngleRad: number,
    baseSpeed: number,
    size: number,
    maxAge: number,
  ): void {
    let p: FoamParticle;
    if (this.foamParticles.length >= MAX_FOAM_PARTICLES) {
      p = this.foamParticles.shift()!;
    } else {
      const recycled = this.foamPool.pop();
      p = recycled ?? {
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        size: 0.5,
        age: 0,
        maxAge: 1,
        phase: 1,
      };
    }

    const bx = -fwdX;
    const by = -fwdY;
    const cos = Math.cos(fanAngleRad);
    const sin = Math.sin(fanAngleRad);
    const dvx = bx * cos - by * sin;
    const dvy = bx * sin + by * cos;
    const jitter = 0.14 * baseSpeed;
    const speed = baseSpeed * (0.85 + Math.random() * 0.30);

    p.x = originX;
    p.y = originY;
    p.vx = dvx * speed + (Math.random() - 0.5) * jitter;
    p.vy = dvy * speed + (Math.random() - 0.5) * jitter;
    p.size = size;
    p.age = 0;
    p.maxAge = maxAge;
    p.phase = phase;
    this.foamParticles.push(p);
  }

  private writeRibbonQuad(
    vertCursor: number,
    x0: number, y0: number,
    x1: number, y1: number,
    x2: number, y2: number,
    x3: number, y3: number,
    a0: number, a1: number, a2: number, a3: number,
    uAlongA: number,
    uAlongB: number,
    z: number,
  ): number {
    if (vertCursor + 6 > MAX_VERTICES) return vertCursor;
    const pos = this.positions;
    const col = this.colors;
    const uv = this.uvs;
    let p = vertCursor * 3;
    let c = vertCursor * 4;
    let u = vertCursor * 2;

    // Quad vertices: 0=(A, across=0), 1=(A, across=1), 2=(B, across=1), 3=(B, across=0)
    pos[p++] = x0; pos[p++] = y0; pos[p++] = z;
    pos[p++] = x1; pos[p++] = y1; pos[p++] = z;
    pos[p++] = x2; pos[p++] = y2; pos[p++] = z;
    pos[p++] = x0; pos[p++] = y0; pos[p++] = z;
    pos[p++] = x2; pos[p++] = y2; pos[p++] = z;
    pos[p++] = x3; pos[p++] = y3; pos[p++] = z;

    col[c++] = 1; col[c++] = 1; col[c++] = 1; col[c++] = a0;
    col[c++] = 1; col[c++] = 1; col[c++] = 1; col[c++] = a1;
    col[c++] = 1; col[c++] = 1; col[c++] = 1; col[c++] = a2;
    col[c++] = 1; col[c++] = 1; col[c++] = 1; col[c++] = a0;
    col[c++] = 1; col[c++] = 1; col[c++] = 1; col[c++] = a2;
    col[c++] = 1; col[c++] = 1; col[c++] = 1; col[c++] = a3;

    uv[u++] = uAlongA; uv[u++] = 0.0;
    uv[u++] = uAlongA; uv[u++] = 1.0;
    uv[u++] = uAlongB; uv[u++] = 1.0;
    uv[u++] = uAlongA; uv[u++] = 0.0;
    uv[u++] = uAlongB; uv[u++] = 1.0;
    uv[u++] = uAlongB; uv[u++] = 0.0;

    return vertCursor + 6;
  }

  private commitGeometry(weatherId: WeatherPresetId): void {
    const palette = WAKE_WEATHER_PALETTES[weatherId] ?? WAKE_WEATHER_PALETTES.sunny;
    this.uCrestColor.setRGB(palette.crest[0], palette.crest[1], palette.crest[2]);
    this.uTroughColor.setRGB(palette.trough[0], palette.trough[1], palette.trough[2]);
    const alphaScale = palette.alphaScale;

    let vertCursor = 0;
    const n = this.nodes.length;

    // A. Hydrodynamic Kelvin V-wake arms (port & starboard) + soft center slipstream
    if (n >= 2) {
      for (let i = 0; i < n - 1; i += 1) {
        const nA = this.nodes[i];
        const nB = this.nodes[i + 1];
        if (nB.breakBefore) continue;

        const sdx = nA.pos.x - nB.pos.x;
        const sdy = nA.pos.y - nB.pos.y;
        const maxJump = 14.0 * Math.max(0.5, Math.max(nA.scale, nB.scale));
        if (sdx * sdx + sdy * sdy > maxJump * maxJump) continue;

        const tA = clamp(nA.age / nA.maxAge, 0, 1);
        const tB = clamp(nB.age / nB.maxAge, 0, 1);

        // Smooth attach ramp near stern + quadratic fade-out at tail
        const headA = clamp(0.32 + 0.68 * (nA.age / 0.35), 0, 1);
        const headB = clamp(0.32 + 0.68 * (nB.age / 0.35), 0, 1);
        const tailA = (1 - tA) * (1 - tA);
        const tailB = (1 - tB) * (1 - tB);

        const envA = (0.35 + 0.65 * nA.intensity) * headA * tailA * alphaScale;
        const envB = (0.35 + 0.65 * nB.intensity) * headB * tailB * alphaScale;
        if (envA <= 0.004 && envB <= 0.004) continue;

        const sA = nA.scale;
        const sB = nB.scale;

        // Kelvin cone arm centerlines expanding at tan(19.47 deg) from hull waterline sides
        const effSpeedA = Math.min(nA.speed, 18.0 * sA);
        const effSpeedB = Math.min(nB.speed, 18.0 * sB);
        const armCenterA = 2.2 * sA + KELVIN_TAN_ANGLE * effSpeedA * Math.pow(nA.age, 0.92);
        const armCenterB = 2.2 * sB + KELVIN_TAN_ANGLE * effSpeedB * Math.pow(nB.age, 0.92);

        // Slender arm half-width broadening gently as diverging waves disperse
        const armHalfWA = (1.35 + 2.35 * Math.pow(tA, 0.70)) * sA;
        const armHalfWB = (1.35 + 2.35 * Math.pow(tB, 0.70)) * sB;

        const innerA = Math.max(0.2 * sA, armCenterA - armHalfWA);
        const outerA = armCenterA + armHalfWA;
        const innerB = Math.max(0.2 * sB, armCenterB - armHalfWB);
        const outerB = armCenterB + armHalfWB;

        const slipHalfWA = (1.6 + 2.2 * Math.pow(tA, 0.65)) * sA;
        const slipHalfWB = (1.6 + 2.2 * Math.pow(tB, 0.65)) * sB;

        const cAx = nA.pos.x; const cAy = nA.pos.y;
        const cBx = nB.pos.x; const cBy = nB.pos.y;
        const nAx = nA.normal.x; const nAy = nA.normal.y;
        const nBx = nB.normal.x; const nBy = nB.normal.y;

        const uA = nA.arcLength;
        const uB = nB.arcLength;

        // 1. Soft center slipstream (z = 0.02 -> vKind = 0)
        const slipAlphaA = envA * 0.24;
        const slipAlphaB = envB * 0.24;
        vertCursor = this.writeRibbonQuad(
          vertCursor,
          cAx - nAx * slipHalfWA, cAy - nAy * slipHalfWA,
          cAx + nAx * slipHalfWA, cAy + nAy * slipHalfWA,
          cBx + nBx * slipHalfWB, cBy + nBy * slipHalfWB,
          cBx - nBx * slipHalfWB, cBy - nBy * slipHalfWB,
          slipAlphaA, slipAlphaA, slipAlphaB, slipAlphaB,
          uA, uB,
          0.02,
        );

        // 2. Port Kelvin V-wake arm: across 0 = inner trough edge, across 1 = outer crest edge (z = 0.03)
        const armAlphaA = envA * 0.62;
        const armAlphaB = envB * 0.62;
        vertCursor = this.writeRibbonQuad(
          vertCursor,
          cAx + nAx * innerA, cAy + nAy * innerA,
          cAx + nAx * outerA, cAy + nAy * outerA,
          cBx + nBx * outerB, cBy + nBy * outerB,
          cBx + nBx * innerB, cBy + nBy * innerB,
          armAlphaA, armAlphaA, armAlphaB, armAlphaB,
          uA, uB,
          0.03,
        );

        // 3. Starboard Kelvin V-wake arm (mirrored across 0 = inner, 1 = outer)
        vertCursor = this.writeRibbonQuad(
          vertCursor,
          cAx - nAx * innerA, cAy - nAy * innerA,
          cAx - nAx * outerA, cAy - nAy * outerA,
          cBx - nBx * outerB, cBy - nBy * outerB,
          cBx - nBx * innerB, cBy - nBy * innerB,
          armAlphaA, armAlphaA, armAlphaB, armAlphaB,
          uA, uB,
          0.03,
        );
      }
    }

    // B. Sparse fine trailing micro-bubbles (z = 0.04 -> vKind = 2)
    const pos = this.positions;
    const col = this.colors;
    const uv = this.uvs;
    for (let i = 0; i < this.foamParticles.length; i += 1) {
      if (vertCursor + 6 > MAX_VERTICES) break;
      const p = this.foamParticles[i];
      const lifeT = clamp(p.age / p.maxAge, 0, 1);
      const radius = p.size * (0.70 + Math.sin(lifeT * Math.PI) * 0.40);
      const baseAlpha = p.phase === 1 ? 0.36 : 0.28;
      const fade = (1 - lifeT) * (1 - lifeT);
      const alpha = baseAlpha * fade * alphaScale;
      if (alpha <= 0.004) continue;

      const x0 = p.x - radius;
      const x1 = p.x + radius;
      const y0 = p.y - radius;
      const y1 = p.y + radius;
      let pi = vertCursor * 3;
      let ci = vertCursor * 4;
      let ui = vertCursor * 2;

      pos[pi++] = x0; pos[pi++] = y0; pos[pi++] = 0.04;
      pos[pi++] = x1; pos[pi++] = y0; pos[pi++] = 0.04;
      pos[pi++] = x1; pos[pi++] = y1; pos[pi++] = 0.04;
      pos[pi++] = x0; pos[pi++] = y0; pos[pi++] = 0.04;
      pos[pi++] = x1; pos[pi++] = y1; pos[pi++] = 0.04;
      pos[pi++] = x0; pos[pi++] = y1; pos[pi++] = 0.04;

      for (let k = 0; k < 6; k += 1) {
        col[ci++] = 1; col[ci++] = 1; col[ci++] = 1; col[ci++] = alpha;
      }

      uv[ui++] = 0.0; uv[ui++] = 0.0;
      uv[ui++] = 1.0; uv[ui++] = 0.0;
      uv[ui++] = 1.0; uv[ui++] = 1.0;
      uv[ui++] = 0.0; uv[ui++] = 0.0;
      uv[ui++] = 1.0; uv[ui++] = 1.0;
      uv[ui++] = 0.0; uv[ui++] = 1.0;

      vertCursor += 6;
    }

    this.geometry.setDrawRange(0, vertCursor);
    if (vertCursor === 0 && this.lastVertCursor === 0) return;
    this.lastVertCursor = vertCursor;
    if (vertCursor === 0) return;

    this.posAttr.clearUpdateRanges();
    this.posAttr.addUpdateRange(0, vertCursor * 3);
    this.posAttr.needsUpdate = true;

    this.colAttr.clearUpdateRanges();
    this.colAttr.addUpdateRange(0, vertCursor * 4);
    this.colAttr.needsUpdate = true;

    this.uvAttr.clearUpdateRanges();
    this.uvAttr.addUpdateRange(0, vertCursor * 2);
    this.uvAttr.needsUpdate = true;
  }

  public clear(): void {
    for (let i = 0; i < this.nodes.length; i += 1) this.nodePool.push(this.nodes[i]);
    this.nodes.length = 0;
    for (let i = 0; i < this.foamParticles.length; i += 1) this.foamPool.push(this.foamParticles[i]);
    this.foamParticles.length = 0;
    this.hasLastEmitPos = false;
    this.hasSmoothHeading = false;
    this.pendingBreak = true;
    this.foamAcc = 0;
    this.lastVertCursor = 0;
    this.geometry.setDrawRange(0, 0);
  }

  public getNodes(): readonly WakeNode[] {
    return this.nodes;
  }

  public getFoamParticles(): readonly FoamParticle[] {
    return this.foamParticles;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
