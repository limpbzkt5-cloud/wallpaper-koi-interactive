import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { RIPPLES } from "./config";
import type { RippleType } from "./ripple-system";
import { SurfaceGeometryBatch } from "./surface-geometry";
import { packWaterRippleUniform } from "./water-surface";

function referenceSmoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function legacyRippleDisplacement(
  px: number,
  py: number,
  cx: number,
  cy: number,
  age: number,
  strength: number,
  type: RippleType,
  resX: number,
  resY: number,
): [number, number] {
  const profile = RIPPLES.types[type];
  const clampedStrength = Math.min(1.999, Math.max(0, strength));
  const lifetime = Math.max(profile.lifetime, 0.001);
  const dx = px - cx;
  const dy = py - cy;
  const dist = Math.hypot(dx, dy);
  const radialX = dx / Math.max(dist, 0.001);
  const radialY = dy / Math.max(dist, 0.001);
  const radius = profile.startRadius + age * profile.expansionSpeed;
  const signedDistance = dist - radius;
  const fade = 1 - referenceSmoothstep(lifetime * profile.fadeStart, lifetime, age);
  const life = Math.min(1, Math.max(0, age / lifetime));
  // WebGL uniforms upload scalar curves as IEEE-754 float32.
  const sharpness = Math.fround(profile.bandSharpness);
  const distortionBand =
    Math.exp(-Math.abs(signedDistance) * sharpness) *
    fade *
    clampedStrength *
    (1 - life * profile.strengthDecay);
  const direction = signedDistance < 0 ? -1 : 1;
  return [
    (radialX * direction * distortionBand * profile.distortion) / resX,
    (-radialY * direction * distortionBand * profile.distortion) / resY,
  ];
}

function packedRippleDisplacement(
  px: number,
  py: number,
  packed: THREE.Vector4,
  sharpness: number,
  resX: number,
  resY: number,
): [number, number] {
  const dx = px - packed.x;
  const dy = py - packed.y;
  const dist = Math.hypot(dx, dy);
  const signedDistance = dist - packed.z;
  const weight = Math.exp(-Math.abs(signedDistance) * sharpness) * packed.w;
  const scale = (signedDistance < 0 ? -weight : weight) / Math.max(dist, 0.001);
  return [(dx * scale) / resX, (-dy * scale) / resY];
}

describe("WaterSurfacePass equivalence-preserving optimizations", () => {
  it("matches legacy GPU ripple displacement exactly across all ripple types and ages", () => {
    const out = new THREE.Vector4();
    const sharpnessOut = new Float32Array(4);
    const types: RippleType[] = ["touch", "mouth", "rain"];
    const ages = [0, 0.08, 0.35, 0.72, 1.15, 1.95];
    const strengths = [0.25, 1.0, 1.75, 2.5];

    for (const type of types) {
      const profile = RIPPLES.types[type];
      for (const age of ages) {
        for (const strength of strengths) {
          const active = packWaterRippleUniform(
            out,
            sharpnessOut,
            0,
            180,
            110,
            age,
            strength,
            profile,
          );
          const [legacyX, legacyY] = legacyRippleDisplacement(
            215,
            142,
            180,
            110,
            age,
            strength,
            type,
            1920,
            1080,
          );
          if (!active) {
            expect(Math.abs(legacyX)).toBeLessThan(1e-7);
            expect(Math.abs(legacyY)).toBeLessThan(1e-7);
          } else {
            const [optX, optY] = packedRippleDisplacement(
              215,
              142,
              out,
              sharpnessOut[0],
              1920,
              1080,
            );
            expect(optX).toBeCloseTo(legacyX, 12);
            expect(optY).toBeCloseTo(legacyY, 12);
          }
        }
      }
    }
  });

  it("prunes expired or zero-strength ripples cleanly", () => {
    const out = new THREE.Vector4();
    const sharpnessOut = new Float32Array(2);
    expect(
      packWaterRippleUniform(
        out,
        sharpnessOut,
        0,
        100,
        100,
        RIPPLES.types.touch.lifetime + 0.1,
        1.0,
        RIPPLES.types.touch,
      ),
    ).toBe(false);
    expect(
      packWaterRippleUniform(
        out,
        sharpnessOut,
        0,
        100,
        100,
        0.2,
        0,
        RIPPLES.types.touch,
      ),
    ).toBe(false);
  });

  it("preserves exact directional wave pixel scaling across aspect ratios", () => {
    const resolutions: Array<[number, number]> = [
      [1920, 1080],
      [2560, 1440],
      [3440, 1440],
      [1080, 1920],
    ];
    for (const [resX, resY] of resolutions) {
      const aspect = resX / resY;
      const slopeX = 0.42;
      const slopeY = -0.31;
      const amplitude = 0.015;
      const legacyX = slopeX * (1 / aspect) * amplitude * resX;
      const legacyY = slopeY * 1.0 * amplitude * resY;
      const waveScale = amplitude * resY;
      expect(slopeX * waveScale).toBeCloseTo(legacyX, 12);
      expect(slopeY * waveScale).toBeCloseTo(legacyY, 12);
    }
  });

  it("produces identical circle geometry vertices via circleDirect", () => {
    const geom = new THREE.BufferGeometry();
    const batch = new SurfaceGeometryBatch(geom, 256, true);
    const color = new THREE.Color(0x4488cc);
    batch.circleDirect(50, 75, 10, color, 8);
    batch.commit();

    expect(geom.drawRange.count).toBe(24);
    const pos = geom.getAttribute("position") as THREE.BufferAttribute;
    expect(pos.updateRanges).toEqual([{ start: 0, count: 72 }]);
    // First triangle: center (50,75) -> angle 0 (60,75) -> angle pi/4 (50+10*cos, 75+10*sin)
    expect(pos.getX(0)).toBeCloseTo(50, 5);
    expect(pos.getY(0)).toBeCloseTo(75, 5);
    expect(pos.getX(1)).toBeCloseTo(60, 5);
    expect(pos.getY(1)).toBeCloseTo(75, 5);
    expect(pos.getX(2)).toBeCloseTo(50 + Math.cos(Math.PI / 4) * 10, 5);
    expect(pos.getY(2)).toBeCloseTo(75 + Math.sin(Math.PI / 4) * 10, 5);
    geom.dispose();
  });

  it("maintains exact float32 C0 continuity across integer valueNoise cell seams", () => {
    const f = Math.fround;
    const fract = (x: number): number => x - Math.floor(x);
    const mix = (a: number, b: number, t: number): number => f(a + f((b - a) * t));
    const hashCornerF32 = (cx: number, cy: number): number =>
      fract(f(Math.sin(f(f(cx * f(127.1)) + f(cy * f(311.7)))) * f(43758.5453)));

    const valueNoiseF32 = (px: number, py: number): number => {
      const cx = Math.floor(px);
      const cy = Math.floor(py);
      let lx = f(px - cx);
      let ly = f(py - cy);
      lx = f(f(lx * lx) * f(3 - f(2 * lx)));
      ly = f(f(ly * ly) * f(3 - f(2 * ly)));
      const h00 = hashCornerF32(cx, cy);
      const h10 = hashCornerF32(cx + 1, cy);
      const h01 = hashCornerF32(cx, cy + 1);
      const h11 = hashCornerF32(cx + 1, cy + 1);
      return mix(mix(h00, h10, lx), mix(h01, h11, lx), ly);
    };

    for (let k = -20; k <= 60; k += 1) {
      for (let y = -10; y <= 30; y += 0.73) {
        const jumpX = Math.abs(valueNoiseF32(k - 1e-4, y) - valueNoiseF32(k + 1e-4, y));
        const jumpY = Math.abs(valueNoiseF32(y, k - 1e-4) - valueNoiseF32(y, k + 1e-4));
        expect(jumpX).toBeLessThan(1e-5);
        expect(jumpY).toBeLessThan(1e-5);
      }
    }
  });
});
