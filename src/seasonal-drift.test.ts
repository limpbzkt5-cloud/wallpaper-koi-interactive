import { describe, expect, it } from "vitest";
import { resolveEffectiveSeason, SeasonalDriftPass } from "./seasonal-drift";
import { RippleSystem } from "./ripple-system";
import { vec } from "./math";

describe("SeasonalDriftPass", () => {
  it("resolves auto season accurately across calendar months and respects explicit modes", () => {
    expect(resolveEffectiveSeason("auto", new Date(2026, 3, 15))).toBe("spring");
    expect(resolveEffectiveSeason("auto", new Date(2026, 6, 15))).toBe("summer");
    expect(resolveEffectiveSeason("auto", new Date(2026, 9, 15))).toBe("autumn");
    expect(resolveEffectiveSeason("auto", new Date(2026, 0, 15))).toBe("winter");
    expect(resolveEffectiveSeason("spring", new Date(2026, 0, 15))).toBe("spring");
    expect(resolveEffectiveSeason("off", new Date(2026, 3, 15))).toBe("off");
  });

  it("clamps density and wind speed safely and scales target particle count without overflow", () => {
    const pass = new SeasonalDriftPass();
    pass.setSeasonMode("spring");

    pass.setDensity(-5);
    expect(pass.getDensity()).toBe(0.1);
    const lowCount = pass.getTargetParticleCount();
    expect(lowCount).toBeGreaterThanOrEqual(2);

    pass.setDensity(10);
    expect(pass.getDensity()).toBe(2.0);
    const highCount = pass.getTargetParticleCount();
    expect(highCount).toBeGreaterThan(lowCount);
    expect(highCount).toBeLessThanOrEqual(56);

    pass.setWindSpeed(-2);
    expect(pass.getWindSpeed()).toBe(0);
    pass.setWindSpeed(9);
    expect(pass.getWindSpeed()).toBe(2.0);

    pass.setSeasonMode("off");
    expect(pass.getTargetParticleCount()).toBe(0);
    pass.update(0.016, 1.0);
    expect(pass.getActiveParticleCount()).toBe(0);

    pass.dispose();
  });

  it("simulates seasonal particles across all modes and responds cleanly to ripples", () => {
    const pass = new SeasonalDriftPass();
    const ripples = new RippleSystem();
    ripples.trigger("touch", vec(240, 135));

    for (const season of ["spring", "summer", "autumn", "winter"] as const) {
      pass.setSeasonMode(season);
      pass.setDensity(1.0);
      pass.setWindSpeed(1.2);
      for (let step = 0; step < 25; step += 1) {
        ripples.update(0.032);
        pass.update(0.032, step * 0.032, ripples);
      }
      expect(pass.getActiveParticleCount()).toBe(pass.getTargetParticleCount());
    }

    pass.dispose();
  });

  it("spawns inside viewport when wind is 0 and glides landed petals around lily pads", () => {
    const pass = new SeasonalDriftPass();
    pass.setSeasonMode("spring");
    pass.setWindSpeed(0);
    pass.setDensity(1.5);

    const leafCenter = { x: 240, y: 135 };
    const leafRadius = 30;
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

    for (let step = 0; step < 80; step += 1) {
      pass.update(0.05, step * 0.05, null, null, mockLeaves);
    }

    for (const p of pass.getParticles()) {
      if (!p.active) continue;
      expect(p.x).toBeGreaterThanOrEqual(0);
      if (p.landed) {
        const dLeaf = Math.hypot(p.x - leafCenter.x, p.y - leafCenter.y);
        expect(dLeaf).toBeGreaterThanOrEqual(leafRadius * 1.05 + p.size * 0.6 - 0.5);
      }
    }

    pass.dispose();
  });
});
