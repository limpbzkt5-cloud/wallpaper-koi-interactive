import { describe, expect, it } from "vitest";
import { LANTERN_HITBOX_RADIUS, PaperLanternsPass } from "./paper-lanterns";
import { RippleSystem } from "./ripple-system";
import { vec } from "./math";

describe("PaperLanternsPass", () => {
  it("clamps target ambient count to [1, 5] and respects auto/always/off modes", () => {
    const pass = new PaperLanternsPass();
    pass.setTargetCount(-4);
    expect(pass.getTargetCount()).toBe(1);
    pass.setTargetCount(99);
    expect(pass.getTargetCount()).toBe(5);
    pass.setTargetCount(3);
    expect(pass.getTargetCount()).toBe(3);

    // Auto mode: inactive in sunny, active in sunset and moonlight
    pass.setMode("auto");
    pass.update(0.05, 0.5, "sunny");
    expect(pass.getActiveCount()).toBe(0);

    pass.update(0.05, 1.0, "moonlight");
    expect(pass.getActiveCount()).toBe(3);

    // Transition back to sunny smoothly retires ambient lanterns
    for (let i = 0; i < 60; i += 1) {
      pass.update(0.05, 1.0 + i * 0.05, "sunny");
    }
    expect(pass.getActiveCount()).toBe(0);

    // Always mode keeps lanterns active during sunny daytime
    pass.setMode("always");
    pass.setTargetCount(2);
    pass.update(0.05, 5.0, "sunny");
    expect(pass.getActiveCount()).toBe(2);

    // Off mode retires all lanterns and blocks spawning
    pass.setMode("off");
    expect(pass.spawnLanternAt(vec(120, 120))).toBe(false);
    for (let i = 0; i < 60; i += 1) {
      pass.update(0.05, 5.0 + i * 0.05, "moonlight");
    }
    expect(pass.getActiveCount()).toBe(0);

    pass.dispose();
  });

  it("spawns user-released lanterns at pointer and emits a gentle water ripple", () => {
    const pass = new PaperLanternsPass();
    const ripples = new RippleSystem();
    pass.setMode("auto");

    const spawned = pass.spawnLanternAt(vec(200, 140), ripples);
    expect(spawned).toBe(true);
    expect(pass.getActiveCount()).toBe(1);
    expect(ripples.instances.some((r) => r.alive)).toBe(true);

    for (let i = 0; i < 20; i += 1) {
      pass.update(0.05, i * 0.05, "sunset", ripples);
    }
    expect(pass.getActiveCount()).toBeGreaterThanOrEqual(1);

    pass.dispose();
  });

  it("prevents lanterns from colliding with lotus leaves, boat hull, floating clock, and other lanterns", () => {
    const pass = new PaperLanternsPass();
    pass.setMode("always");
    pass.setTargetCount(1);

    const leafCenter = { x: 160, y: 120 };
    const leafRadius = 32;
    const mockLeaves = {
      getLeafCount: () => 1,
      getLeafState: () => ({
        center: leafCenter,
        radius: leafRadius,
        pushVel: { x: 0, y: 0 },
        displacement: 0,
        visible: true,
      }),
    } as any;

    const mockBoat = {
      options: { scale: 1.0, position: { x: 310, y: 120 } },
      bobY: 0,
      group: { visible: true },
    } as any;

    const mockClock = {
      options: { enabled: true, mode: "floating" },
      mesh: { position: { x: 240, y: 225 } },
    } as any;

    const obstacles = {
      lotusLeaves: mockLeaves,
      boat: mockBoat,
      pondClock: mockClock,
    };

    // Spawn two lanterns directly on top of the lily pad and right next to each other
    pass.spawnLanternAt(vec(160, 120), null, obstacles);
    pass.spawnLanternAt(vec(162, 120), null, obstacles);

    // Advance 6 seconds while drifting past obstacles
    for (let step = 0; step < 120; step += 1) {
      pass.update(0.05, step * 0.05, "moonlight", null, obstacles);

      const active = pass.getLanterns().filter((l) => l.active);
      for (const l of active) {
        const minLeafDist = leafRadius * 1.07 + LANTERN_HITBOX_RADIUS * l.scale + 2.0;
        const dLeaf = Math.hypot(l.x - leafCenter.x, l.y - leafCenter.y);
        expect(dLeaf).toBeGreaterThanOrEqual(minLeafDist);

        // Check boat hull capsule clearance
        const halfLen = 64 * 0.24;
        const capR = 42 * 0.36 + LANTERN_HITBOX_RADIUS * l.scale + 2.5;
        const spineX = 310 + Math.max(-halfLen, Math.min(halfLen, l.x - 310));
        const dBoat = Math.hypot(l.x - spineX, l.y - 120);
        expect(dBoat).toBeGreaterThanOrEqual(capR);
      }

      // Check pairwise lantern separation
      for (let i = 0; i < active.length; i += 1) {
        for (let j = i + 1; j < active.length; j += 1) {
          const minPair = (active[i].scale + active[j].scale) * LANTERN_HITBOX_RADIUS + 4.0;
          const dPair = Math.hypot(active[i].x - active[j].x, active[i].y - active[j].y);
          expect(dPair).toBeGreaterThanOrEqual(minPair - 0.5);
        }
      }
    }

    pass.dispose();
  });

  it("avoids active Frozen visitor koi ice blocks in addition to regular school koi", () => {
    const pass = new PaperLanternsPass();
    pass.setMode("always");
    pass.setTargetCount(1);

    const mockFrozenVisitor = {
      mutation: "frozen",
      position: { x: 220, y: 135 },
      spine: Array.from({ length: 14 }, () => ({ x: 220, y: 135 })),
      bodyLength: 40,
    };
    const mockSchool = {
      count: 0,
      fish: [mockFrozenVisitor],
      visitorIndices: [0],
      visitorActive: [true],
    } as any;

    const obstacles = { school: mockSchool };
    pass.spawnLanternAt(vec(220, 135), null, obstacles);

    for (let step = 0; step < 30; step += 1) {
      pass.update(0.05, step * 0.05, "moonlight", null, obstacles);
    }

    const active = pass.getLanterns().filter((l) => l.active);
    expect(active.length).toBeGreaterThan(0);
    for (const l of active) {
      const iceR = Math.max(16, 40 * 0.48);
      const minDist = iceR + LANTERN_HITBOX_RADIUS * l.scale + 2.0;
      const d = Math.hypot(l.x - 220, l.y - 135);
      expect(d).toBeGreaterThanOrEqual(minDist);
    }

    pass.dispose();
  });
});
