import { describe, expect, it } from "vitest";
import project from "../public/project.json";
import lively from "../public/LivelyProperties.json";
import { School } from "./school";
import { LotusLeavesPass } from "./lotus-leaves";
import { PondSoundscape } from "./pond-audio";
import { vec } from "./math";

describe("Pond interactive controls, cursor wake, lotus bloom, soundscape & configs", () => {
  it("emits scaled cursor glide ripples and updates school safely without NaN", () => {
    const school = new School();
    school.notifyCursorGlide(vec(220, 130), 60, 1.8);
    const activeRipples = school.ripples.instances.filter((r) => r.alive);
    expect(activeRipples.length).toBeGreaterThan(0);

    // Out-of-bounds strength clamps safely
    school.notifyCursorGlide(vec(240, 140), 260, 10.0);
    for (let step = 0; step < 10; step += 1) {
      school.update(0.016, step * 0.016, "sunny");
    }
    for (let i = 0; i < school.count; i += 1) {
      expect(Number.isFinite(school.fish[i].position.x)).toBe(true);
      expect(Number.isFinite(school.fish[i].position.y)).toBe(true);
    }
  });

  it("hit-tests visible lotus flowers and triggers pollen bloom cleanly", () => {
    const lotus = new LotusLeavesPass();
    lotus.update(0.016);

    // Locate first visible leaf that hosts flower 0 (leafIndex 12)
    const leafState = lotus.getLeafState(12);
    expect(leafState).not.toBeNull();
    const hit = lotus.hitTestFlower({
      x: leafState!.center.x + 0.5,
      y: leafState!.center.y - 0.5,
    });
    expect(hit).not.toBeNull();

    const bloomPos = lotus.triggerFlowerBloom(hit!.index);
    expect(bloomPos).not.toBeNull();
    for (let i = 0; i < 15; i += 1) {
      lotus.update(0.016 + i * 0.032);
    }
  });

  it("manages interactive SFX toggle cleanly and no-ops safely without Web Audio", () => {
    const soundscape = new PondSoundscape();
    expect(soundscape.isSfxEnabled()).toBe(true);
    soundscape.setSfxEnabled(false);
    expect(soundscape.isSfxEnabled()).toBe(false);
    soundscape.setAmbientEnabled(true);
    soundscape.setWeather("rain", true);

    expect(() => {
      soundscape.playWaterPlop(0.8);
      soundscape.playFeedPlink();
      soundscape.playAnchorChime(true);
      soundscape.playLotusChime();
      soundscape.playFrogCroak();
      soundscape.playLanternBell();
    }).not.toThrow();

    soundscape.dispose();
  });

  it("only runs the moonlight cricket timer when audio is enabled and weather is moonlight", () => {
    const soundscape = new PondSoundscape();
    const fakeCtx = {
      state: "running",
      currentTime: 0,
      sampleRate: 44100,
    } as unknown as AudioContext;
    const fakeGain = {} as unknown as GainNode;

    soundscape.attach(fakeCtx, fakeGain);
    expect(soundscape.hasActiveNightTimer()).toBe(false);

    soundscape.setAmbientEnabled(true);
    soundscape.setWeather("sunny", false);
    expect(soundscape.hasActiveNightTimer()).toBe(false);

    soundscape.setWeather("moonlight", false);
    expect(soundscape.hasActiveNightTimer()).toBe(true);

    soundscape.setAmbientEnabled(false);
    expect(soundscape.hasActiveNightTimer()).toBe(false);

    soundscape.dispose();
  });

  it("keeps Wallpaper Engine project.json and LivelyProperties.json valid and synchronized for all new controls", () => {
    const weProps = project.general.properties as Record<string, any>;
    const livelyProps = lively as Record<string, any>;

    const requiredKeys = [
      "season",
      "season_density",
      "season_wind",
      "lanterns",
      "lantern_count",
      "hover_ripple",
      "hover_ripple_strength",
      "sound_sfx",
    ] as const;

    for (const key of requiredKeys) {
      expect(weProps[key], `WE project.json missing ${key}`).toBeDefined();
      expect(livelyProps[key], `LivelyProperties.json missing ${key}`).toBeDefined();
    }

    // Verify Wallpaper Engine conditional auto-hide expressions & bounds
    expect(weProps.season_density.condition).toBe("season.value != 'off'");
    expect(weProps.season_density.min).toBe(10);
    expect(weProps.season_density.max).toBe(200);
    expect(weProps.season_density.step).toBe(10);
    expect(weProps.season_density.value).toBe(100);

    expect(weProps.season_wind.condition).toBe("season.value != 'off'");
    expect(weProps.season_wind.min).toBe(0);
    expect(weProps.season_wind.max).toBe(200);
    expect(weProps.season_wind.step).toBe(10);
    expect(weProps.season_wind.value).toBe(100);

    expect(weProps.lantern_count.condition).toBe("lanterns.value != 'off'");
    expect(weProps.lantern_count.min).toBe(1);
    expect(weProps.lantern_count.max).toBe(5);
    expect(weProps.lantern_count.step).toBe(1);
    expect(weProps.lantern_count.value).toBe(2);

    expect(weProps.hover_ripple.value).toBe(true);
    expect(weProps.hover_ripple_strength.condition).toBe("hover_ripple.value == true");
    expect(weProps.hover_ripple_strength.min).toBe(20);
    expect(weProps.hover_ripple_strength.max).toBe(200);
    expect(weProps.hover_ripple_strength.step).toBe(10);
    expect(weProps.hover_ripple_strength.value).toBe(100);

    expect(weProps.sound_sfx.condition).toBe("sound.value == true");
    expect(weProps.sound_sfx.value).toBe(true);

    // Ensure unique ordering in WE project.json
    const orders = Object.values(weProps).map((p: any) => p.order);
    expect(new Set(orders).size).toBe(orders.length);
  });
});
