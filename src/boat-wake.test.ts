import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  BoatWakeTrail,
  FOAM_DRAG_RATE,
  MAX_DRAG_WAKE_SPEED,
  integrateFoamDrag,
  type FoamParticle,
} from "./boat-wake";
import { PixelBoat } from "./pixel-boat";
import { vec } from "./math";

describe("BoatWakeTrail", () => {
  it("initializes with empty nodes and valid geometry attributes", () => {
    const trail = new BoatWakeTrail();
    expect(trail.getNodes().length).toBe(0);
    expect(trail.getFoamParticles().length).toBe(0);
    expect(trail.mesh).toBeDefined();
    expect(trail.geometry.getAttribute("position")).toBeDefined();
    expect(trail.geometry.getAttribute("color")).toBeDefined();
    expect(trail.geometry.getAttribute("uv")).toBeDefined();
    trail.dispose();
  });

  it("does not emit wake nodes when boat is stationary", () => {
    const trail = new BoatWakeTrail();
    trail.update(
      0.016,
      vec(100, 100),
      vec(120, 100),
      vec(80, 100),
      vec(0, 0), // Zero velocity
      1.0,
      "sunny",
    );
    expect(trail.getNodes().length).toBe(0);
    expect(trail.getFoamParticles().length).toBe(0);
    trail.dispose();
  });

  it("emits wake nodes and foam particles when boat is moving", () => {
    const trail = new BoatWakeTrail();
    // Simulate motion over a few frames
    for (let i = 0; i < 5; i++) {
      trail.update(
        0.016,
        vec(100 + i * 5, 100),
        vec(120 + i * 5, 100),
        vec(80 + i * 5, 100),
        vec(25, 0), // Moving at 25 units/s
        1.0,
        "sunny",
      );
    }
    expect(trail.getNodes().length).toBeGreaterThan(0);
    expect(trail.getFoamParticles().length).toBeGreaterThan(0);
    trail.dispose();
  });

  it("ages and prunes wake nodes and foam particles over time", () => {
    const trail = new BoatWakeTrail();
    trail.update(
      0.016,
      vec(100, 100),
      vec(120, 100),
      vec(80, 100),
      vec(20, 0),
      1.0,
      "sunny",
    );
    expect(trail.getNodes().length).toBe(1);

    // Fast-forward time past maxAge (6.8+ seconds)
    trail.update(
      10.0,
      vec(100, 100),
      vec(120, 100),
      vec(80, 100),
      vec(0, 0),
      1.0,
      "sunny",
    );
    expect(trail.getNodes().length).toBe(0);
    expect(trail.getFoamParticles().length).toBe(0);
    trail.dispose();
  });

  it("clears all wake data when scale is 0 or clear() is called", () => {
    const trail = new BoatWakeTrail();
    trail.update(
      0.016,
      vec(100, 100),
      vec(120, 100),
      vec(80, 100),
      vec(20, 0),
      1.0,
      "sunny",
    );
    expect(trail.getNodes().length).toBe(1);

    trail.update(
      0.016,
      vec(105, 100),
      vec(125, 100),
      vec(85, 100),
      vec(20, 0),
      0.0, // Scale 0
      "sunny",
    );
    expect(trail.getNodes().length).toBe(0);
    trail.dispose();
  });

  it("maintains continuous waterline wake without jumps across elliptical orbit apices when facingLeft flips", () => {
    const boat = new PixelBoat();
    // Approach left apex (theta = PI) where vxTan changes sign from negative to positive
    boat.orbitAngle = Math.PI - 0.12;
    boat.options.position.x = boat.orbitCenter.x + boat.orbitRadiusX * Math.cos(boat.orbitAngle);
    boat.options.position.y = boat.orbitCenter.y + boat.orbitRadiusY * Math.sin(boat.orbitAngle);
    boat.facingLeft = true;

    let flipped = false;
    const initialFacing = boat.facingLeft;
    for (let step = 0; step < 180; step += 1) {
      boat.update(step * 0.016, null, "sunny");
      if (boat.facingLeft !== initialFacing) flipped = true;
    }

    expect(flipped).toBe(true);
    const nodes = boat.wakeTrail.getNodes();
    expect(nodes.length).toBeGreaterThan(6);

    for (let i = 1; i < nodes.length; i += 1) {
      const prev = nodes[i - 1];
      const curr = nodes[i];
      const stepDist = Math.hypot(curr.pos.x - prev.pos.x, curr.pos.y - prev.pos.y);
      // No cross-hull teleport jump (~51 units in legacy wake) and no ribbon break
      expect(stepDist).toBeLessThan(6.0);
      expect(curr.breakBefore).toBe(false);
      expect(curr.arcLength).toBeGreaterThanOrEqual(prev.arcLength);
    }

    boat.dispose();
  });

  it("integrates foam drag identically at 30fps and 60fps (FPS-independent physics)", () => {
    const p30: FoamParticle = {
      x: 10,
      y: 20,
      vx: 14.5,
      vy: -6.2,
      size: 0.7,
      age: 0,
      maxAge: 2.0,
      phase: 1,
    };
    const p60: FoamParticle = { ...p30 };

    // Simulate 1.0 second at 30fps vs 60fps
    for (let i = 0; i < 30; i += 1) integrateFoamDrag(p30, 1 / 30, FOAM_DRAG_RATE);
    for (let i = 0; i < 60; i += 1) integrateFoamDrag(p60, 1 / 60, FOAM_DRAG_RATE);

    expect(p30.vx).toBeCloseTo(p60.vx, 12);
    expect(p30.vy).toBeCloseTo(p60.vy, 12);
    expect(p30.x).toBeCloseTo(p60.x, 12);
    expect(p30.y).toBeCloseTo(p60.y, 12);
  });

  it("stops emitting while anchored and lets existing wake dissipate naturally", () => {
    const trail = new BoatWakeTrail();
    for (let i = 0; i < 6; i += 1) {
      trail.update(
        0.05,
        vec(100 + i * 2, 100),
        vec(115 + i * 2, 115),
        vec(85 + i * 2, 115),
        vec(10, 0),
        1.0,
        "sunny",
        { time: i * 0.05, isAnchored: false },
      );
    }
    const countBeforeAnchor = trail.getNodes().length;
    expect(countBeforeAnchor).toBeGreaterThan(2);

    // Anchored: even if spurious velocity is passed, no new nodes emit
    trail.update(
      0.05,
      vec(120, 100),
      vec(135, 115),
      vec(105, 115),
      vec(10, 0),
      1.0,
      "sunny",
      { time: 0.35, isAnchored: true },
    );
    expect(trail.getNodes().length).toBe(countBeforeAnchor);

    // Existing wake decays naturally to zero over time
    for (let i = 0; i < 40; i += 1) {
      trail.update(
        0.2,
        vec(120, 100),
        vec(135, 115),
        vec(105, 115),
        vec(0, 0),
        1.0,
        "sunny",
        { time: 0.4 + i * 0.2, isAnchored: true },
      );
    }
    expect(trail.getNodes().length).toBe(0);
    expect(trail.geometry.drawRange.count).toBe(0);
    trail.dispose();
  });

  it("clamps effective wake speed during rapid dragging to prevent wake bursts", () => {
    const trail = new BoatWakeTrail();
    for (let i = 0; i < 4; i += 1) {
      trail.update(
        0.016,
        vec(100 + i * 3, 100),
        vec(115 + i * 3, 115),
        vec(85 + i * 3, 115),
        vec(180, 0), // Fast pointer drag
        1.0,
        "sunset",
        { time: i * 0.016, isDragging: true },
      );
    }

    const nodes = trail.getNodes();
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) {
      expect(node.speed).toBeLessThanOrEqual(MAX_DRAG_WAKE_SPEED);
    }

    // Verify real ribbon UVs (uAcross covers [0, 1]) and exact GPU update range
    const drawCount = trail.geometry.drawRange.count;
    expect(drawCount).toBeGreaterThan(0);
    const uvAttr = trail.geometry.getAttribute("uv") as THREE.BufferAttribute;
    expect(uvAttr.updateRanges).toEqual([{ start: 0, count: drawCount * 2 }]);
    let sawAcrossZero = false;
    let sawAcrossOne = false;
    for (let v = 0; v < Math.min(drawCount, 18); v += 1) {
      const across = uvAttr.getY(v);
      if (across === 0) sawAcrossZero = true;
      if (across === 1) sawAcrossOne = true;
    }
    expect(sawAcrossZero).toBe(true);
    expect(sawAcrossOne).toBe(true);
    trail.dispose();
  });
});
