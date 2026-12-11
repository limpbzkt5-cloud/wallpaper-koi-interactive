import * as THREE from "three";
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  MAX_RIPPLES,
  RIPPLES,
  WATER,
} from "./config";
import type { RippleType } from "./ripple-system";
import { School } from "./school";

function glslSmoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Precomputes pixel-invariant ripple parameters on CPU so the full-screen
 * fragment shader avoids per-pixel profile branching, smoothstep, and decay math.
 * Returns true when the ripple contributes a non-zero displacement.
 */
export function packWaterRippleUniform(
  out: THREE.Vector4,
  sharpnessOut: Float32Array,
  index: number,
  centerX: number,
  centerY: number,
  age: number,
  strength: number,
  profile: (typeof RIPPLES.types)[RippleType],
): boolean {
  const lifetime = Math.max(profile.lifetime, 0.001);
  const clampedStrength = Math.min(1.999, Math.max(0, strength));
  const fade = 1 - glslSmoothstep(lifetime * profile.fadeStart, lifetime, age);
  const life = Math.min(1, Math.max(0, age / lifetime));
  const amplitude =
    fade * clampedStrength * (1 - life * profile.strengthDecay) * profile.distortion;
  if (Math.abs(amplitude) <= 1e-6) return false;
  const radius = profile.startRadius + age * profile.expansionSpeed;
  out.set(centerX, centerY, radius, amplitude);
  sharpnessOut[index] = profile.bandSharpness;
  return true;
}

const vertexShader = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  precision highp float;

  #define MAX_RIPPLES ${MAX_RIPPLES}

  uniform sampler2D uUnderwater;
  uniform sampler2D uDisturbance;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform int uRippleCount;
  uniform vec4 uRipples[MAX_RIPPLES];
  uniform float uRippleSharpness[MAX_RIPPLES];
  uniform vec3 uColorTint;
  uniform float uClarity;
  uniform float uShowCurrentEffect;
  uniform float uLargeCellSize;
  uniform float uLargeCurrentOpacity;
  uniform float uSecondaryLargeCellSize;
  uniform float uSecondaryLargeCurrentOpacity;
  uniform float uDetailCellSize;
  uniform float uDetailCurrentOpacity;
  uniform vec3 uLargeCurrentColor;
  uniform vec3 uLargeCurrentCoreColor;
  uniform vec3 uSecondaryLargeCurrentColor;
  uniform vec3 uSecondaryLargeCurrentCoreColor;
  uniform vec3 uDetailCurrentColor;
  uniform vec3 uDetailCurrentCoreColor;
  uniform float uCurrentAmplitude;
  uniform vec2 uWaveDirectionA;
  uniform vec2 uWaveDirectionB;
  uniform vec2 uWaveDirectionC;
  uniform vec3 uWaveFrequency;
  uniform vec3 uWaveSpeed;
  uniform vec3 uWaveStrength;
  uniform float uLargeCurrentTime;
  uniform float uSecondaryLargeCurrentTime;
  uniform float uDetailCurrentTime;
  varying vec2 vUv;

  vec2 hash22(vec2 point) {
    vec2 value = vec2(
      dot(point, vec2(127.1, 311.7)),
      dot(point, vec2(269.5, 183.3))
    );
    return fract(sin(value) * 43758.5453);
  }

  float hash21x(vec2 point) {
    return fract(sin(dot(point, vec2(127.1, 311.7))) * 43758.5453);
  }

  float valueNoise(vec2 point) {
    vec2 cell = floor(point);
    vec2 local = fract(point);
    local = local * local * (3.0 - 2.0 * local);

    // Evaluate each integer corner dot product independently to preserve exact
    // float32 C0 continuity across shared cell edges before chaotic sin() hashing.
    vec4 d = vec4(
      dot(cell, vec2(127.1, 311.7)),
      dot(cell + vec2(1.0, 0.0), vec2(127.1, 311.7)),
      dot(cell + vec2(0.0, 1.0), vec2(127.1, 311.7)),
      dot(cell + vec2(1.0, 1.0), vec2(127.1, 311.7))
    );
    vec4 h = fract(sin(d) * 43758.5453);
    return mix(
      mix(h.x, h.y, local.x),
      mix(h.z, h.w, local.x),
      local.y
    );
  }

  vec2 warpWater(vec2 pixel) {
    float warpX = valueNoise(pixel * 0.010);
    float warpY = valueNoise(pixel * 0.012 + vec2(19.4, 7.8));
    float smallWarpX = valueNoise(
      pixel * 0.022 + vec2(31.8, -12.1)
    );
    float smallWarpY = valueNoise(
      pixel * 0.019 + vec2(-8.2, 26.6)
    );

    vec2 broadBend = vec2(
      sin(pixel.y * 0.025 + warpY * 5.2),
      cos(pixel.x * 0.022 + warpX * 5.6)
    );
    vec2 smallBend = vec2(
      sin((pixel.x + pixel.y) * 0.034 + smallWarpY * 4.8),
      cos((pixel.x - pixel.y) * 0.030 + smallWarpX * 5.1)
    );
    return pixel
      + (vec2(warpX, warpY) - 0.5) * 48.0
      + (vec2(smallWarpX, smallWarpY) - 0.5) * 18.0
      + broadBend * 11.0
      + smallBend * 4.5;
  }

  float cellularBorderDistance(vec2 point) {
    vec2 cell = floor(point);
    vec2 local = fract(point);
    // Compare squared normalized distances in the 3x3 loop; only 2 sqrts at the end.
    float nearestSq = 100.0;
    float secondNearestSq = 100.0;

    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 neighbour = vec2(float(x), float(y));
        vec2 cellNeighbor = cell + neighbour;
        vec2 seed = hash22(cellNeighbor);
        vec2 animatedPoint = 0.5 + 0.32 * sin(6.2831853 * seed);
        vec2 pointDelta = neighbour + animatedPoint - local;
        float influence = mix(
          0.68,
          1.38,
          hash21x(cellNeighbor + vec2(41.7, 13.2))
        );
        float distSq = dot(pointDelta, pointDelta) / (influence * influence);
        if (distSq < nearestSq) {
          secondNearestSq = nearestSq;
          nearestSq = distSq;
        } else if (distSq < secondNearestSq) {
          secondNearestSq = distSq;
        }
      }
    }

    return sqrt(secondNearestSq) - sqrt(nearestSq);
  }

  vec2 directionalWaveOffset(vec3 basePhase, float time, float waveScale) {
    vec3 s = sin(basePhase - time * uWaveSpeed) * uWaveStrength;
    return (
      uWaveDirectionA * s.x
      + uWaveDirectionB * s.y
      + uWaveDirectionC * s.z
    ) * waveScale;
  }

  void main() {
    vec2 invResolution = 1.0 / uResolution;
    vec2 pixel = vec2(vUv.x * uResolution.x, (1.0 - vUv.y) * uResolution.y);
    vec2 pixelDisplacement = vec2(
      sin(pixel.y * 0.051 + uTime * 0.31) + sin(pixel.y * 0.017 - uTime * 0.19),
      cos(pixel.x * 0.043 - uTime * 0.23) + sin(pixel.x * 0.014 + uTime * 0.16)
    ) * 0.13;

    for (int index = 0; index < MAX_RIPPLES; index++) {
      if (index >= uRippleCount) break;

      vec4 ripple = uRipples[index];
      vec2 delta = pixel - ripple.xy;
      float distanceToCenter = length(delta);
      float signedDistance = distanceToCenter - ripple.z;
      float weight = exp(-abs(signedDistance) * uRippleSharpness[index]) * ripple.w;
      float scale = (signedDistance < 0.0 ? -weight : weight) / max(distanceToCenter, 0.001);
      pixelDisplacement += vec2(delta.x, -delta.y) * scale;
    }

    vec2 localDisturbance = texture2D(uDisturbance, vUv).xy;
    pixelDisplacement += vec2(localDisturbance.x, -localDisturbance.y);

    vec2 sampleUv = clamp(vUv + pixelDisplacement * invResolution, vec2(0.002), vec2(0.998));
    vec3 color = texture2D(uUnderwater, sampleUv).rgb;

    color *= uColorTint;

    float invClarity = 1.0 - uClarity;
    float largeWeight = uLargeCurrentOpacity * invClarity;
    float secondaryWeight = uSecondaryLargeCurrentOpacity * invClarity;
    float detailWeight = uDetailCurrentOpacity * invClarity;

    if (
      uShowCurrentEffect > 0.5
      && (largeWeight > 0.0001 || secondaryWeight > 0.0001 || detailWeight > 0.0001)
    ) {
      vec2 distortedUv = vec2(sampleUv.x, 1.0 - sampleUv.y);
      vec2 distortedPixel = distortedUv * uResolution;
      float aspect = uResolution.x * invResolution.y;
      vec2 centered = (distortedUv - 0.5) * vec2(aspect, 1.0);
      vec3 basePhase = vec3(
        dot(centered, uWaveDirectionA),
        dot(centered, uWaveDirectionB),
        dot(centered, uWaveDirectionC)
      ) * uWaveFrequency;
      float waveScale = uCurrentAmplitude * uResolution.y;

      vec2 largeOffset = directionalWaveOffset(
        basePhase,
        uLargeCurrentTime,
        waveScale
      );
      vec2 warpedPixel = warpWater(distortedPixel + largeOffset);

      if (largeWeight > 0.0001) {
        float largeBorder = cellularBorderDistance(
          warpedPixel / max(uLargeCellSize, 0.001)
        );
        float largeWidthNoise = valueNoise(warpedPixel * 0.018 + vec2(3.7, 11.2));
        float largeVein = 1.0 - smoothstep(
          0.032 + largeWidthNoise * 0.010,
          0.125 + largeWidthNoise * 0.022,
          largeBorder
        );
        float largeCore = 1.0 - smoothstep(0.010, 0.052, largeBorder);
        color +=
          (largeVein * uLargeCurrentColor + largeCore * uLargeCurrentCoreColor)
          * largeWeight;
      }

      if (secondaryWeight > 0.0001) {
        vec2 secondaryLargePixel =
          warpedPixel
          + directionalWaveOffset(basePhase, uSecondaryLargeCurrentTime, waveScale)
          - largeOffset;
        float secondaryLargeBorder = cellularBorderDistance(
          secondaryLargePixel / max(uSecondaryLargeCellSize, 0.001)
          + vec2(5.2, 8.4)
        );
        float secondaryLargeWidthNoise = valueNoise(
          secondaryLargePixel * 0.015 + vec2(17.6, -6.8)
        );
        float secondaryLargeVein = 1.0 - smoothstep(
          0.032 + secondaryLargeWidthNoise * 0.010,
          0.125 + secondaryLargeWidthNoise * 0.022,
          secondaryLargeBorder
        );
        float secondaryLargeCore =
          1.0 - smoothstep(0.010, 0.052, secondaryLargeBorder);
        color +=
          (
            secondaryLargeVein * uSecondaryLargeCurrentColor
            + secondaryLargeCore * uSecondaryLargeCurrentCoreColor
          ) * secondaryWeight;
      }

      if (detailWeight > 0.0001) {
        vec2 detailPixel =
          warpedPixel
          + directionalWaveOffset(basePhase, uDetailCurrentTime, waveScale)
          - largeOffset;
        float detailRegion = smoothstep(
          0.48,
          0.75,
          valueNoise(detailPixel * 0.008 + vec2(-5.1, 17.8))
        );
        if (detailRegion > 0.0) {
          float detailBorder = cellularBorderDistance(
            detailPixel / max(uDetailCellSize, 0.001) + vec2(9.6, 4.3)
          );
          float detailVein =
            (1.0 - smoothstep(0.030, 0.105, detailBorder)) * detailRegion;
          float detailCore =
            (1.0 - smoothstep(0.008, 0.043, detailBorder)) * detailRegion;
          color +=
            (detailVein * uDetailCurrentColor + detailCore * uDetailCurrentCoreColor)
            * detailWeight;
        }
      }
    }

    gl_FragColor = vec4(color, 1.0);
  }
`;

const currentLayerNames = ["large", "secondaryLarge", "detail"] as const;
type CurrentLayerName = (typeof currentLayerNames)[number];

interface RuntimeWaterAppearance {
  colorTint: THREE.Color;
  clarity: number;
  largeCurrentColor: THREE.Color;
  largeCurrentCoreColor: THREE.Color;
  largeCellSize: number;
  largeCurrentOpacity: number;
  largeCurrentSpeed: number;
  secondaryLargeCurrentColor: THREE.Color;
  secondaryLargeCurrentCoreColor: THREE.Color;
  secondaryLargeCellSize: number;
  secondaryLargeCurrentOpacity: number;
  secondaryLargeCurrentSpeed: number;
  detailCurrentColor: THREE.Color;
  detailCurrentCoreColor: THREE.Color;
  detailCellSize: number;
  detailCurrentOpacity: number;
  detailCurrentSpeed: number;
}

function waterAppearanceFromConfig(): RuntimeWaterAppearance {
  return {
    colorTint: new THREE.Color().setRGB(...WATER.colorTint),
    clarity: WATER.clarity,
    largeCurrentColor: new THREE.Color().setRGB(...WATER.largeCurrentColor),
    largeCurrentCoreColor: new THREE.Color().setRGB(
      ...WATER.largeCurrentCoreColor,
    ),
    largeCellSize: WATER.largeCellSize,
    largeCurrentOpacity: WATER.largeCurrentOpacity,
    largeCurrentSpeed: WATER.largeCurrentSpeed,
    secondaryLargeCurrentColor: new THREE.Color().setRGB(
      ...WATER.secondaryLargeCurrentColor,
    ),
    secondaryLargeCurrentCoreColor: new THREE.Color().setRGB(
      ...WATER.secondaryLargeCurrentCoreColor,
    ),
    secondaryLargeCellSize: WATER.secondaryLargeCellSize,
    secondaryLargeCurrentOpacity: WATER.secondaryLargeCurrentOpacity,
    secondaryLargeCurrentSpeed: WATER.secondaryLargeCurrentSpeed,
    detailCurrentColor: new THREE.Color().setRGB(...WATER.detailCurrentColor),
    detailCurrentCoreColor: new THREE.Color().setRGB(
      ...WATER.detailCurrentCoreColor,
    ),
    detailCellSize: WATER.detailCellSize,
    detailCurrentOpacity: WATER.detailCurrentOpacity,
    detailCurrentSpeed: WATER.detailCurrentSpeed,
  };
}

export class WaterSurfacePass {
  public readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private readonly material: THREE.ShaderMaterial;
  private readonly rippleData = Array.from(
    { length: MAX_RIPPLES },
    () => new THREE.Vector4(),
  );
  private readonly rippleSharpness = new Float32Array(MAX_RIPPLES);
  private readonly currentAppearance = waterAppearanceFromConfig();
  private targetAppearance = waterAppearanceFromConfig();
  private readonly currentTimes: Record<CurrentLayerName, number> = {
    large: 0,
    secondaryLarge: 0,
    detail: 0,
  };
  private previousTime = -1;

  public constructor(
    underwaterTexture: THREE.Texture,
    disturbanceTexture: THREE.Texture,
  ) {
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uUnderwater: { value: underwaterTexture },
        uDisturbance: { value: disturbanceTexture },
        uResolution: { value: new THREE.Vector2(CANVAS_WIDTH, CANVAS_HEIGHT) },
        uTime: { value: 0 },
        uRippleCount: { value: 0 },
        uRipples: { value: this.rippleData },
        uRippleSharpness: { value: this.rippleSharpness },
        uColorTint: { value: new THREE.Color() },
        uClarity: { value: WATER.clarity },
        uShowCurrentEffect: { value: 0 },
        uLargeCellSize: { value: 0 },
        uLargeCurrentOpacity: { value: 0 },
        uSecondaryLargeCellSize: { value: 0 },
        uSecondaryLargeCurrentOpacity: { value: 0 },
        uDetailCellSize: { value: 0 },
        uDetailCurrentOpacity: { value: 0 },
        uLargeCurrentColor: { value: new THREE.Color() },
        uLargeCurrentCoreColor: { value: new THREE.Color() },
        uSecondaryLargeCurrentColor: { value: new THREE.Color() },
        uSecondaryLargeCurrentCoreColor: { value: new THREE.Color() },
        uDetailCurrentColor: { value: new THREE.Color() },
        uDetailCurrentCoreColor: { value: new THREE.Color() },
        uCurrentAmplitude: { value: 0 },
        uWaveDirectionA: { value: new THREE.Vector2() },
        uWaveDirectionB: { value: new THREE.Vector2() },
        uWaveDirectionC: { value: new THREE.Vector2() },
        uWaveFrequency: { value: new THREE.Vector3() },
        uWaveSpeed: { value: new THREE.Vector3() },
        uWaveStrength: { value: new THREE.Vector3() },
        uLargeCurrentTime: { value: 0 },
        uSecondaryLargeCurrentTime: { value: 0 },
        uDetailCurrentTime: { value: 0 },
      },
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.mesh.frustumCulled = false;
  }

  public resize(width: number, height: number): void {
    this.material.uniforms.uResolution.value.set(width, height);
  }

  public refreshConfig(): void {
    this.targetAppearance = waterAppearanceFromConfig();
  }

  public update(school: School, time: number): void {
    this.updateCurrentAppearance(time);

    let activeCount = 0;
    const ripples = school.ripples.instances;
    for (let i = 0; i < ripples.length; i += 1) {
      const ripple = ripples[i];
      if (!ripple.alive || ripple.age < 0 || activeCount >= MAX_RIPPLES) {
        continue;
      }
      const profile = RIPPLES.types[ripple.type];
      if (!profile) continue;
      if (
        packWaterRippleUniform(
          this.rippleData[activeCount],
          this.rippleSharpness,
          activeCount,
          ripple.center.x,
          ripple.center.y,
          ripple.age,
          ripple.strength,
          profile,
        )
      ) {
        activeCount += 1;
      }
    }
    const uniforms = this.material.uniforms;
    uniforms.uTime.value = time;
    uniforms.uRippleCount.value = activeCount;
    uniforms.uColorTint.value.copy(this.currentAppearance.colorTint);
    uniforms.uClarity.value = this.currentAppearance.clarity;
    uniforms.uShowCurrentEffect.value = WATER.showCurrentEffect ? 1 : 0;
    uniforms.uLargeCellSize.value = this.currentAppearance.largeCellSize;
    uniforms.uLargeCurrentOpacity.value = this.currentAppearance.largeCurrentOpacity;
    uniforms.uSecondaryLargeCellSize.value =
      this.currentAppearance.secondaryLargeCellSize;
    uniforms.uSecondaryLargeCurrentOpacity.value =
      this.currentAppearance.secondaryLargeCurrentOpacity;
    uniforms.uDetailCellSize.value = this.currentAppearance.detailCellSize;
    uniforms.uDetailCurrentOpacity.value = this.currentAppearance.detailCurrentOpacity;
    uniforms.uLargeCurrentColor.value.copy(this.currentAppearance.largeCurrentColor);
    uniforms.uLargeCurrentCoreColor.value.copy(
      this.currentAppearance.largeCurrentCoreColor,
    );
    uniforms.uSecondaryLargeCurrentColor.value.copy(
      this.currentAppearance.secondaryLargeCurrentColor,
    );
    uniforms.uSecondaryLargeCurrentCoreColor.value.copy(
      this.currentAppearance.secondaryLargeCurrentCoreColor,
    );
    uniforms.uDetailCurrentColor.value.copy(this.currentAppearance.detailCurrentColor);
    uniforms.uDetailCurrentCoreColor.value.copy(
      this.currentAppearance.detailCurrentCoreColor,
    );
    const waves = WATER.currentDistortion.waves;
    const waveA = waves[0];
    const waveB = waves[1];
    const waveC = waves[2];
    uniforms.uCurrentAmplitude.value = WATER.currentDistortion.amplitude;
    uniforms.uWaveDirectionA.value.set(waveA.direction[0], waveA.direction[1]);
    uniforms.uWaveDirectionB.value.set(waveB.direction[0], waveB.direction[1]);
    uniforms.uWaveDirectionC.value.set(waveC.direction[0], waveC.direction[1]);
    uniforms.uWaveFrequency.value.set(
      waveA.frequency,
      waveB.frequency,
      waveC.frequency,
    );
    uniforms.uWaveSpeed.value.set(waveA.speed, waveB.speed, waveC.speed);
    uniforms.uWaveStrength.value.set(
      waveA.strength,
      waveB.strength,
      waveC.strength,
    );
    uniforms.uLargeCurrentTime.value = this.currentTimes.large;
    uniforms.uSecondaryLargeCurrentTime.value = this.currentTimes.secondaryLarge;
    uniforms.uDetailCurrentTime.value = this.currentTimes.detail;
  }

  private updateCurrentAppearance(time: number): void {
    if (this.previousTime < 0) {
      for (const name of currentLayerNames) this.currentTimes[name] = time;
      this.previousTime = time;
      return;
    }

    const deltaTime = Math.min(0.1, Math.max(0, time - this.previousTime));
    this.previousTime = time;
    const blend = 1 - Math.exp(-deltaTime * 2.25);
    const current = this.currentAppearance;
    const target = this.targetAppearance;
    current.colorTint.lerp(target.colorTint, blend);
    current.clarity += (target.clarity - current.clarity) * blend;
    current.largeCurrentColor.lerp(target.largeCurrentColor, blend);
    current.largeCurrentCoreColor.lerp(target.largeCurrentCoreColor, blend);
    current.secondaryLargeCurrentColor.lerp(
      target.secondaryLargeCurrentColor,
      blend,
    );
    current.secondaryLargeCurrentCoreColor.lerp(
      target.secondaryLargeCurrentCoreColor,
      blend,
    );
    current.detailCurrentColor.lerp(target.detailCurrentColor, blend);
    current.detailCurrentCoreColor.lerp(target.detailCurrentCoreColor, blend);
    current.largeCellSize +=
      (target.largeCellSize - current.largeCellSize) * blend;
    current.largeCurrentOpacity +=
      (target.largeCurrentOpacity - current.largeCurrentOpacity) * blend;
    current.largeCurrentSpeed +=
      (target.largeCurrentSpeed - current.largeCurrentSpeed) * blend;
    current.secondaryLargeCellSize +=
      (target.secondaryLargeCellSize - current.secondaryLargeCellSize) * blend;
    current.secondaryLargeCurrentOpacity +=
      (target.secondaryLargeCurrentOpacity -
        current.secondaryLargeCurrentOpacity) * blend;
    current.secondaryLargeCurrentSpeed +=
      (target.secondaryLargeCurrentSpeed - current.secondaryLargeCurrentSpeed) *
      blend;
    current.detailCellSize +=
      (target.detailCellSize - current.detailCellSize) * blend;
    current.detailCurrentOpacity +=
      (target.detailCurrentOpacity - current.detailCurrentOpacity) * blend;
    current.detailCurrentSpeed +=
      (target.detailCurrentSpeed - current.detailCurrentSpeed) * blend;

    this.currentTimes.large += deltaTime * current.largeCurrentSpeed;
    this.currentTimes.secondaryLarge +=
      deltaTime * current.secondaryLargeCurrentSpeed;
    this.currentTimes.detail += deltaTime * current.detailCurrentSpeed;
  }
}
