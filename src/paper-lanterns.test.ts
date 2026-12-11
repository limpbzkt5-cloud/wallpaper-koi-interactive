import { describe, expect, it } from "vitest";
import { PaperLanternsPass } from "./paper-lanterns";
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
});
