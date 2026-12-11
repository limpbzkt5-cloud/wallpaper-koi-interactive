import * as THREE from "three";
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  FISH,
  KOI_PALETTES,
  MAX_FISH,
  SPINE_NODES,
} from "./config";
import { ButterflyPass } from "./butterflies";
import { DuckweedPass } from "./duckweed";
import {
  createFishAppearance,
  patchesFor,
  type FishAppearance,
} from "./fish-appearance";
import { Koi, SwimState } from "./koi";
import { FishMutation, applyMutationColors } from "./mutations";
import { LotusLeavesPass } from "./lotus-leaves";
import { type Vec2, vec } from "./math";
import { PondBedPass } from "./pond-bed";
import { School } from "./school";
import { SurfaceDisturbancePass } from "./surface-disturbance";
import { TinyFishRenderer } from "./tiny-fish-renderer";
import { WaterSurfacePass } from "./water-surface";
import { WeatherPass } from "./weather-pass";
import type { WeatherPresetId } from "./weather";
import { PondClock, type ClockMode } from "./pond-clock";
import { PixelBoat } from "./pixel-boat";
import { PondFaunaPass } from "./pond-fauna";
import { SeasonalDriftPass } from "./seasonal-drift";
import { PaperLanternsPass, type LanternObstacles } from "./paper-lanterns";

const TRIANGLE_FLOAT_CAPACITY = 144_000;
const LINE_FLOAT_CAPACITY = 18_000;
const DEFAULT_COLOR = new THREE.Color(0xffffff);
const PASTEL_GEM_COLORS = [
  new THREE.Color("#ffb3ba"),
  new THREE.Color("#ffdfba"),
  new THREE.Color("#ffffba"),
  new THREE.Color("#baffc9"),
  new THREE.Color("#bae1ff"),
  new THREE.Color("#c5c6ff"),
  new THREE.Color("#e8c5ff"),
];

const ISHMAEL_LEATHER_HIGHLIGHT = new THREE.Color("#613a20");
const ISHMAEL_RIBBON_WHITE = new THREE.Color("#f3f4f6");
const ISHMAEL_RIBBON_SHADOW = new THREE.Color("#9ca3af");
const ISHMAEL_RIBBON_OUTLINE = new THREE.Color("#374151");
const ISHMAEL_PUPIL_COLOR = new THREE.Color("#1a1f26");
const ISHMAEL_WHITE_HIGHLIGHT = new THREE.Color("#ffffff");

const MIDAS_SPARKLE_NODES = [1, 3, 5, 7] as const;
const RAINBOW_CLUSTER_NODES = [2, 2, 4, 4, 6, 6, 8] as const;
const RAINBOW_CLUSTER_SIDES = [1, -1, 1, -1, 1, -1, 0] as const;
const SERENE_WISP_NODES = [2, 4, 6] as const;
const ASTRAEUS_WISP_NODES = [1, 3, 5, 7] as const;
const ABYSSAL_WISP_NODES = [2, 4, 6] as const;
const FROZEN_GLEAM_INDICES = [4, 5, 6, 7] as const;
const FROZEN_BUBBLES = [
  { lxRatio: 0.45, lyRatio: 0.35, r: 0.18 },
  { lxRatio: 0.35, lyRatio: -0.45, r: 0.14 },
  { lxRatio: -0.25, lyRatio: 0.48, r: 0.16 },
  { lxRatio: -0.45, lyRatio: -0.32, r: 0.20 },
  { lxRatio: 0, lyRatio: -0.52, r: 0.12 },
] as const;

// Precomputed node-indexed tables for exact spine width and swim-wave envelope.
const SPINE_WIDTH_PROFILE = new Float64Array(SPINE_NODES);
const SPINE_WAVE_ENVELOPE = new Float64Array(SPINE_NODES);
for (let node = 0; node < SPINE_NODES; node += 1) {
  const t = node / (SPINE_NODES - 1);
  SPINE_WIDTH_PROFILE[node] =
    t < 0.18
      ? 0.73 + (t / 0.18) * 0.27
      : Math.pow(Math.max(0, 1 - (t - 0.18) / 0.82), 0.72);
  SPINE_WAVE_ENVELOPE[node] = Math.pow(t, 2.2);
}

const shadowVertexShader = /* glsl */ `
  varying float vStrength;
  void main() {
    vStrength = color.r;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const shadowFragmentShader = /* glsl */ `
  precision highp float;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vStrength;
  void main() {
    gl_FragColor = vec4(uColor, uOpacity * vStrength);
  }
`;

function shadowMaterial(opacity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(FISH.shadow.color) },
      uOpacity: { value: opacity },
    },
    vertexShader: shadowVertexShader,
    fragmentShader: shadowFragmentShader,
    vertexColors: true,
    transparent: true,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

class GeometryBatch {
  private readonly values: Float32Array;
  private readonly attribute: THREE.BufferAttribute;
  private readonly colorValues?: Float32Array;
  private readonly colorAttribute?: THREE.BufferAttribute;
  private cursor = 0;
  private lastCommittedCursor = -1;
  private previewOrigin: Vec2 | null = null;
  private previewScale = 1;

  public constructor(
    private readonly geometry: THREE.BufferGeometry,
    capacity: number,
    includeColors = false,
  ) {
    this.values = new Float32Array(capacity);
    this.attribute = new THREE.BufferAttribute(this.values, 3);
    this.attribute.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute("position", this.attribute);
    this.geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(CANVAS_WIDTH * 0.5, CANVAS_HEIGHT * 0.5, 0),
      Math.hypot(CANVAS_WIDTH, CANVAS_HEIGHT),
    );
    if (includeColors) {
      this.colorValues = new Float32Array(capacity);
      this.colorAttribute = new THREE.BufferAttribute(this.colorValues, 3);
      this.colorAttribute.setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute("color", this.colorAttribute);
    }
  }

  public reset(): void {
    this.cursor = 0;
  }

  public setPreviewTransform(origin: Vec2 | null, scale = 1): void {
    this.previewOrigin = origin;
    this.previewScale = scale;
  }

  public point(point: Vec2, color: THREE.Color = DEFAULT_COLOR): void {
    if (this.cursor + 3 > this.values.length) return;
    this.values[this.cursor] = this.previewOrigin
      ? CANVAS_WIDTH * 0.5 + (point.x - this.previewOrigin.x) * this.previewScale
      : point.x;
    this.values[this.cursor + 1] = this.previewOrigin
      ? CANVAS_HEIGHT * 0.5 + (point.y - this.previewOrigin.y) * this.previewScale
      : point.y;
    this.values[this.cursor + 2] = 0;
    if (this.colorValues) {
      this.colorValues[this.cursor] = color.r;
      this.colorValues[this.cursor + 1] = color.g;
      this.colorValues[this.cursor + 2] = color.b;
    }
    this.cursor += 3;
  }

  public pointDirect(x: number, y: number, color: THREE.Color = DEFAULT_COLOR): void {
    if (this.cursor + 3 > this.values.length) return;
    this.values[this.cursor] = this.previewOrigin
      ? CANVAS_WIDTH * 0.5 + (x - this.previewOrigin.x) * this.previewScale
      : x;
    this.values[this.cursor + 1] = this.previewOrigin
      ? CANVAS_HEIGHT * 0.5 + (y - this.previewOrigin.y) * this.previewScale
      : y;
    this.values[this.cursor + 2] = 0;
    if (this.colorValues) {
      this.colorValues[this.cursor] = color.r;
      this.colorValues[this.cursor + 1] = color.g;
      this.colorValues[this.cursor + 2] = color.b;
    }
    this.cursor += 3;
  }

  public triangleDirect(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number,
    color: THREE.Color = DEFAULT_COLOR,
  ): void {
    this.pointDirect(ax, ay, color);
    this.pointDirect(bx, by, color);
    this.pointDirect(cx, cy, color);
  }

  public circleDirect(
    cx: number,
    cy: number,
    radius: number,
    color: THREE.Color = DEFAULT_COLOR,
    segments = 12,
  ): void {
    const step = (Math.PI * 2) / segments;
    let prevX = cx + radius;
    let prevY = cy;
    for (let index = 1; index <= segments; index += 1) {
      const angle = index * step;
      const nextX = cx + Math.cos(angle) * radius;
      const nextY = cy + Math.sin(angle) * radius;
      this.pointDirect(cx, cy, color);
      this.pointDirect(prevX, prevY, color);
      this.pointDirect(nextX, nextY, color);
      prevX = nextX;
      prevY = nextY;
    }
  }

  public lineDirect(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    color: THREE.Color = DEFAULT_COLOR,
  ): void {
    this.pointDirect(ax, ay, color);
    this.pointDirect(bx, by, color);
  }

  public ellipseDirect(
    cx: number,
    cy: number,
    fx: number,
    fy: number,
    nx: number,
    ny: number,
    forwardRadius: number,
    sideRadius: number,
    color: THREE.Color,
    phase: number,
    segments = 10,
  ): void {
    const step = (Math.PI * 2) / segments;
    const wobble0 =
      1 + Math.sin(phase) * 0.08 + Math.cos(-phase * 0.7) * 0.045;
    let prevX = cx + fx * (forwardRadius * wobble0);
    let prevY = cy + fy * (forwardRadius * wobble0);

    for (let index = 1; index <= segments; index += 1) {
      const angle = index * step;
      const wobble =
        1 +
        Math.sin(angle * 3 + phase) * 0.08 +
        Math.cos(angle * 2 - phase * 0.7) * 0.045;
      const fw = Math.cos(angle) * forwardRadius * wobble;
      const sw = Math.sin(angle) * sideRadius * wobble;
      const nextX = cx + fx * fw + nx * sw;
      const nextY = cy + fy * fw + ny * sw;
      this.pointDirect(cx, cy, color);
      this.pointDirect(prevX, prevY, color);
      this.pointDirect(nextX, nextY, color);
      prevX = nextX;
      prevY = nextY;
    }
  }

  public triangle(a: Vec2, b: Vec2, c: Vec2, color: THREE.Color = DEFAULT_COLOR): void {
    this.point(a, color);
    this.point(b, color);
    this.point(c, color);
  }

  public line(a: Vec2, b: Vec2, color: THREE.Color = DEFAULT_COLOR): void {
    this.point(a, color);
    this.point(b, color);
  }

  public circle(
    center: Vec2,
    radius: number,
    color: THREE.Color = DEFAULT_COLOR,
    segments = 12,
  ): void {
    this.circleDirect(center.x, center.y, radius, color, segments);
  }

  public ellipse(
    center: Vec2,
    forward: Vec2,
    normal: Vec2,
    forwardRadius: number,
    sideRadius: number,
    color: THREE.Color,
    phase: number,
    segments = 10,
  ): void {
    this.ellipseDirect(
      center.x,
      center.y,
      forward.x,
      forward.y,
      normal.x,
      normal.y,
      forwardRadius,
      sideRadius,
      color,
      phase,
      segments,
    );
  }

  public commit(): void {
    this.geometry.setDrawRange(0, this.cursor / 3);
    if (this.cursor === 0 && this.lastCommittedCursor === 0) return;
    this.lastCommittedCursor = this.cursor;
    if (this.cursor === 0) return;
    this.attribute.clearUpdateRanges();
    this.attribute.addUpdateRange(0, this.cursor);
    this.attribute.needsUpdate = true;
    if (this.colorAttribute) {
      this.colorAttribute.clearUpdateRanges();
      this.colorAttribute.addUpdateRange(0, this.cursor);
      this.colorAttribute.needsUpdate = true;
    }
  }
}

export class FishRenderer {
  public readonly canvas: HTMLCanvasElement;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly bedScene = new THREE.Scene();
  private readonly shadowScene = new THREE.Scene();
  private readonly fishShadowScene = new THREE.Scene();
  private readonly fishScene = new THREE.Scene();
  private readonly surfaceScene = new THREE.Scene();
  private readonly surfaceShadowScene = new THREE.Scene();
  private readonly surfaceObjectScene = new THREE.Scene();
  private readonly weatherScene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(
    0,
    CANVAS_WIDTH,
    0,
    CANVAS_HEIGHT,
    -10,
    10,
  );
  private readonly surfaceCamera = new THREE.Camera();
  private readonly underwaterTarget: THREE.WebGLRenderTarget;
  private readonly compositeTarget: THREE.WebGLRenderTarget;
  private readonly pondBed: PondBedPass;
  private readonly surfaceDisturbance = new SurfaceDisturbancePass();
  private readonly waterSurface: WaterSurfacePass;
  private readonly weather: WeatherPass;
  private readonly tinyFishRenderer = new TinyFishRenderer();
  private readonly duckweed = new DuckweedPass();
  public readonly lotusLeaves = new LotusLeavesPass();
  private readonly butterflies = new ButterflyPass();
  private readonly fishShadowMaterial = shadowMaterial(1);
  private readonly shadowTriangles: GeometryBatch;
  private readonly fishTriangles: GeometryBatch;
  private readonly outerTriangles: GeometryBatch;
  private readonly bodyTriangles: GeometryBatch;
  private readonly outlineLines: GeometryBatch;
  private readonly appearances = Array.from(
    { length: MAX_FISH + 2 },
    (_, index) => createFishAppearance(index),
  );
  private readonly depthAppearances = Array.from(
    { length: MAX_FISH + 2 },
    (_, index) => createFishAppearance(index),
  );
  private readonly shadowStrengthColor = new THREE.Color();
  private readonly targetFishShadowColor = new THREE.Color(FISH.shadow.color);
  private previousAppearanceTime = -1;
  private currentVisualDepth = 0;
  private previewFamilyIndex: number | null = null;
  public readonly pondClock = new PondClock();
  public readonly pixelBoat = new PixelBoat();
  public readonly pondFauna = new PondFaunaPass();
  public readonly seasonalDrift = new SeasonalDriftPass();
  public readonly paperLanterns = new PaperLanternsPass();
  private readonly lanternObstacles: LanternObstacles;
  private readonly underwaterClockScene = new THREE.Scene();
  private readonly floatingClockScene = new THREE.Scene();
  private readonly sortedActiveBuffer: number[] = [];
  private readonly clockCenterPos = vec(CANVAS_WIDTH * 0.5, CANVAS_HEIGHT * 0.48);
  private readonly clockDate = new Date();
  private readonly spineLeftX = new Float64Array(SPINE_NODES);
  private readonly spineLeftY = new Float64Array(SPINE_NODES);
  private readonly spineRightX = new Float64Array(SPINE_NODES);
  private readonly spineRightY = new Float64Array(SPINE_NODES);
  private readonly ribbonLX = new Float64Array(16);
  private readonly ribbonLY = new Float64Array(16);
  private readonly ribbonRX = new Float64Array(16);
  private readonly ribbonRY = new Float64Array(16);
  private readonly frozenTopX = new Float64Array(8);
  private readonly frozenTopY = new Float64Array(8);
  private currentShadowOx = 0;
  private currentShadowOy = 0;
  private activeSchool: School | null = null;
  private readonly handleBoatSplash = (splashPos: Vec2): void => {
    const school = this.activeSchool;
    if (!school) return;
    school.ripples.trigger("touch", splashPos);
    school.callTo(splashPos);
  };
  private readonly handleBoatWake = (wakePos: Vec2): void => {
    const school = this.activeSchool;
    if (!school) return;
    school.ripples.trigger("mouth", wakePos);
  };
  private activeWeatherId: WeatherPresetId = "sunny";

  public constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(CANVAS_WIDTH, CANVAS_HEIGHT, false);
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.underwaterTarget = new THREE.WebGLRenderTarget(CANVAS_WIDTH, CANVAS_HEIGHT, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.underwaterTarget.texture.generateMipmaps = false;

    this.compositeTarget = new THREE.WebGLRenderTarget(CANVAS_WIDTH, CANVAS_HEIGHT, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.compositeTarget.texture.generateMipmaps = false;

    this.pondBed = new PondBedPass();
    this.lanternObstacles = {
      lotusLeaves: this.lotusLeaves,
      boat: this.pixelBoat,
      school: null,
      pondClock: this.pondClock,
      pondFauna: this.pondFauna,
    };
    this.waterSurface = new WaterSurfacePass(
      this.underwaterTarget.texture,
      this.surfaceDisturbance.texture,
    );
    this.weather = new WeatherPass(this.compositeTarget.texture);
    this.bedScene.add(this.pondBed.mesh);
    this.shadowScene.add(
      this.lotusLeaves.shadowGroup,
      this.tinyFishRenderer.shadowGroup,
    );
    this.fishScene.add(this.tinyFishRenderer.group);
    this.surfaceScene.add(this.waterSurface.mesh);
    this.surfaceShadowScene.add(
      this.duckweed.shadowGroup,
      this.butterflies.shadowGroup,
      this.pixelBoat.shadowGroup,
      this.pondFauna.shadowGroup,
      this.seasonalDrift.shadowGroup,
      this.paperLanterns.shadowGroup,
    );
    this.surfaceObjectScene.add(
      this.duckweed.group,
      this.lotusLeaves.group,
      this.butterflies.group,
      this.pixelBoat.group,
      this.pondFauna.group,
      this.seasonalDrift.group,
      this.paperLanterns.group,
    );
    this.weatherScene.add(this.weather.mesh);

    const shadowGeometry = new THREE.BufferGeometry();
    const fishGeometry = new THREE.BufferGeometry();
    const lineGeometry = new THREE.BufferGeometry();
    shadowGeometry.name = "fish shadows";
    fishGeometry.name = "fish geometry";
    lineGeometry.name = "fish debug lines";
    this.shadowTriangles = new GeometryBatch(
      shadowGeometry,
      TRIANGLE_FLOAT_CAPACITY,
      true,
    );
    this.fishTriangles = new GeometryBatch(fishGeometry, TRIANGLE_FLOAT_CAPACITY * 2, true);
    this.outerTriangles = this.fishTriangles;
    this.bodyTriangles = this.fishTriangles;
    this.outlineLines = new GeometryBatch(lineGeometry, LINE_FLOAT_CAPACITY, true);

    const fishMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const lineMaterial = new THREE.LineBasicMaterial({
      vertexColors: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    const shadowMesh = new THREE.Mesh(shadowGeometry, this.fishShadowMaterial);
    const fishMesh = new THREE.Mesh(fishGeometry, fishMaterial);
    const lines = new THREE.LineSegments(lineGeometry, lineMaterial);
    shadowMesh.frustumCulled = false;
    fishMesh.frustumCulled = false;
    lines.frustumCulled = false;
    fishMesh.renderOrder = 1;
    lines.renderOrder = 2;
    this.fishShadowScene.add(shadowMesh);
    this.fishScene.add(fishMesh, lines);
    this.underwaterClockScene.add(this.pondClock.mesh);
  }

  public setClockMode(mode: ClockMode): void {
    this.pondClock.setMode(mode);
    if (mode === "off") {
      this.underwaterClockScene.remove(this.pondClock.mesh);
      this.floatingClockScene.remove(this.pondClock.mesh);
    } else if (mode === "submerged") {
      this.underwaterClockScene.add(this.pondClock.mesh);
      this.floatingClockScene.remove(this.pondClock.mesh);
    } else {
      this.floatingClockScene.add(this.pondClock.mesh);
      this.underwaterClockScene.remove(this.pondClock.mesh);
    }
  }

  public refreshConfig(): void {
    for (const section of [
      "koi", "koi-palettes", "tiny-fish", "pond-bed", "water",
      "lotus", "duckweed", "butterflies",
    ]) this.refreshSection(section);
  }

  public refreshSection(sectionId: string): void {
    switch (sectionId) {
      case "koi":
        this.targetFishShadowColor.setHex(FISH.shadow.color);
        // Eye color and the shared koi palette are baked into appearances.
        this.refreshFishAppearances();
        break;
      case "koi-palettes":
      case "koi-patterns":
        this.refreshFishAppearances();
        break;
      case "tiny-fish":
        this.tinyFishRenderer.refreshConfig();
        break;
      case "pond-bed":
        this.pondBed.refreshConfig();
        break;
      case "water":
        this.waterSurface.refreshConfig();
        break;
      case "lotus":
        this.lotusLeaves.refreshConfig();
        break;
      case "duckweed":
      case "duckweed-patches":
        this.duckweed.refreshConfig();
        break;
      case "butterflies":
        this.butterflies.refreshConfig(true);
        break;
      case "butterfly-spawns":
        this.butterflies.refreshConfig();
        break;
      default:
        break;
    }
  }

  private refreshFishAppearances(): void {
    for (let index = 0; index < this.appearances.length; index += 1) {
      this.appearances[index] = createFishAppearance(index);
      this.depthAppearances[index] = createFishAppearance(index);
    }
  }

  public resize(width: number, height: number, oldWidth: number, oldHeight: number): void {
    this.renderer.setSize(width, height, false);
    this.underwaterTarget.setSize(width, height);
    this.compositeTarget.setSize(width, height);
    this.camera.right = width;
    this.camera.bottom = height;
    this.camera.updateProjectionMatrix();
    this.pondBed.resize(width, height);
    this.surfaceDisturbance.resize(width, height);
    this.waterSurface.resize(width, height);
    this.butterflies.resize(width / oldWidth, height / oldHeight);
    this.pixelBoat.resize(width / oldWidth, height / oldHeight);
    this.pondFauna.resize(width / oldWidth, height / oldHeight);
    this.seasonalDrift.resize(width / oldWidth, height / oldHeight);
    this.paperLanterns.resize(width / oldWidth, height / oldHeight);
    this.pondClock.updatePosition();
    this.clockCenterPos.x = width * 0.5;
    this.clockCenterPos.y = height * 0.48;
  }

  public dispose(): void {
    this.lotusLeaves.dispose();
    this.pondFauna.dispose();
    this.seasonalDrift.dispose();
    this.paperLanterns.dispose();
    this.pixelBoat.dispose();
    this.pondClock.dispose();
    this.underwaterTarget.dispose();
    this.compositeTarget.dispose();
    this.surfaceDisturbance.dispose();
    this.fishShadowMaterial.dispose();
    this.weather.dispose();
    this.renderer.dispose();
  }

  public getLanternObstacles(school?: School | null): LanternObstacles {
    this.lanternObstacles.school = school ?? this.activeSchool;
    return this.lanternObstacles;
  }

  public setWeatherPreset(id: WeatherPresetId): void {
    this.activeWeatherId = id;
    this.weather.setPreset(id);
    this.pondClock.forceRedraw();
  }

  public setPreviewFamily(index: number | null): void {
    this.previewFamilyIndex = index;
  }

  public draw(school: School, time: number, showDebug: boolean): void {
    let frameDt = 0.016;
    if (this.previousAppearanceTime >= 0) {
      const deltaTime = Math.min(
        0.1,
        Math.max(0, time - this.previousAppearanceTime),
      );
      if (deltaTime > 0) {
        frameDt = Math.min(0.05, deltaTime);
      }
      const blend = 1 - Math.exp(-deltaTime * 2.25);
      this.fishShadowMaterial.uniforms.uColor.value.lerp(
        this.targetFishShadowColor,
        blend,
      );
    }
    this.previousAppearanceTime = time;
    this.shadowTriangles.reset();
    this.fishTriangles.reset();
    this.outlineLines.reset();

    const previewIndex = this.previewFamilyIndex;
    let selectedFishIndex = 0;
    if (previewIndex !== null) {
      for (let index = 0; index < school.count; index += 1) {
        if (
          index % KOI_PALETTES.length === previewIndex &&
          (index + 1) % FISH.tinyEvery !== 0
        ) {
          selectedFishIndex = index;
          break;
        }
      }
    }
    const transformOrigin = previewIndex === null
      ? null
      : school.fish[selectedFishIndex].position;
    const previewScale = previewIndex === null ? 1 : 1.6;
    this.shadowTriangles.setPreviewTransform(transformOrigin, previewScale);
    this.fishTriangles.setPreviewTransform(transformOrigin, previewScale);
    this.outlineLines.setPreviewTransform(transformOrigin, previewScale);

    school.getActiveIndicesInto(this.sortedActiveBuffer);
    // Stable insertion sort descending by depth (zero closure allocation; O(N) on nearly-sorted frames).
    const sorted = this.sortedActiveBuffer;
    const fishList = school.fish;
    for (let i = 1; i < sorted.length; i += 1) {
      const key = sorted[i];
      const keyDepth = fishList[key].depth;
      let j = i - 1;
      while (j >= 0 && fishList[sorted[j]].depth < keyDepth) {
        sorted[j + 1] = sorted[j];
        j -= 1;
      }
      sorted[j + 1] = key;
    }
    for (let i = 0; i < sorted.length; i += 1) {
      const index = sorted[i];
      if (previewIndex !== null && index !== selectedFishIndex) continue;
      const fish = fishList[index];
      this.buildRenderSpine(fish);
      const appearanceIndex = previewIndex ?? Math.min(index, this.appearances.length - 1);
      const appearance = this.depthAppearances[appearanceIndex];
      this.updateDepthAppearance(fish, this.appearances[appearanceIndex], appearance, time);
      this.drawKoi(fish, appearance);
      if (showDebug) this.drawDebug(fish, appearance);
    }

    this.shadowTriangles.commit();
    this.fishTriangles.commit();
    this.outlineLines.commit();
    this.tinyFishRenderer.group.visible = previewIndex === null;
    this.tinyFishRenderer.shadowGroup.visible = previewIndex === null;
    if (previewIndex === null) this.tinyFishRenderer.update(school.tinyFish);
    this.pondBed.update(time);
    this.surfaceDisturbance.render(
      this.renderer,
      school,
      time,
      previewIndex === null ? null : selectedFishIndex,
    );
    this.waterSurface.update(school, time);
    this.duckweed.update(time, school.ripples);
    this.lotusLeaves.update(time, school.ripples);
    const isNight = this.activeWeatherId === "moonlight";
    this.butterflies.group.visible = !isNight && previewIndex === null;
    this.butterflies.shadowGroup.visible = !isNight && previewIndex === null;
    if (!isNight && previewIndex === null) {
      this.butterflies.update(time);
    }
    this.pondFauna.update(frameDt, time, this.lotusLeaves, school.ripples, this.activeWeatherId);
    this.seasonalDrift.group.visible = previewIndex === null;
    this.seasonalDrift.shadowGroup.visible = previewIndex === null;
    this.paperLanterns.group.visible = previewIndex === null;
    this.paperLanterns.shadowGroup.visible = previewIndex === null;
    this.clockDate.setTime(Date.now());
    this.pondClock.update(this.clockDate, this.activeWeatherId, time, school.ripples);
    this.activeSchool = school;
    this.lanternObstacles.school = school;
    this.pixelBoat.update(
      time,
      school.ripples,
      this.activeWeatherId,
      this.handleBoatSplash,
      this.clockCenterPos,
      this.handleBoatWake,
      school,
    );
    if (previewIndex === null) {
      this.seasonalDrift.update(frameDt, time, school.ripples, school, this.lotusLeaves);
      this.paperLanterns.update(
        frameDt,
        time,
        this.activeWeatherId,
        school.ripples,
        this.lanternObstacles,
      );
    }

    this.renderer.setRenderTarget(this.underwaterTarget);
    this.renderer.clear();
    this.renderer.autoClear = false;
    this.renderer.render(this.bedScene, this.camera);
    this.renderer.render(this.shadowScene, this.camera);
    if (this.pondClock.options.enabled && this.pondClock.options.mode === "submerged") {
      this.renderer.render(this.underwaterClockScene, this.camera);
    }
    this.renderer.render(this.fishShadowScene, this.camera);
    this.renderer.render(this.fishScene, this.camera);
    this.renderer.autoClear = true;
    this.renderer.setRenderTarget(this.compositeTarget);
    this.renderer.clear();
    this.renderer.render(this.surfaceScene, this.surfaceCamera);
    this.renderer.autoClear = false;
    this.renderer.render(this.surfaceShadowScene, this.camera);
    this.renderer.render(this.surfaceObjectScene, this.camera);
    if (this.pondClock.options.enabled && this.pondClock.options.mode === "floating") {
      this.renderer.render(this.floatingClockScene, this.camera);
    }
    this.renderer.autoClear = true;
    this.weather.update(time);
    this.renderer.setRenderTarget(null);
    this.renderer.clear();
    this.renderer.render(this.weatherScene, this.surfaceCamera);
  }

  private buildRenderSpine(fish: Koi): void {
    fish.renderSpine[0].x = fish.spine[0].x;
    fish.renderSpine[0].y = fish.spine[0].y;
    const hCos = Math.cos(fish.heading);
    const hSin = Math.sin(fish.heading);
    for (let node = 1; node < SPINE_NODES; node += 1) {
      const t = node / (SPINE_NODES - 1);
      const previous = Math.max(0, node - 1);
      const next = Math.min(SPINE_NODES - 1, node + 1);
      const dx = fish.spine[previous].x - fish.spine[next].x;
      const dy = fish.spine[previous].y - fish.spine[next].y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;

      // Posterior concentration: head and pectoral thorax remain stable, propulsion concentrated in caudal tail
      const wave =
        fish.mutation === FishMutation.Frozen
          ? 0
          : Math.sin(fish.swimPhase - t * 5.8) *
            fish.bodyWidth *
            0.65 *
            SPINE_WAVE_ENVELOPE[node] *
            (0.10 + fish.tailEffort * 0.90);
      fish.renderSpine[node].x = fish.spine[node].x + nx * wave;
      fish.renderSpine[node].y = fish.spine[node].y + ny * wave;
    }
  }

  private widthAt(fish: Koi, node: number): number {
    return Math.max(0.7, fish.bodyWidth * SPINE_WIDTH_PROFILE[node]);
  }

  private visualDepth(depth: number): number {
    const range = Math.max(FISH.depth.visualEnd - FISH.depth.visualStart, 0.001);
    const linear = Math.max(
      0,
      Math.min(1, (depth - FISH.depth.visualStart) / range),
    );
    return linear * linear * (3 - 2 * linear);
  }

  private updateDepthAppearance(
    fish: Koi,
    source: FishAppearance,
    target: FishAppearance,
    time: number = 0,
  ): void {
    if (fish.mutation !== FishMutation.None) {
      applyMutationColors(
        target.base,
        target.accent,
        target.marking,
        target.fin,
        target.eye,
        fish.mutation,
        time,
      );
      const isLuminescent =
        fish.mutation === FishMutation.Umbra ||
        fish.mutation === FishMutation.Aurora ||
        fish.mutation === FishMutation.Midas ||
        fish.mutation === FishMutation.Electric ||
        fish.mutation === FishMutation.Nuclear ||
        fish.mutation === FishMutation.Mythical ||
        fish.mutation === FishMutation.RainbowCluster ||
        fish.mutation === FishMutation.Serene ||
        fish.mutation === FishMutation.Astraeus ||
        fish.mutation === FishMutation.Abyssal;
      const visualDepth = this.visualDepth(fish.depth) * (isLuminescent ? 0.35 : 1.0);
      this.applyDepthColor(target.base, target.base, visualDepth);
      this.applyDepthColor(target.accent, target.accent, visualDepth);
      this.applyDepthColor(target.marking, target.marking, visualDepth);
      this.applyDepthColor(target.fin, target.fin, visualDepth);
      this.applyDepthColor(target.eye, target.eye, visualDepth);
      return;
    }
    const visualDepth = this.visualDepth(fish.depth);
    this.applyDepthColor(source.base, target.base, visualDepth);
    this.applyDepthColor(source.accent, target.accent, visualDepth);
    this.applyDepthColor(source.marking, target.marking, visualDepth);
    this.applyDepthColor(source.fin, target.fin, visualDepth);
    this.applyDepthColor(source.eye, target.eye, visualDepth);
  }

  private applyDepthColor(
    source: THREE.Color,
    target: THREE.Color,
    visualDepth: number,
  ): void {
    const brightness = 1 + (FISH.depth.deepBrightness - 1) * visualDepth;
    const saturation = 1 + (FISH.depth.deepSaturation - 1) * visualDepth;
    const luminance = source.r * 0.2126 + source.g * 0.7152 + source.b * 0.0722;
    const [tintR, tintG, tintB] = FISH.depth.deepWaterTint;
    target.setRGB(
      (luminance + (source.r - luminance) * saturation) *
        brightness *
        (1 + (tintR - 1) * visualDepth),
      (luminance + (source.g - luminance) * saturation) *
        brightness *
        (1 + (tintG - 1) * visualDepth),
      (luminance + (source.b - luminance) * saturation) *
        brightness *
        (1 + (tintB - 1) * visualDepth),
    );
  }

  private silhouetteTriangleDirect(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number,
    color: THREE.Color,
  ): void {
    const ox = this.currentShadowOx;
    const oy = this.currentShadowOy;
    this.shadowTriangles.triangleDirect(
      ax + ox,
      ay + oy,
      bx + ox,
      by + oy,
      cx + ox,
      cy + oy,
      this.shadowStrengthColor,
    );
    this.outerTriangles.triangleDirect(ax, ay, bx, by, cx, cy, color);
  }

  private silhouetteCircleDirect(
    cx: number,
    cy: number,
    radius: number,
    color: THREE.Color,
  ): void {
    this.shadowTriangles.circleDirect(
      cx + this.currentShadowOx,
      cy + this.currentShadowOy,
      radius,
      this.shadowStrengthColor,
    );
    this.outerTriangles.circleDirect(cx, cy, radius, color);
  }

  private drawUmbraCelestialHalo(fish: Koi, appearance: FishAppearance): void {
    const s2 = fish.renderSpine[2];
    const s4 = fish.renderSpine[4];
    const ecx = (s2.x + s4.x) * 0.5;
    const ecy = (s2.y + s4.y) * 0.5;
    const voidRadius = Math.max(9.5, fish.bodyLength * 0.38);
    const rimThickness = Math.max(0.75, fish.bodyWidth * 0.16);
    const rimRadius = voidRadius + rimThickness;
    const numRays = 32;
    const angleStep = (Math.PI * 2) / numRays;
    const baseRotation = fish.swimPhase * 0.15;
    const halfArc = angleStep * 0.38;
    const innerHalfArc = angleStep * 0.16;

    const goldColor = appearance.accent;
    const lavenderColor = appearance.marking;

    // 1. Detailed radiating sunbeams / god rays in 360 degrees
    for (let j = 0; j < numRays; j += 1) {
      const angle = j * angleStep + baseRotation;
      const rayColor = j % 2 === 0 ? goldColor : lavenderColor;

      const mod4 = j % 4;
      const shimmer = Math.sin(fish.swimPhase * 1.8 + j * 0.85) * 0.12;
      const reachMultiplier =
        mod4 === 0 ? 2.20 + shimmer : mod4 === 2 ? 1.80 + shimmer : 1.42 + shimmer;

      const rayReach = voidRadius * reachMultiplier;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const aMinus = angle - halfArc;
      const aPlus = angle + halfArc;

      this.outerTriangles.triangleDirect(
        ecx + Math.cos(aMinus) * rimRadius,
        ecy + Math.sin(aMinus) * rimRadius,
        ecx + cosA * rayReach,
        ecy + sinA * rayReach,
        ecx + Math.cos(aPlus) * rimRadius,
        ecy + Math.sin(aPlus) * rimRadius,
        rayColor,
      );

      // Detailed inner core for primary beams to make rays look sharp and multi-layered
      if (mod4 === 0 || mod4 === 2) {
        const iaMinus = angle - innerHalfArc;
        const iaPlus = angle + innerHalfArc;
        const innerReach = rayReach * 0.90;
        this.outerTriangles.triangleDirect(
          ecx + Math.cos(iaMinus) * rimRadius,
          ecy + Math.sin(iaMinus) * rimRadius,
          ecx + cosA * innerReach,
          ecy + sinA * innerReach,
          ecx + Math.cos(iaPlus) * rimRadius,
          ecy + Math.sin(iaPlus) * rimRadius,
          appearance.eye,
        );
      }
    }

    // 2. Radiant Solar Neon Gold Ring
    const segments = 28;
    const segStep = (Math.PI * 2) / segments;
    let prevCos = 1;
    let prevSin = 0;
    for (let s = 1; s <= segments; s += 1) {
      const a2 = s * segStep;
      const nextCos = Math.cos(a2);
      const nextSin = Math.sin(a2);

      const in1x = ecx + prevCos * voidRadius;
      const in1y = ecy + prevSin * voidRadius;
      const in2x = ecx + nextCos * voidRadius;
      const in2y = ecy + nextSin * voidRadius;
      const out1x = ecx + prevCos * rimRadius;
      const out1y = ecy + prevSin * rimRadius;
      const out2x = ecx + nextCos * rimRadius;
      const out2y = ecy + nextSin * rimRadius;

      this.outerTriangles.triangleDirect(in1x, in1y, out1x, out1y, out2x, out2y, goldColor);
      this.outerTriangles.triangleDirect(in1x, in1y, out2x, out2y, in2x, in2y, goldColor);
      prevCos = nextCos;
      prevSin = nextSin;
    }

    // 3. Deep Cosmic Void Core (Black moon circle behind koi)
    this.outerTriangles.circleDirect(ecx, ecy, voidRadius, appearance.base, segments);
  }

  private drawKoi(fish: Koi, appearance: FishAppearance): void {
    const visualDepth = this.visualDepth(fish.depth);
    this.currentVisualDepth = visualDepth;
    this.currentShadowOx = FISH.shadow.offset.x + FISH.shadow.depthOffset.x * visualDepth;
    this.currentShadowOy = FISH.shadow.offset.y + FISH.shadow.depthOffset.y * visualDepth;

    const hCos = Math.cos(fish.heading);
    const hSin = Math.sin(fish.heading);

    if (fish.mutation === FishMutation.Umbra) {
      this.drawUmbraCelestialHalo(fish, appearance);
    } else if (fish.mutation === FishMutation.Frozen) {
      this.drawFrozenIceCubeShadow(fish, hCos, hSin);
    }

    const shadowOpacity =
      FISH.shadow.surfaceOpacity +
      (FISH.shadow.deepOpacity - FISH.shadow.surfaceOpacity) * visualDepth;
    this.shadowStrengthColor.setRGB(shadowOpacity, shadowOpacity, shadowOpacity);

    const spine = fish.renderSpine;
    const leftX = this.spineLeftX;
    const leftY = this.spineLeftY;
    const rightX = this.spineRightX;
    const rightY = this.spineRightY;

    for (let node = 0; node < SPINE_NODES; node += 1) {
      const previous = node > 0 ? node - 1 : 0;
      const next = node < SPINE_NODES - 1 ? node + 1 : SPINE_NODES - 1;
      const dx = spine[previous].x - spine[next].x;
      const dy = spine[previous].y - spine[next].y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const halfWidth = this.widthAt(fish, node);
      const px = spine[node].x;
      const py = spine[node].y;
      leftX[node] = px + nx * halfWidth;
      leftY[node] = py + ny * halfWidth;
      rightX[node] = px - nx * halfWidth;
      rightY[node] = py - ny * halfWidth;
    }

    const pectoralFront = 3;
    const pectoralCenter = 4;
    const pectoralBack = 6;
    const pdx = spine[pectoralCenter - 1].x - spine[pectoralCenter + 1].x;
    const pdy = spine[pectoralCenter - 1].y - spine[pectoralCenter + 1].y;
    const pLen = Math.sqrt(pdx * pdx + pdy * pdy);
    const ptx = pLen > 0.0001 ? pdx / pLen : hCos;
    const pty = pLen > 0.0001 ? pdy / pLen : hSin;
    const pnx = -pty;
    const pny = ptx;

    const isFrozen = fish.mutation === FishMutation.Frozen;
    const gulpProgress = isFrozen
      ? 0
      : fish.gulpAnimation / Math.max(FISH.feeding.animationDurationSeconds, 0.001);
    const gulpPaddle = Math.sin(Math.PI * gulpProgress) * 0.85;
    const paddleActivity = isFrozen
      ? 0
      : (fish.state === SwimState.Hover ? 1 : fish.state === SwimState.Pivot ? 0.85 : 0.45)
        + gulpPaddle;
    const finPulse = isFrozen
      ? 0.85
      : 0.82 +
        paddleActivity * 0.25 * Math.sin(fish.swimPhase * 0.64 + fish.phaseOffset);
    const pectoralReach =
      fish.bodyWidth * (0.55 + paddleActivity * 0.25) * finPulse;
    const pecBackShift = -fish.bodyWidth * 0.22;
    const lpX = leftX[pectoralCenter] + pnx * pectoralReach + ptx * pecBackShift;
    const lpY = leftY[pectoralCenter] + pny * pectoralReach + pty * pecBackShift;
    const rpX = rightX[pectoralCenter] - pnx * pectoralReach + ptx * pecBackShift;
    const rpY = rightY[pectoralCenter] - pny * pectoralReach + pty * pecBackShift;

    this.silhouetteTriangleDirect(
      leftX[pectoralFront],
      leftY[pectoralFront],
      lpX,
      lpY,
      leftX[pectoralBack],
      leftY[pectoralBack],
      appearance.fin,
    );
    this.silhouetteTriangleDirect(
      rightX[pectoralFront],
      rightY[pectoralFront],
      rightX[pectoralBack],
      rightY[pectoralBack],
      rpX,
      rpY,
      appearance.fin,
    );

    const pelvicFront = 7;
    const pelvicCenter = 8;
    const pelvicBack = 9;
    const pvdx = spine[pelvicCenter - 1].x - spine[pelvicCenter + 1].x;
    const pvdy = spine[pelvicCenter - 1].y - spine[pelvicCenter + 1].y;
    const pvLen = Math.sqrt(pvdx * pvdx + pvdy * pvdy);
    const pvtx = pvLen > 0.0001 ? pvdx / pvLen : hCos;
    const pvty = pvLen > 0.0001 ? pvdy / pvLen : hSin;
    const pvnx = -pvty;
    const pvny = pvtx;
    const pelvicReach = fish.bodyWidth * (0.28 + 0.05 * finPulse);
    this.silhouetteTriangleDirect(
      leftX[pelvicFront],
      leftY[pelvicFront],
      leftX[pelvicCenter] + pvnx * pelvicReach,
      leftY[pelvicCenter] + pvny * pelvicReach,
      leftX[pelvicBack],
      leftY[pelvicBack],
      appearance.fin,
    );
    this.silhouetteTriangleDirect(
      rightX[pelvicFront],
      rightY[pelvicFront],
      rightX[pelvicBack],
      rightY[pelvicBack],
      rightX[pelvicCenter] - pvnx * pelvicReach,
      rightY[pelvicCenter] - pvny * pelvicReach,
      appearance.fin,
    );

    for (let node = SPINE_NODES - 2; node >= 0; node -= 1) {
      const next = node + 1;
      this.silhouetteTriangleDirect(
        leftX[node],
        leftY[node],
        rightX[node],
        rightY[node],
        rightX[next],
        rightY[next],
        appearance.base,
      );
      this.silhouetteTriangleDirect(
        leftX[node],
        leftY[node],
        rightX[next],
        rightY[next],
        leftX[next],
        leftY[next],
        appearance.base,
      );
    }

    const hdx = spine[0].x - spine[1].x;
    const hdy = spine[0].y - spine[1].y;
    const hLen = Math.sqrt(hdx * hdx + hdy * hdy);
    const hfx = hLen > 0.0001 ? hdx / hLen : hCos;
    const hfy = hLen > 0.0001 ? hdy / hLen : hSin;
    const hnx = -hfy;
    const hny = hfx;
    const noseX = spine[0].x + hfx * (fish.bodyWidth * 0.43);
    const noseY = spine[0].y + hfy * (fish.bodyWidth * 0.43);
    const headWidth0 = this.widthAt(fish, 0);
    const noseHalfWidth = headWidth0 * 0.72;
    const noseLX = noseX + hnx * noseHalfWidth;
    const noseLY = noseY + hny * noseHalfWidth;
    const noseRX = noseX - hnx * noseHalfWidth;
    const noseRY = noseY - hny * noseHalfWidth;
    this.silhouetteTriangleDirect(
      leftX[0],
      leftY[0],
      noseLX,
      noseLY,
      noseRX,
      noseRY,
      appearance.base,
    );
    this.silhouetteTriangleDirect(
      leftX[0],
      leftY[0],
      noseRX,
      noseRY,
      rightX[0],
      rightY[0],
      appearance.base,
    );
    this.silhouetteCircleDirect(
      noseX,
      noseY,
      Math.max(1, noseHalfWidth * 0.72),
      appearance.base,
    );

    const tailNode = SPINE_NODES - 1;
    const tailPos = spine[tailNode];
    const tdx = spine[tailNode - 1].x - tailPos.x;
    const tdy = spine[tailNode - 1].y - tailPos.y;
    const tLen = Math.sqrt(tdx * tdx + tdy * tdy);
    const tfx = tLen > 0.0001 ? tdx / tLen : hCos;
    const tfy = tLen > 0.0001 ? tdy / tLen : hSin;
    const tnx = -tfy;
    const tny = tfx;
    const tailSpread = isFrozen
      ? fish.bodyWidth * 0.58
      : fish.bodyWidth * (0.58 + 0.08 * Math.sin(fish.swimPhase - 0.8));
    const tailExt = -fish.bodyWidth * 1.38;
    const tailBackX = tailPos.x + tfx * tailExt;
    const tailBackY = tailPos.y + tfy * tailExt;
    const notchX = tailPos.x - tfx * (fish.bodyWidth * 0.86);
    const notchY = tailPos.y - tfy * (fish.bodyWidth * 0.86);
    this.silhouetteTriangleDirect(
      tailPos.x,
      tailPos.y,
      tailBackX + tnx * tailSpread,
      tailBackY + tny * tailSpread,
      notchX,
      notchY,
      appearance.fin,
    );
    this.silhouetteTriangleDirect(
      tailPos.x,
      tailPos.y,
      notchX,
      notchY,
      tailBackX - tnx * tailSpread,
      tailBackY - tny * tailSpread,
      appearance.fin,
    );

    // Pattern positions are authored in normalized body space. The shapes sample
    // the live spine, so they stay attached when the fish bends and turns.
    const patches = patchesFor(appearance);
    for (let patchIndex = 0; patchIndex < patches.length; patchIndex += 1) {
      const patch = patches[patchIndex];
      const spinePosition = patch.position * (SPINE_NODES - 1);
      const node = Math.min(SPINE_NODES - 2, Math.floor(spinePosition));
      const amount = spinePosition - node;
      const spA = spine[node];
      const spB = spine[node + 1];
      const cx = spA.x + (spB.x - spA.x) * amount;
      const cy = spA.y + (spB.y - spA.y) * amount;
      const previous = node > 0 ? node - 1 : 0;
      const next = Math.min(SPINE_NODES - 1, node + 2);
      const fdx = spine[previous].x - spine[next].x;
      const fdy = spine[previous].y - spine[next].y;
      const fLen = Math.sqrt(fdx * fdx + fdy * fdy);
      const fx = fLen > 0.0001 ? fdx / fLen : hCos;
      const fy = fLen > 0.0001 ? fdy / fLen : hSin;
      const nx = -fy;
      const ny = fx;
      const localWidth =
        this.widthAt(fish, node) * (1 - amount) +
        this.widthAt(fish, node + 1) * amount;
      const offsetDist = localWidth * patch.offset;
      const patchColor =
        patch.color === "accent" ? appearance.accent : appearance.marking;

      this.bodyTriangles.ellipseDirect(
        cx + nx * offsetDist,
        cy + ny * offsetDist,
        fx,
        fy,
        nx,
        ny,
        fish.bodyLength * patch.length,
        localWidth * patch.width,
        patchColor,
        patchIndex * 1.73 + patch.position * 5.1,
      );
    }

    const eyeAnchorX = spine[0].x + hfx * (fish.bodyWidth * 0.08);
    const eyeAnchorY = spine[0].y + hfy * (fish.bodyWidth * 0.08);
    const eyeOffset = headWidth0 * 0.58;
    const eyeRadius = Math.max(0.58, fish.bodyWidth * 0.11);
    this.bodyTriangles.circleDirect(
      eyeAnchorX + hnx * eyeOffset,
      eyeAnchorY + hny * eyeOffset,
      eyeRadius,
      appearance.eye,
      6,
    );
    this.bodyTriangles.circleDirect(
      eyeAnchorX - hnx * eyeOffset,
      eyeAnchorY - hny * eyeOffset,
      eyeRadius,
      appearance.eye,
      6,
    );

    if (fish.mutation === FishMutation.Bunny) {
      const earOffset = headWidth0 * 0.42;
      const earLength = fish.bodyLength * 0.22;
      const earWidth = fish.bodyWidth * 0.28;
      const wiggle = Math.sin(fish.swimPhase * 0.85) * 0.12;

      // Left ear (beige outer + pastel pink inner)
      const lbX = spine[0].x + hnx * earOffset;
      const lbY = spine[0].y + hny * earOffset;
      const lRawX = hfx * (-0.75 + wiggle) + hnx * 0.45;
      const lRawY = hfy * (-0.75 + wiggle) + hny * 0.45;
      const lLen = Math.sqrt(lRawX * lRawX + lRawY * lRawY);
      const ldx = lLen > 0.0001 ? lRawX / lLen : -hfx;
      const ldy = lLen > 0.0001 ? lRawY / lLen : -hfy;
      const lnx = -ldy;
      const lny = ldx;
      const halfEarW = earWidth * 0.5;
      const innerEarW = earWidth * 0.26;

      this.silhouetteTriangleDirect(
        lbX + lnx * halfEarW,
        lbY + lny * halfEarW,
        lbX + ldx * earLength,
        lbY + ldy * earLength,
        lbX - lnx * halfEarW,
        lbY - lny * halfEarW,
        appearance.base,
      );
      this.bodyTriangles.triangleDirect(
        lbX + lnx * innerEarW,
        lbY + lny * innerEarW,
        lbX + ldx * (earLength * 0.72),
        lbY + ldy * (earLength * 0.72),
        lbX - lnx * innerEarW,
        lbY - lny * innerEarW,
        appearance.accent,
      );

      // Right ear (beige outer + pastel pink inner)
      const rbX = spine[0].x - hnx * earOffset;
      const rbY = spine[0].y - hny * earOffset;
      const rRawX = hfx * (-0.75 - wiggle) - hnx * 0.45;
      const rRawY = hfy * (-0.75 - wiggle) - hny * 0.45;
      const rLen = Math.sqrt(rRawX * rRawX + rRawY * rRawY);
      const rdx = rLen > 0.0001 ? rRawX / rLen : -hfx;
      const rdy = rLen > 0.0001 ? rRawY / rLen : -hfy;
      const rnx = -rdy;
      const rny = rdx;

      this.silhouetteTriangleDirect(
        rbX + rnx * halfEarW,
        rbY + rny * halfEarW,
        rbX - rnx * halfEarW,
        rbY - rny * halfEarW,
        rbX + rdx * earLength,
        rbY + rdy * earLength,
        appearance.base,
      );
      this.bodyTriangles.triangleDirect(
        rbX + rnx * innerEarW,
        rbY + rny * innerEarW,
        rbX + rdx * (earLength * 0.72),
        rbY + rdy * (earLength * 0.72),
        rbX - rnx * innerEarW,
        rbY - rny * innerEarW,
        appearance.accent,
      );
    }

    if (fish.mutation === FishMutation.Umbra) {
      const ecx = (spine[2].x + spine[4].x) * 0.5;
      const ecy = (spine[2].y + spine[4].y) * 0.5;
      const voidRadius = Math.max(9.5, fish.bodyLength * 0.38);
      const rimRadius = voidRadius + Math.max(0.75, fish.bodyWidth * 0.16);

      // Neon Gold & Lavender Dorsal Crest: illuminates the fish body with radiant solar neon facets
      for (let node = 0; node < 5; node += 1) {
        const p1 = spine[node];
        const p2 = spine[node + 1];
        const dx = p1.x - p2.x;
        const dy = p1.y - p2.y;
        const dLen = Math.sqrt(dx * dx + dy * dy);
        const tx = dLen > 0.0001 ? dx / dLen : hCos;
        const ty = dLen > 0.0001 ? dy / dLen : hSin;
        const nx = -ty;
        const ny = tx;
        const ridgeWidth = this.widthAt(fish, node) * 0.42;
        const nextRidgeW = ridgeWidth * 0.8;

        const l1x = p1.x + nx * ridgeWidth;
        const l1y = p1.y + ny * ridgeWidth;
        const r1x = p1.x - nx * ridgeWidth;
        const r1y = p1.y - ny * ridgeWidth;
        const l2x = p2.x + nx * nextRidgeW;
        const l2y = p2.y + ny * nextRidgeW;
        const r2x = p2.x - nx * nextRidgeW;
        const r2y = p2.y - ny * nextRidgeW;

        const facetColor = node % 2 === 0 ? appearance.accent : appearance.marking;
        this.bodyTriangles.triangleDirect(l1x, l1y, l2x, l2y, r2x, r2y, facetColor);
        this.bodyTriangles.triangleDirect(l1x, l1y, r2x, r2y, r1x, r1y, facetColor);
      }

      // 6 Orbiting cosmic solar flare plasma particles around the celestial rim
      const partRadius = Math.max(0.75, fish.bodyWidth * 0.15);
      for (let k = 0; k < 6; k += 1) {
        const particleAngle = fish.swimPhase * 1.5 + k * ((Math.PI * 2) / 6);
        const orbitDist = rimRadius * (1.06 + 0.08 * Math.sin(fish.swimPhase * 2.4 + k));
        const px = ecx + Math.cos(particleAngle) * orbitDist;
        const py = ecy + Math.sin(particleAngle) * orbitDist;
        const particleColor = k % 2 === 0 ? appearance.marking : appearance.accent;
        this.bodyTriangles.circleDirect(px, py, partRadius, particleColor, 6);
      }
    }

    if (fish.mutation === FishMutation.Midas) {
      this.drawMidasGlimmers(fish, appearance, hCos, hSin);
    } else if (fish.mutation === FishMutation.Electric) {
      this.drawElectricLightning(fish, appearance, hCos, hSin);
    } else if (fish.mutation === FishMutation.Frozen) {
      this.drawFrozenIceCube(fish, appearance, hCos, hSin);
    } else if (fish.mutation === FishMutation.Nuclear) {
      this.drawNuclearRadioactive(fish, appearance, hCos, hSin);
    } else if (fish.mutation === FishMutation.Mythical) {
      this.drawMythicalChromaticAura(fish, appearance, hCos, hSin);
    } else if (fish.mutation === FishMutation.RainbowCluster) {
      this.drawRainbowClusterGems(fish, appearance, hCos, hSin);
    } else if (fish.mutation === FishMutation.Ishmael) {
      this.drawIshmaelFeatures(fish, appearance, hCos, hSin);
    } else if (fish.mutation === FishMutation.Serene) {
      this.drawSereneWispsAndStars(fish, appearance, hCos, hSin);
    } else if (fish.mutation === FishMutation.Astraeus) {
      this.drawAstraeusWispsAndStars(fish, appearance, hCos, hSin);
    } else if (fish.mutation === FishMutation.Abyssal) {
      this.drawAbyssalDepths(fish, appearance, hCos, hSin);
    }
  }

  private drawMidasGlimmers(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const spine = fish.renderSpine;
    // 1. Shimmering dorsal gold highlight ridge
    for (let node = 1; node < 6; node += 1) {
      const p1 = spine[node];
      const p2 = spine[node + 1];
      const dx = p1.x - p2.x;
      const dy = p1.y - p2.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const ridgeW = this.widthAt(fish, node) * 0.28;
      const r2W = ridgeW * 0.75;
      const l1x = p1.x + nx * ridgeW;
      const l1y = p1.y + ny * ridgeW;
      const r1x = p1.x - nx * ridgeW;
      const r1y = p1.y - ny * ridgeW;
      const l2x = p2.x + nx * r2W;
      const l2y = p2.y + ny * r2W;
      const r2x = p2.x - nx * r2W;
      const r2y = p2.y - ny * r2W;
      this.bodyTriangles.triangleDirect(l1x, l1y, l2x, l2y, r2x, r2y, appearance.accent);
      this.bodyTriangles.triangleDirect(l1x, l1y, r2x, r2y, r1x, r1y, appearance.accent);
    }

    // 2. Twinkling 4-pointed specular diamond star glimmers
    for (let i = 0; i < MIDAS_SPARKLE_NODES.length; i += 1) {
      const node = MIDAS_SPARKLE_NODES[i];
      const center = spine[node];
      const phase = fish.swimPhase * 3.4 + i * 1.57;
      const sVal = Math.sin(phase);
      if (sVal <= 0) continue;
      const s2 = sVal * sVal;
      const intensity = s2 * s2;
      if (intensity < 0.08) continue;

      const pPrev = spine[node > 0 ? node - 1 : 0];
      const pNext = spine[node < SPINE_NODES - 1 ? node + 1 : SPINE_NODES - 1];
      const dx = pPrev.x - pNext.x;
      const dy = pPrev.y - pNext.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;

      const reach = intensity * fish.bodyWidth * 0.95;
      const waist = reach * 0.20;
      const cx = center.x;
      const cy = center.y;

      const wTopLx = cx + nx * waist;
      const wTopLy = cy + ny * waist;
      const wTopRx = cx - nx * waist;
      const wTopRy = cy - ny * waist;
      const wSideTx = cx + tx * waist;
      const wSideTy = cy + ty * waist;
      const wSideBx = cx - tx * waist;
      const wSideBy = cy - ty * waist;

      this.bodyTriangles.triangleDirect(cx + tx * reach, cy + ty * reach, wTopLx, wTopLy, wTopRx, wTopRy, appearance.eye);
      this.bodyTriangles.triangleDirect(cx - tx * reach, cy - ty * reach, wTopRx, wTopRy, wTopLx, wTopLy, appearance.eye);
      this.bodyTriangles.triangleDirect(cx + nx * reach, cy + ny * reach, wSideTx, wSideTy, wSideBx, wSideBy, appearance.eye);
      this.bodyTriangles.triangleDirect(cx - nx * reach, cy - ny * reach, wSideBx, wSideBy, wSideTx, wSideTy, appearance.eye);
    }
  }

  private drawElectricLightning(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const spine = fish.renderSpine;
    const boltThickness = Math.max(0.65, fish.bodyWidth * 0.14);
    const boltThickness2 = boltThickness * 0.7;

    // Crackling zigzag lightning arcs across the dorsal spine
    for (let node = 1; node < 8; node += 1) {
      const p1 = spine[node];
      const p2 = spine[node + 1];
      const dx = p1.x - p2.x;
      const dy = p1.y - p2.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;

      const jitter = Math.sin(fish.swimPhase * 19.0 + node * 7.7) * (Math.cos(node * 4.3) > 0 ? 1 : -1);
      const halfW = this.widthAt(fish, node);
      const boltX = (p1.x + p2.x) * 0.5 + nx * (jitter * halfW * 0.85);
      const boltY = (p1.y + p2.y) * 0.5 + ny * (jitter * halfW * 0.85);

      const bdx = p1.x - boltX;
      const bdy = p1.y - boltY;
      const bLen = Math.sqrt(bdx * bdx + bdy * bdy);
      const btx = bLen > 0.0001 ? bdx / bLen : nx;
      const bty = bLen > 0.0001 ? bdy / bLen : ny;
      const bnx = -bty;
      const bny = btx;

      this.bodyTriangles.triangleDirect(
        p1.x + bnx * boltThickness,
        p1.y + bny * boltThickness,
        boltX,
        boltY,
        p1.x - bnx * boltThickness,
        p1.y - bny * boltThickness,
        appearance.accent,
      );
      this.bodyTriangles.triangleDirect(
        boltX,
        boltY,
        p2.x + bnx * boltThickness2,
        p2.y + bny * boltThickness2,
        p2.x - bnx * boltThickness2,
        p2.y - bny * boltThickness2,
        appearance.accent,
      );

      // Neon white core in high-voltage segments
      if (Math.abs(jitter) > 0.6) {
        this.bodyTriangles.circleDirect(boltX, boltY, Math.max(0.6, boltThickness2), appearance.eye, 5);
      }
    }

    // High frequency spark discharges along lateral perimeter
    const sparkRad = Math.max(0.6, fish.bodyWidth * 0.12);
    for (let s = 0; s < 3; s += 1) {
      const sparkAngle = fish.swimPhase * 14.0 + s * 2.1;
      const sparkDist = fish.bodyWidth * (1.1 + 0.3 * Math.sin(sparkAngle * 2.5));
      const center = spine[3 + s * 2];
      this.bodyTriangles.circleDirect(
        center.x + Math.cos(sparkAngle) * sparkDist,
        center.y + Math.sin(sparkAngle) * sparkDist,
        sparkRad,
        appearance.eye,
        4,
      );
    }
  }

  private drawFrozenIceCubeShadow(fish: Koi, hCos: number, hSin: number): void {
    const s0 = fish.renderSpine[0];
    const sLast = fish.renderSpine[SPINE_NODES - 1];
    const scx = (s0.x + sLast.x) * 0.5 + this.currentShadowOx;
    const scy = (s0.y + sLast.y) * 0.5 + this.currentShadowOy;
    const nx = -hSin;
    const ny = hCos;

    const halfL = fish.bodyLength * 0.65;
    const halfW = fish.bodyWidth * 2.1;
    const b = halfW * 0.35;

    const vx = this.frozenTopX;
    const vy = this.frozenTopY;
    const lx0 = halfL; const ly0 = halfW - b;
    const lx1 = halfL - b; const ly1 = halfW;
    const lx2 = -halfL + b; const ly2 = halfW;
    const lx3 = -halfL; const ly3 = halfW - b;
    const lx4 = -halfL; const ly4 = -halfW + b;
    const lx5 = -halfL + b; const ly5 = -halfW;
    const lx6 = halfL - b; const ly6 = -halfW;
    const lx7 = halfL; const ly7 = -halfW + b;

    vx[0] = scx + hCos * lx0 + nx * ly0; vy[0] = scy + hSin * lx0 + ny * ly0;
    vx[1] = scx + hCos * lx1 + nx * ly1; vy[1] = scy + hSin * lx1 + ny * ly1;
    vx[2] = scx + hCos * lx2 + nx * ly2; vy[2] = scy + hSin * lx2 + ny * ly2;
    vx[3] = scx + hCos * lx3 + nx * ly3; vy[3] = scy + hSin * lx3 + ny * ly3;
    vx[4] = scx + hCos * lx4 + nx * ly4; vy[4] = scy + hSin * lx4 + ny * ly4;
    vx[5] = scx + hCos * lx5 + nx * ly5; vy[5] = scy + hSin * lx5 + ny * ly5;
    vx[6] = scx + hCos * lx6 + nx * ly6; vy[6] = scy + hSin * lx6 + ny * ly6;
    vx[7] = scx + hCos * lx7 + nx * ly7; vy[7] = scy + hSin * lx7 + ny * ly7;

    const opacity =
      (FISH.shadow.surfaceOpacity +
        (FISH.shadow.deepOpacity - FISH.shadow.surfaceOpacity) *
          this.currentVisualDepth) * 1.15;
    this.shadowStrengthColor.setRGB(opacity, opacity, opacity);

    for (let i = 0; i < 8; i += 1) {
      const next = (i + 1) & 7;
      this.shadowTriangles.triangleDirect(
        scx, scy, vx[i], vy[i], vx[next], vy[next], this.shadowStrengthColor,
      );
    }
  }

  private drawFrozenIceCube(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const s0 = fish.renderSpine[0];
    const sLast = fish.renderSpine[SPINE_NODES - 1];
    const cx = (s0.x + sLast.x) * 0.5;
    const cy = (s0.y + sLast.y) * 0.5;
    const nx = -hSin;
    const ny = hCos;

    const halfL = fish.bodyLength * 0.64;
    const halfW = fish.bodyWidth * 2.05;
    const b = halfW * 0.34;

    const tx = this.frozenTopX;
    const ty = this.frozenTopY;
    const lx0 = halfL; const ly0 = halfW - b;
    const lx1 = halfL - b; const ly1 = halfW;
    const lx2 = -halfL + b; const ly2 = halfW;
    const lx3 = -halfL; const ly3 = halfW - b;
    const lx4 = -halfL; const ly4 = -halfW + b;
    const lx5 = -halfL + b; const ly5 = -halfW;
    const lx6 = halfL - b; const ly6 = -halfW;
    const lx7 = halfL; const ly7 = -halfW + b;

    tx[0] = cx + hCos * lx0 + nx * ly0; ty[0] = cy + hSin * lx0 + ny * ly0;
    tx[1] = cx + hCos * lx1 + nx * ly1; ty[1] = cy + hSin * lx1 + ny * ly1;
    tx[2] = cx + hCos * lx2 + nx * ly2; ty[2] = cy + hSin * lx2 + ny * ly2;
    tx[3] = cx + hCos * lx3 + nx * ly3; ty[3] = cy + hSin * lx3 + ny * ly3;
    tx[4] = cx + hCos * lx4 + nx * ly4; ty[4] = cy + hSin * lx4 + ny * ly4;
    tx[5] = cx + hCos * lx5 + nx * ly5; ty[5] = cy + hSin * lx5 + ny * ly5;
    tx[6] = cx + hCos * lx6 + nx * ly6; ty[6] = cy + hSin * lx6 + ny * ly6;
    tx[7] = cx + hCos * lx7 + nx * ly7; ty[7] = cy + hSin * lx7 + ny * ly7;

    // 1. South-facing 3D extrusion side bevels (darker refraction cyan)
    const extX = 1.5;
    const extY = 3.2;
    for (let i = 0; i < 4; i += 1) {
      const next = (i + 1) & 7;
      const tix = tx[i]; const tiy = ty[i];
      const tnx = tx[next]; const tny = ty[next];
      this.outerTriangles.triangleDirect(
        tix, tiy, tix + extX, tiy + extY, tnx + extX, tny + extY, appearance.marking,
      );
      this.outerTriangles.triangleDirect(
        tix, tiy, tnx + extX, tny + extY, tnx, tny, appearance.marking,
      );
    }

    // 2. Translucent top ice face (pale glacial cyan)
    for (let i = 0; i < 8; i += 1) {
      const next = (i + 1) & 7;
      const facetColor = i % 2 === 0 ? appearance.base : appearance.fin;
      this.outerTriangles.triangleDirect(cx, cy, tx[i], ty[i], tx[next], ty[next], facetColor);
    }

    // 3. Internal ice fracture cracks (procedural crystal fracture lines inside the ice block)
    const c1mx = cx + hCos * (halfL * 0.15) - nx * (halfW * 0.2);
    const c1my = cy + hSin * (halfL * 0.15) - ny * (halfW * 0.2);
    const c1jx = c1mx + nx * (halfW * 0.15);
    const c1jy = c1my + ny * (halfW * 0.15);
    this.bodyTriangles.triangleDirect(tx[1], ty[1], c1mx, c1my, c1jx, c1jy, appearance.eye);
    this.bodyTriangles.triangleDirect(c1mx, c1my, tx[5], ty[5], c1jx, c1jy, appearance.accent);

    const c2mx = cx - hCos * (halfL * 0.2) + nx * (halfW * 0.25);
    const c2my = cy - hSin * (halfL * 0.2) + ny * (halfW * 0.25);
    const c2jx = c2mx + hCos * (halfL * 0.1);
    const c2jy = c2my + hSin * (halfL * 0.1);
    this.bodyTriangles.triangleDirect(tx[7], ty[7], c2mx, c2my, c2jx, c2jy, appearance.eye);
    this.bodyTriangles.triangleDirect(c2mx, c2my, tx[3], ty[3], c2jx, c2jy, appearance.accent);

    // 4. Trapped frozen sub-zero air bubbles inside the ice block
    for (let k = 0; k < FROZEN_BUBBLES.length; k += 1) {
      const bub = FROZEN_BUBBLES[k];
      const lx = halfL * bub.lxRatio;
      const ly = halfW * bub.lyRatio;
      const bx = cx + hCos * lx + nx * ly;
      const by = cy + hSin * lx + ny * ly;
      const bRad = Math.max(0.65, fish.bodyWidth * bub.r);
      this.bodyTriangles.circleDirect(bx, by, bRad, appearance.eye, 5);
      this.bodyTriangles.circleDirect(bx, by, bRad * 0.5, appearance.marking, 4);
    }

    // 5. Specular highlight gleam along sun-facing top bevel edges
    const gw = Math.max(0.65, fish.bodyWidth * 0.10);
    for (let k = 0; k < FROZEN_GLEAM_INDICES.length; k += 1) {
      const i = FROZEN_GLEAM_INDICES[k];
      const next = (i + 1) & 7;
      const p1x = tx[i]; const p1y = ty[i];
      const p2x = tx[next]; const p2y = ty[next];
      const edx = p1x - p2x;
      const edy = p1y - p2y;
      const eLen = Math.sqrt(edx * edx + edy * edy);
      const etx = eLen > 0.0001 ? edx / eLen : hCos;
      const ety = eLen > 0.0001 ? edy / eLen : hSin;
      const enx = -ety * gw;
      const eny = etx * gw;
      this.bodyTriangles.triangleDirect(p1x + enx, p1y + eny, p2x, p2y, p2x + enx, p2y + eny, appearance.eye);
      this.bodyTriangles.triangleDirect(p1x + enx, p1y + eny, p1x, p1y, p2x, p2y, appearance.eye);
    }
  }

  private drawNuclearRadioactive(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const spine = fish.renderSpine;
    const cx = (spine[2].x + spine[4].x) * 0.5;
    const cy = (spine[2].y + spine[4].y) * 0.5;
    const pulse = 0.5 + 0.5 * Math.sin(fish.swimPhase * 4.2);

    // 1. Pulsating toxic nuclear core
    const coreRadius = Math.max(1.2, fish.bodyWidth * (0.42 + 0.16 * pulse));
    this.bodyTriangles.circleDirect(cx, cy, coreRadius, appearance.accent, 10);
    this.bodyTriangles.circleDirect(cx, cy, coreRadius * 0.5, appearance.marking, 8);

    // 2. 5 Orbiting radioactive isotope particles
    const dx = spine[1].x - spine[5].x;
    const dy = spine[1].y - spine[5].y;
    const dLen = Math.sqrt(dx * dx + dy * dy);
    const tx = dLen > 0.0001 ? dx / dLen : hCos;
    const ty = dLen > 0.0001 ? dy / dLen : hSin;
    const nx = -ty;
    const ny = tx;

    const orbitRx = fish.bodyWidth * 1.65;
    const orbitRy = fish.bodyWidth * 1.15;
    const partRadius = Math.max(0.75, fish.bodyWidth * 0.17);
    const innerRadius = partRadius * 0.45;
    const step = (Math.PI * 2) / 5;

    for (let j = 0; j < 5; j += 1) {
      const angle = fish.swimPhase * 2.5 + j * step;
      const ox = Math.cos(angle) * orbitRx;
      const oy = Math.sin(angle) * orbitRy;
      const px = cx + tx * ox + nx * oy;
      const py = cy + ty * ox + ny * oy;

      this.bodyTriangles.circleDirect(px, py, partRadius, appearance.accent, 6);
      this.bodyTriangles.circleDirect(px, py, innerRadius, appearance.base, 4);
    }
  }

  private drawMythicalChromaticAura(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const spine = fish.renderSpine;
    // 1. Flowing chromatic dorsal facet spine
    for (let node = 0; node < 6; node += 1) {
      const p1 = spine[node];
      const p2 = spine[node + 1];
      const dx = p1.x - p2.x;
      const dy = p1.y - p2.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const ridgeW = this.widthAt(fish, node) * 0.35;
      const ridgeW2 = ridgeW * 0.8;

      const l1x = p1.x + nx * ridgeW;
      const l1y = p1.y + ny * ridgeW;
      const r1x = p1.x - nx * ridgeW;
      const r1y = p1.y - ny * ridgeW;
      const l2x = p2.x + nx * ridgeW2;
      const l2y = p2.y + ny * ridgeW2;
      const r2x = p2.x - nx * ridgeW2;
      const r2y = p2.y - ny * ridgeW2;

      const facetColor = node % 2 === 0 ? appearance.accent : appearance.marking;
      this.bodyTriangles.triangleDirect(l1x, l1y, l2x, l2y, r2x, r2y, facetColor);
      this.bodyTriangles.triangleDirect(l1x, l1y, r2x, r2y, r1x, r1y, facetColor);
    }

    // 2. 6 Orbiting chromatic stardust prismatic stars
    const center = spine[3];
    const numStars = 6;
    const starStep = (Math.PI * 2) / numStars;
    const starReach = Math.max(0.8, fish.bodyWidth * 0.28);
    const waist = starReach * 0.25;
    for (let k = 0; k < numStars; k += 1) {
      const angle = fish.swimPhase * 1.6 + k * starStep;
      const dist = fish.bodyWidth * (1.75 + 0.22 * Math.sin(fish.swimPhase * 3.0 + k));
      const sx = center.x + Math.cos(angle) * dist;
      const sy = center.y + Math.sin(angle) * dist;
      const starColor = k % 2 === 0 ? appearance.accent : appearance.marking;

      this.bodyTriangles.triangleDirect(sx, sy - starReach, sx - waist, sy, sx + waist, sy, starColor);
      this.bodyTriangles.triangleDirect(sx, sy + starReach, sx + waist, sy, sx - waist, sy, starColor);
      this.bodyTriangles.triangleDirect(sx - starReach, sy, sx, sy - waist, sx, sy + waist, appearance.eye);
      this.bodyTriangles.triangleDirect(sx + starReach, sy, sx, sy + waist, sx, sy - waist, appearance.eye);
    }
  }

  private drawRainbowClusterGems(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const spine = fish.renderSpine;
    const gemSize = Math.max(0.85, fish.bodyWidth * 0.32);
    const gemW = gemSize * 0.58;
    const coreRad = Math.max(0.5, gemSize * 0.25);

    // 7 Clustered undulating pastel crystalline gems
    for (let j = 0; j < 7; j += 1) {
      const node = RAINBOW_CLUSTER_NODES[j];
      const side = RAINBOW_CLUSTER_SIDES[j];
      const p = spine[node];
      const pNext = spine[node < SPINE_NODES - 1 ? node + 1 : SPINE_NODES - 1];
      const dx = p.x - pNext.x;
      const dy = p.y - pNext.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const halfW = this.widthAt(fish, node);

      const floatPhase = fish.swimPhase * 1.8 + j * 1.05;
      const dist = halfW * (1.35 + 0.20 * Math.sin(floatPhase));
      const tangentShift = Math.cos(floatPhase * 1.3) * halfW * 0.35;

      const gcx = p.x + nx * (side * dist) + tx * tangentShift;
      const gcy = p.y + ny * (side * dist) + ty * tangentShift;
      const gemColor = PASTEL_GEM_COLORS[j % PASTEL_GEM_COLORS.length];

      const topX = gcx + tx * gemSize;
      const topY = gcy + ty * gemSize;
      const btmX = gcx - tx * gemSize;
      const btmY = gcy - ty * gemSize;

      // Dual-faceted diamond gem crystal
      this.bodyTriangles.triangleDirect(topX, topY, gcx + nx * gemW, gcy + ny * gemW, btmX, btmY, gemColor);
      this.bodyTriangles.triangleDirect(topX, topY, btmX, btmY, gcx - nx * gemW, gcy - ny * gemW, appearance.base);
      // Glistening specular core
      this.bodyTriangles.circleDirect(gcx, gcy, coreRad, appearance.eye, 5);
    }
  }

  private drawIshmaelFeatures(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const spine = fish.renderSpine;
    const leatherColor = appearance.marking;
    const irisColor = appearance.eye;
    const finAccentColor = appearance.accent;

    // 1. Leather Dark Brown Hairband (Headband) wrapping across spine nodes 1-2
    const p1 = spine[1];
    const p2 = spine[2];
    const bcx = p1.x + (p2.x - p1.x) * 0.4;
    const bcy = p1.y + (p2.y - p1.y) * 0.4;
    const bdx = p1.x - p2.x;
    const bdy = p1.y - p2.y;
    const bLen = Math.sqrt(bdx * bdx + bdy * bdy);
    const btx = bLen > 0.0001 ? bdx / bLen : hCos;
    const bty = bLen > 0.0001 ? bdy / bLen : hSin;
    const bnx = -bty;
    const bny = btx;
    const fishWidth = this.widthAt(fish, 1) * 1.05;
    const bandHalfThickness = Math.max(0.7, fish.bodyLength * 0.045);

    const bLFx = bcx + btx * bandHalfThickness + bnx * fishWidth;
    const bLFy = bcy + bty * bandHalfThickness + bny * fishWidth;
    const bRFx = bcx + btx * bandHalfThickness - bnx * fishWidth;
    const bRFy = bcy + bty * bandHalfThickness - bny * fishWidth;
    const bLBx = bcx - btx * bandHalfThickness + bnx * fishWidth;
    const bLBy = bcy - bty * bandHalfThickness + bny * fishWidth;
    const bRBx = bcx - btx * bandHalfThickness - bnx * fishWidth;
    const bRBy = bcy - bty * bandHalfThickness - bny * fishWidth;

    this.bodyTriangles.triangleDirect(bLFx, bLFy, bRFx, bRFy, bRBx, bRBy, leatherColor);
    this.bodyTriangles.triangleDirect(bLFx, bLFy, bRBx, bRBy, bLBx, bLBy, leatherColor);

    // Subtle leather highlight seam along the center of the band
    const seamThickness = bandHalfThickness * 0.35;
    const seamW = fishWidth * 0.85;
    const sLFx = bcx + btx * seamThickness + bnx * seamW;
    const sLFy = bcy + bty * seamThickness + bny * seamW;
    const sRFx = bcx + btx * seamThickness - bnx * seamW;
    const sRFy = bcy + bty * seamThickness - bny * seamW;
    const sLBx = bcx - btx * seamThickness + bnx * seamW;
    const sLBy = bcy - bty * seamThickness + bny * seamW;
    const sRBx = bcx - btx * seamThickness - bnx * seamW;
    const sRBy = bcy - bty * seamThickness - bny * seamW;
    this.bodyTriangles.triangleDirect(sLFx, sLFy, sRFx, sRFy, sRBx, sRBy, ISHMAEL_LEATHER_HIGHLIGHT);
    this.bodyTriangles.triangleDirect(sLFx, sLFy, sRBx, sRBy, sLBx, sLBy, ISHMAEL_LEATHER_HIGHLIGHT);

    // 2. Large Anime Cartoon Expressive Eyes
    const hdx = spine[0].x - spine[1].x;
    const hdy = spine[0].y - spine[1].y;
    const hLen = Math.sqrt(hdx * hdx + hdy * hdy);
    const hfx = hLen > 0.0001 ? hdx / hLen : hCos;
    const hfy = hLen > 0.0001 ? hdy / hLen : hSin;
    const hnx = -hfy;
    const hny = hfx;
    const eyeAnchorX = spine[0].x + hfx * (fish.bodyWidth * 0.08);
    const eyeAnchorY = spine[0].y + hfy * (fish.bodyWidth * 0.08);
    const eyeOffset = this.widthAt(fish, 0) * 0.58;
    const bigEyeRadius = Math.max(1.8, fish.bodyWidth * 0.28);

    for (let sIdx = 0; sIdx < 2; sIdx += 1) {
      const side = sIdx === 0 ? 1 : -1;
      const ecx = eyeAnchorX + hnx * (eyeOffset * side);
      const ecy = eyeAnchorY + hny * (eyeOffset * side);
      this.bodyTriangles.circleDirect(ecx, ecy, bigEyeRadius, ISHMAEL_RIBBON_OUTLINE, 10);
      this.bodyTriangles.circleDirect(ecx, ecy, bigEyeRadius * 0.86, ISHMAEL_RIBBON_WHITE, 9);
      this.bodyTriangles.circleDirect(ecx, ecy, bigEyeRadius * 0.68, irisColor, 8);
      this.bodyTriangles.circleDirect(ecx, ecy, bigEyeRadius * 0.38, ISHMAEL_PUPIL_COLOR, 6);
      this.bodyTriangles.circleDirect(
        ecx + hfx * (bigEyeRadius * 0.28) + hnx * (bigEyeRadius * 0.25 * side),
        ecy + hfy * (bigEyeRadius * 0.28) + hny * (bigEyeRadius * 0.25 * side),
        bigEyeRadius * 0.22,
        ISHMAEL_WHITE_HIGHLIGHT,
        5,
      );
      this.bodyTriangles.circleDirect(
        ecx - hfx * (bigEyeRadius * 0.18) - hnx * (bigEyeRadius * 0.16 * side),
        ecy - hfy * (bigEyeRadius * 0.18) - hny * (bigEyeRadius * 0.16 * side),
        bigEyeRadius * 0.10,
        ISHMAEL_WHITE_HIGHLIGHT,
        4,
      );
    }

    // 3. Iconic Silver/White Hair Ribbon Bow with fluttering swallowtail ties
    const bowScale = Math.max(2.6, fish.bodyWidth * 0.82);
    for (let sIdx = 0; sIdx < 2; sIdx += 1) {
      const side = sIdx === 0 ? 1 : -1;
      const snx = bnx * side;
      const sny = bny * side;
      const kx = bcx + snx * (fishWidth * 0.94);
      const ky = bcy + sny * (fishWidth * 0.94);

      // Fore loop
      const frX = btx * 0.85 + snx * 0.52;
      const frY = bty * 0.85 + sny * 0.52;
      const frLen = Math.sqrt(frX * frX + frY * frY);
      const fdx = frLen > 0.0001 ? frX / frLen : btx;
      const fdy = frLen > 0.0001 ? frY / frLen : bty;
      const fnx = -fdy;
      const fny = fdx;
      const foreTipX = kx + fdx * (bowScale * 1.15);
      const foreTipY = ky + fdy * (bowScale * 1.15);
      const foreMidX = kx + fdx * (bowScale * 0.85);
      const foreMidY = ky + fdy * (bowScale * 0.85);
      const foreP1x = foreMidX + fnx * (bowScale * 0.44);
      const foreP1y = foreMidY + fny * (bowScale * 0.44);
      const foreP2x = foreMidX - fnx * (bowScale * 0.44);
      const foreP2y = foreMidY - fny * (bowScale * 0.44);
      this.bodyTriangles.triangleDirect(kx, ky, foreP1x, foreP1y, foreTipX, foreTipY, ISHMAEL_RIBBON_WHITE);
      this.bodyTriangles.triangleDirect(kx, ky, foreTipX, foreTipY, foreP2x, foreP2y, ISHMAEL_RIBBON_WHITE);
      this.bodyTriangles.triangleDirect(
        kx, ky, foreP1x, foreP1y, kx + fdx * (bowScale * 0.65), ky + fdy * (bowScale * 0.65), ISHMAEL_RIBBON_SHADOW,
      );

      // Aft loop
      const arX = -btx * 0.85 + snx * 0.52;
      const arY = -bty * 0.85 + sny * 0.52;
      const arLen = Math.sqrt(arX * arX + arY * arY);
      const adx = arLen > 0.0001 ? arX / arLen : -btx;
      const ady = arLen > 0.0001 ? arY / arLen : -bty;
      const anx = -ady;
      const any = adx;
      const aftTipX = kx + adx * (bowScale * 1.15);
      const aftTipY = ky + ady * (bowScale * 1.15);
      const aftMidX = kx + adx * (bowScale * 0.85);
      const aftMidY = ky + ady * (bowScale * 0.85);
      const aftP1x = aftMidX + anx * (bowScale * 0.44);
      const aftP1y = aftMidY + any * (bowScale * 0.44);
      const aftP2x = aftMidX - anx * (bowScale * 0.44);
      const aftP2y = aftMidY - any * (bowScale * 0.44);
      this.bodyTriangles.triangleDirect(kx, ky, aftP1x, aftP1y, aftTipX, aftTipY, ISHMAEL_RIBBON_WHITE);
      this.bodyTriangles.triangleDirect(kx, ky, aftTipX, aftTipY, aftP2x, aftP2y, ISHMAEL_RIBBON_WHITE);
      this.bodyTriangles.triangleDirect(
        kx, ky, aftP2x, aftP2y, kx + adx * (bowScale * 0.65), ky + ady * (bowScale * 0.65), ISHMAEL_RIBBON_SHADOW,
      );

      // Two dangling fluttering ribbon tails
      const sway1 = Math.sin(fish.swimPhase * 1.1 + side * 0.5) * 0.20;
      const sway2 = Math.sin(fish.swimPhase * 1.1 + 0.7 + side * 0.5) * 0.24;

      // Tail 1
      const t1rX = -btx * 0.92 + snx * (0.38 + sway1);
      const t1rY = -bty * 0.92 + sny * (0.38 + sway1);
      const t1LenRaw = Math.sqrt(t1rX * t1rX + t1rY * t1rY);
      const t1dx = t1LenRaw > 0.0001 ? t1rX / t1LenRaw : -btx;
      const t1dy = t1LenRaw > 0.0001 ? t1rY / t1LenRaw : -bty;
      const t1nx = -t1dy;
      const t1ny = t1dx;
      const t1TipX = kx + t1dx * (bowScale * 1.65);
      const t1TipY = ky + t1dy * (bowScale * 1.65);
      const t1HalfW = bowScale * 0.18;
      const t1Lx = t1TipX + t1nx * t1HalfW;
      const t1Ly = t1TipY + t1ny * t1HalfW;
      const t1Rx = t1TipX - t1nx * t1HalfW;
      const t1Ry = t1TipY - t1ny * t1HalfW;
      const t1Nx = t1TipX - t1dx * (bowScale * 0.32);
      const t1Ny = t1TipY - t1dy * (bowScale * 0.32);
      this.bodyTriangles.triangleDirect(kx, ky, t1Lx, t1Ly, t1Nx, t1Ny, ISHMAEL_RIBBON_WHITE);
      this.bodyTriangles.triangleDirect(kx, ky, t1Nx, t1Ny, t1Rx, t1Ry, ISHMAEL_RIBBON_WHITE);
      this.bodyTriangles.triangleDirect(kx, ky, t1Lx, t1Ly, t1Rx, t1Ry, ISHMAEL_RIBBON_SHADOW);

      // Tail 2
      const t2rX = -btx * 0.95 + snx * (0.20 + sway2);
      const t2rY = -bty * 0.95 + sny * (0.20 + sway2);
      const t2LenRaw = Math.sqrt(t2rX * t2rX + t2rY * t2rY);
      const t2dx = t2LenRaw > 0.0001 ? t2rX / t2LenRaw : -btx;
      const t2dy = t2LenRaw > 0.0001 ? t2rY / t2LenRaw : -bty;
      const t2nx = -t2dy;
      const t2ny = t2dx;
      const t2TipX = kx + t2dx * (bowScale * 1.40);
      const t2TipY = ky + t2dy * (bowScale * 1.40);
      const t2HalfW = bowScale * 0.16;
      const t2Lx = t2TipX + t2nx * t2HalfW;
      const t2Ly = t2TipY + t2ny * t2HalfW;
      const t2Rx = t2TipX - t2nx * t2HalfW;
      const t2Ry = t2TipY - t2ny * t2HalfW;
      const t2Nx = t2TipX - t2dx * (bowScale * 0.28);
      const t2Ny = t2TipY - t2dy * (bowScale * 0.28);
      this.bodyTriangles.triangleDirect(kx, ky, t2Lx, t2Ly, t2Nx, t2Ny, ISHMAEL_RIBBON_WHITE);
      this.bodyTriangles.triangleDirect(kx, ky, t2Nx, t2Ny, t2Rx, t2Ry, ISHMAEL_RIBBON_WHITE);

      // Central Knot button
      this.bodyTriangles.circleDirect(kx, ky, bowScale * 0.26, ISHMAEL_RIBBON_SHADOW, 7);
      this.bodyTriangles.circleDirect(kx, ky, bowScale * 0.18, ISHMAEL_RIBBON_WHITE, 6);
    }

    // 4. Elegant Symmetrical Dorsal Ridge along midline
    for (let node = 2; node < 7; node += 1) {
      const sp1 = spine[node];
      const sp2 = spine[node + 1];
      const dx = sp1.x - sp2.x;
      const dy = sp1.y - sp2.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const ridgeW = this.widthAt(fish, node) * 0.28;
      const nextRidgeW = this.widthAt(fish, node + 1) * 0.28;

      const l1x = sp1.x + nx * ridgeW;
      const l1y = sp1.y + ny * ridgeW;
      const r1x = sp1.x - nx * ridgeW;
      const r1y = sp1.y - ny * ridgeW;
      const l2x = sp2.x + nx * nextRidgeW;
      const l2y = sp2.y + ny * nextRidgeW;
      const r2x = sp2.x - nx * nextRidgeW;
      const r2y = sp2.y - ny * nextRidgeW;

      const facetColor = node % 2 === 0 ? finAccentColor : leatherColor;
      this.bodyTriangles.triangleDirect(l1x, l1y, l2x, l2y, r2x, r2y, facetColor);
      this.bodyTriangles.triangleDirect(l1x, l1y, r2x, r2y, r1x, r1y, facetColor);
    }
  }

  private drawEtherealRippleRibbon(
    rootX: number,
    rootY: number,
    rootTx: number,
    rootTy: number,
    rootNx: number,
    rootNy: number,
    side: number,
    ribbonLength: number,
    baseWidth: number,
    swimPhase: number,
    phaseOffset: number,
    waveAmplitude: number,
    waveFreq: number,
    colorA: THREE.Color,
    colorB: THREE.Color,
    colorTip?: THREE.Color,
    colorCore?: THREE.Color,
    segments: number = 7,
  ): void {
    const ptsLX = this.ribbonLX;
    const ptsLY = this.ribbonLY;
    const ptsRX = this.ribbonRX;
    const ptsRY = this.ribbonRY;
    const snx = rootNx * side;
    const sny = rootNy * side;
    const invSegments = 1 / segments;

    for (let s = 0; s <= segments; s += 1) {
      const u = s * invSegments;
      const wave = Math.sin(swimPhase * waveFreq - u * 2.6 + phaseOffset);
      const waveDisplace = waveAmplitude * Math.pow(u, 1.25) * wave;
      const plume = baseWidth * 1.5 * Math.sin(u * Math.PI * 0.65);
      const lateral = plume + waveDisplace;
      const cx = rootX - rootTx * (ribbonLength * u) + snx * lateral;
      const cy = rootY - rootTy * (ribbonLength * u) + sny * lateral;

      const halfW =
        baseWidth * Math.pow(1 - u, 0.85) * (0.6 + 0.4 * Math.sin(u * Math.PI)) * 0.5;
      ptsLX[s] = cx + snx * halfW;
      ptsLY[s] = cy + sny * halfW;
      ptsRX[s] = cx - snx * halfW;
      ptsRY[s] = cy - sny * halfW;
    }

    const coreRad = Math.max(0.4, baseWidth * 0.26);
    for (let s = 0; s < segments; s += 1) {
      const u = s * invSegments;
      const segColor =
        colorTip && u >= 0.65 ? colorTip : u >= 0.35 ? colorB : colorA;
      const sNext = s + 1;
      this.bodyTriangles.triangleDirect(
        ptsLX[s], ptsLY[s], ptsLX[sNext], ptsLY[sNext], ptsRX[sNext], ptsRY[sNext], segColor,
      );
      this.bodyTriangles.triangleDirect(
        ptsLX[s], ptsLY[s], ptsRX[sNext], ptsRY[sNext], ptsRX[s], ptsRY[s], segColor,
      );

      if (colorCore && s === 1) {
        this.bodyTriangles.circleDirect(
          (ptsLX[s] + ptsRX[s]) * 0.5,
          (ptsLY[s] + ptsRY[s]) * 0.5,
          coreRad,
          colorCore,
          5,
        );
      }
    }
  }

  private drawCelestialDiamondStar(
    cx: number,
    cy: number,
    starSize: number,
    starWaist: number,
    colorTips: THREE.Color,
    colorSides: THREE.Color,
    colorCore: THREE.Color,
    rotation: number = 0,
  ): void {
    const cosR = Math.cos(rotation);
    const sinR = Math.sin(rotation);
    const sCos = starSize * cosR;
    const sSin = starSize * sinR;
    const wCos = starWaist * cosR;
    const wSin = starWaist * sinR;

    const tTopX = cx + sSin;
    const tTopY = cy - sCos;
    const tBottomX = cx - sSin;
    const tBottomY = cy + sCos;
    const tLeftX = cx - sCos;
    const tLeftY = cy - sSin;
    const tRightX = cx + sCos;
    const tRightY = cy + sSin;

    const wTLx = cx - wCos + wSin;
    const wTLy = cy - wSin - wCos;
    const wTRx = cx + wCos + wSin;
    const wTRy = cy + wSin - wCos;
    const wBLx = cx - wCos - wSin;
    const wBLy = cy - wSin + wCos;
    const wBRx = cx + wCos - wSin;
    const wBRy = cy + wSin + wCos;

    this.bodyTriangles.triangleDirect(tTopX, tTopY, wTLx, wTLy, wTRx, wTRy, colorTips);
    this.bodyTriangles.triangleDirect(tBottomX, tBottomY, wBRx, wBRy, wBLx, wBLy, colorTips);
    this.bodyTriangles.triangleDirect(tLeftX, tLeftY, wBLx, wBLy, wTLx, wTLy, colorSides);
    this.bodyTriangles.triangleDirect(tRightX, tRightY, wTRx, wTRy, wBRx, wBRy, colorSides);
    this.bodyTriangles.circleDirect(cx, cy, Math.max(0.45, starWaist * 0.82), colorCore, 5);
  }

  private drawSereneWispsAndStars(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const spine = fish.renderSpine;
    const cyanColor = appearance.accent;
    const deepBlue = appearance.marking;
    const skyBlue = appearance.fin;
    const starlightWhite = appearance.eye;

    // 1. Serene glowing dorsal veil with gentle undulating crest
    for (let node = 1; node < 7; node += 1) {
      const p1 = spine[node];
      const p2 = spine[node + 1];
      const dx = p1.x - p2.x;
      const dy = p1.y - p2.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const ridgeW = this.widthAt(fish, node) * 0.32;
      const crestWave = Math.sin(fish.swimPhase * 1.15 - node * 0.5) * (ridgeW * 0.25);
      const r2W = ridgeW * 0.72;
      const l1x = p1.x + nx * (ridgeW + crestWave);
      const l1y = p1.y + ny * (ridgeW + crestWave);
      const r1x = p1.x + nx * (-ridgeW + crestWave);
      const r1y = p1.y + ny * (-ridgeW + crestWave);
      const l2x = p2.x + nx * r2W;
      const l2y = p2.y + ny * r2W;
      const r2x = p2.x - nx * r2W;
      const r2y = p2.y - ny * r2W;
      const ridgeColor = node % 2 === 0 ? cyanColor : skyBlue;
      this.bodyTriangles.triangleDirect(l1x, l1y, l2x, l2y, r2x, r2y, ridgeColor);
      this.bodyTriangles.triangleDirect(l1x, l1y, r2x, r2y, r1x, r1y, ridgeColor);
    }

    // 2. Soft, multi-segment fluid Polaris offshoot ribbons
    const baseWidth = Math.max(0.7, fish.bodyWidth * 0.22);
    const waveAmp = fish.bodyWidth * 0.25;
    for (let i = 0; i < SERENE_WISP_NODES.length; i += 1) {
      const node = SERENE_WISP_NODES[i];
      const origin = spine[node];
      const nextPos = spine[node < SPINE_NODES - 1 ? node + 1 : SPINE_NODES - 1];
      const dx = origin.x - nextPos.x;
      const dy = origin.y - nextPos.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const localWidth = this.widthAt(fish, node) * 0.82;
      const wispLen = fish.bodyLength * (0.48 + i * 0.10);

      for (let sIdx = 0; sIdx < 2; sIdx += 1) {
        const side = sIdx === 0 ? 1 : -1;
        this.drawEtherealRippleRibbon(
          origin.x + nx * (localWidth * side),
          origin.y + ny * (localWidth * side),
          tx,
          ty,
          nx,
          ny,
          side,
          wispLen,
          baseWidth,
          fish.swimPhase,
          i * 1.15 + (side > 0 ? 0 : 0.8),
          waveAmp,
          1.15,
          cyanColor,
          skyBlue,
          deepBlue,
          starlightWhite,
          7,
        );
      }
    }

    // 3. Orbiting Polaris 4-pointed celestial diamond stars
    const numStars = 4;
    const starStep = (Math.PI * 2) / numStars;
    const cx = (spine[2].x + spine[5].x) * 0.5;
    const cy = (spine[2].y + spine[5].y) * 0.5;
    const orbitRx = fish.bodyWidth * 1.55;
    const orbitRy = fish.bodyWidth * 1.15;
    for (let s = 0; s < numStars; s += 1) {
      const orbitAngle = fish.swimPhase * 0.75 + s * starStep;
      const twinkle = 0.70 + 0.30 * Math.sin(fish.swimPhase * 1.8 + s * 1.4);
      const starSize = Math.max(0.75, fish.bodyWidth * 0.28 * twinkle);
      this.drawCelestialDiamondStar(
        cx + Math.cos(orbitAngle) * orbitRx,
        cy + Math.sin(orbitAngle) * orbitRy,
        starSize,
        starSize * 0.26,
        cyanColor,
        skyBlue,
        starlightWhite,
        fish.swimPhase * 0.5 + s,
      );
    }

    // 4. Luminous drifting Polaris stardust motes
    const driftScale = fish.bodyWidth * 0.35;
    for (let m = 0; m < 3; m += 1) {
      const motePhase = fish.swimPhase * 1.1 + m * 2.1;
      const trailNode = 6 + m * 2;
      const p = spine[trailNode < SPINE_NODES ? trailNode : SPINE_NODES - 1];
      const motePulse = 0.5 + 0.5 * Math.sin(motePhase * 1.5);
      this.bodyTriangles.circleDirect(
        p.x + Math.cos(motePhase) * driftScale,
        p.y + Math.sin(motePhase * 1.2) * driftScale,
        Math.max(0.45, fish.bodyWidth * 0.08 * motePulse),
        cyanColor,
        4,
      );
    }
  }

  private drawAstraeusWispsAndStars(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const spine = fish.renderSpine;
    const violetColor = appearance.marking;
    const orangeColor = appearance.accent;
    const deepPurple = appearance.fin;
    const starlightCore = appearance.eye;

    // 1. Cosmic twilight dual-tone dorsal veil
    for (let node = 1; node < 7; node += 1) {
      const p1 = spine[node];
      const p2 = spine[node + 1];
      const dx = p1.x - p2.x;
      const dy = p1.y - p2.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const ridgeW = this.widthAt(fish, node) * 0.34;
      const crestWave = Math.sin(fish.swimPhase * 1.20 - node * 0.5) * (ridgeW * 0.25);
      const r2W = ridgeW * 0.72;
      const l1x = p1.x + nx * (ridgeW + crestWave);
      const l1y = p1.y + ny * (ridgeW + crestWave);
      const r1x = p1.x + nx * (-ridgeW + crestWave);
      const r1y = p1.y + ny * (-ridgeW + crestWave);
      const l2x = p2.x + nx * r2W;
      const l2y = p2.y + ny * r2W;
      const r2x = p2.x - nx * r2W;
      const r2y = p2.y - ny * r2W;
      const facetColor = node % 2 === 0 ? violetColor : orangeColor;
      this.bodyTriangles.triangleDirect(l1x, l1y, l2x, l2y, r2x, r2y, facetColor);
      this.bodyTriangles.triangleDirect(l1x, l1y, r2x, r2y, r1x, r1y, facetColor);
    }

    // 2. Dual-tone swirling purple and solar dusk-orange fluid offshoot ribbons
    const baseWidth = Math.max(0.72, fish.bodyWidth * 0.24);
    const waveAmp = fish.bodyWidth * 0.28;
    for (let i = 0; i < ASTRAEUS_WISP_NODES.length; i += 1) {
      const node = ASTRAEUS_WISP_NODES[i];
      const origin = spine[node];
      const nextPos = spine[node < SPINE_NODES - 1 ? node + 1 : SPINE_NODES - 1];
      const dx = origin.x - nextPos.x;
      const dy = origin.y - nextPos.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const localWidth = this.widthAt(fish, node) * 0.85;
      const wispLen = fish.bodyLength * (0.45 + i * 0.09);

      for (let sIdx = 0; sIdx < 2; sIdx += 1) {
        const side = sIdx === 0 ? 1 : -1;
        const isOrange = (i + sIdx) % 2 === 0;
        this.drawEtherealRippleRibbon(
          origin.x + nx * (localWidth * side),
          origin.y + ny * (localWidth * side),
          tx,
          ty,
          nx,
          ny,
          side,
          wispLen,
          baseWidth,
          fish.swimPhase,
          i * 1.18 + (side > 0 ? 0 : 0.85),
          waveAmp,
          1.20,
          isOrange ? orangeColor : violetColor,
          isOrange ? violetColor : orangeColor,
          deepPurple,
          starlightCore,
          7,
        );
      }
    }

    // 3. Orbiting dual-tone twilight diamond stars
    const numStars = 5;
    const starStep = (Math.PI * 2) / numStars;
    const cx = (spine[2].x + spine[5].x) * 0.5;
    const cy = (spine[2].y + spine[5].y) * 0.5;
    const orbitRx = fish.bodyWidth * 1.60;
    const orbitRy = fish.bodyWidth * 1.20;
    for (let s = 0; s < numStars; s += 1) {
      const orbitAngle = fish.swimPhase * 0.80 + s * starStep;
      const twinkle = 0.70 + 0.30 * Math.sin(fish.swimPhase * 1.9 + s * 1.3);
      const starSize = Math.max(0.8, fish.bodyWidth * 0.30 * twinkle);
      const isStarOrange = s % 2 === 0;
      this.drawCelestialDiamondStar(
        cx + Math.cos(orbitAngle) * orbitRx,
        cy + Math.sin(orbitAngle) * orbitRy,
        starSize,
        starSize * 0.26,
        isStarOrange ? orangeColor : violetColor,
        isStarOrange ? violetColor : orangeColor,
        starlightCore,
        fish.swimPhase * 0.55 + s,
      );
    }

    // 4. Luminous drifting solar plasma stardust motes
    const driftScale = fish.bodyWidth * 0.38;
    for (let m = 0; m < 4; m += 1) {
      const motePhase = fish.swimPhase * 1.15 + m * 1.8;
      const trailNode = 5 + m * 2;
      const p = spine[trailNode < SPINE_NODES ? trailNode : SPINE_NODES - 1];
      const motePulse = 0.5 + 0.5 * Math.sin(motePhase * 1.6);
      this.bodyTriangles.circleDirect(
        p.x + Math.cos(motePhase) * driftScale,
        p.y + Math.sin(motePhase * 1.25) * driftScale,
        Math.max(0.45, fish.bodyWidth * 0.08 * motePulse),
        m % 2 === 0 ? orangeColor : violetColor,
        4,
      );
    }
  }

  private drawAbyssalDepths(
    fish: Koi,
    appearance: FishAppearance,
    hCos: number,
    hSin: number,
  ): void {
    const spine = fish.renderSpine;
    const abyssalBlue = appearance.base;
    const abyssalPurple = appearance.accent;
    const neonCyan = appearance.marking;
    const photophoreGlow = appearance.eye;
    const beadRadius = Math.max(0.6, fish.bodyWidth * 0.12);

    // 1. Multifaceted bioluminescent dorsal ridge along nodes 1 to 6
    for (let node = 1; node < 6; node += 1) {
      const p1 = spine[node];
      const p2 = spine[node + 1];
      const dx = p1.x - p2.x;
      const dy = p1.y - p2.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const ridgeW = this.widthAt(fish, node) * 0.35;
      const wave = Math.sin(fish.swimPhase * 1.5 - node * 0.55) * (ridgeW * 0.22);
      const r2W = ridgeW * 0.72;

      const l1x = p1.x + nx * (ridgeW + wave);
      const l1y = p1.y + ny * (ridgeW + wave);
      const r1x = p1.x + nx * (-ridgeW + wave);
      const r1y = p1.y + ny * (-ridgeW + wave);
      const l2x = p2.x + nx * r2W;
      const l2y = p2.y + ny * r2W;
      const r2x = p2.x - nx * r2W;
      const r2y = p2.y - ny * r2W;

      const facetColor = node % 2 === 0 ? abyssalPurple : abyssalBlue;
      this.bodyTriangles.triangleDirect(l1x, l1y, l2x, l2y, r2x, r2y, facetColor);
      this.bodyTriangles.triangleDirect(l1x, l1y, r2x, r2y, r1x, r1y, facetColor);

      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;
      this.bodyTriangles.circleDirect(midX, midY, beadRadius, neonCyan, 6);
      this.bodyTriangles.circleDirect(midX, midY, beadRadius * 0.5, photophoreGlow, 4);
    }

    // 2. Translucent Abyssal Ethereal Veil Ribbons (flowing along nodes 2, 4, 6)
    const baseWidth = Math.max(0.72, fish.bodyWidth * 0.24);
    const waveAmp = fish.bodyWidth * 0.26;
    for (let i = 0; i < ABYSSAL_WISP_NODES.length; i += 1) {
      const node = ABYSSAL_WISP_NODES[i];
      const origin = spine[node];
      const nextPos = spine[node < SPINE_NODES - 1 ? node + 1 : SPINE_NODES - 1];
      const dx = origin.x - nextPos.x;
      const dy = origin.y - nextPos.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;
      const localWidth = this.widthAt(fish, node) * 0.85;
      const wispLen = fish.bodyLength * (0.46 + i * 0.10);

      for (let sIdx = 0; sIdx < 2; sIdx += 1) {
        const side = sIdx === 0 ? 1 : -1;
        this.drawEtherealRippleRibbon(
          origin.x + nx * (localWidth * side),
          origin.y + ny * (localWidth * side),
          tx,
          ty,
          nx,
          ny,
          side,
          wispLen,
          baseWidth,
          fish.swimPhase,
          i * 1.20 + (side > 0 ? 0 : 0.9),
          waveAmp,
          1.30,
          abyssalPurple,
          abyssalBlue,
          neonCyan,
          photophoreGlow,
          7,
        );
      }
    }

    // 3. Emitted Deep-Sea Bioluminescent Particles
    const numParticles = 8;
    const partStep = (Math.PI * 2) / numParticles;
    const weightSeed = Math.floor(fish.bodyLength * 0.7);
    for (let k = 0; k < numParticles; k += 1) {
      const pPhase = fish.swimPhase * 1.6 + k * partStep;
      const trailOffset = (k / numParticles) * fish.bodyLength * 0.75;
      const spreadX = Math.cos(pPhase) * (fish.bodyWidth * (1.1 + 0.35 * Math.sin(k)));
      const spreadY = Math.sin(pPhase * 1.25) * (fish.bodyWidth * (0.75 + 0.25 * Math.cos(k)));

      const anchorNode = Math.min(SPINE_NODES - 1, 2 + Math.floor(k * 0.85));
      const anchor = spine[anchorNode];
      const prevPos = spine[anchorNode > 0 ? anchorNode - 1 : 0];
      const nextPos = spine[anchorNode < SPINE_NODES - 1 ? anchorNode + 1 : SPINE_NODES - 1];
      const dx = prevPos.x - nextPos.x;
      const dy = prevPos.y - nextPos.y;
      const dLen = Math.sqrt(dx * dx + dy * dy);
      const tx = dLen > 0.0001 ? dx / dLen : hCos;
      const ty = dLen > 0.0001 ? dy / dLen : hSin;
      const nx = -ty;
      const ny = tx;

      const px = anchor.x - tx * trailOffset + nx * spreadX;
      const py = anchor.y - ty * trailOffset + ny * spreadY;

      const isBlue = (k + weightSeed) % 2 === 0;
      const particleColor = isBlue ? abyssalBlue : abyssalPurple;
      const pulseBrightness = 0.5 + 0.5 * Math.sin(pPhase * 2.2);
      const pRadius = Math.max(0.65, fish.bodyWidth * (0.12 + 0.08 * pulseBrightness));

      this.bodyTriangles.circleDirect(px, py, pRadius, particleColor, 6);
      this.bodyTriangles.circleDirect(px, py, pRadius * 0.5, isBlue ? neonCyan : photophoreGlow, 4);
    }

    // 4. Luminous Frontal Lure Photophore
    const head = spine[0];
    const hdx = head.x - spine[1].x;
    const hdy = head.y - spine[1].y;
    const hLen = Math.sqrt(hdx * hdx + hdy * hdy);
    const htx = hLen > 0.0001 ? hdx / hLen : hCos;
    const hty = hLen > 0.0001 ? hdy / hLen : hSin;
    const lureX = head.x + htx * (fish.bodyWidth * 0.32);
    const lureY = head.y + hty * (fish.bodyWidth * 0.32);
    const lurePulse = 0.6 + 0.4 * Math.sin(fish.swimPhase * 2.8);
    this.bodyTriangles.circleDirect(lureX, lureY, Math.max(0.7, fish.bodyWidth * 0.16 * lurePulse), neonCyan, 6);
    this.bodyTriangles.circleDirect(lureX, lureY, Math.max(0.4, fish.bodyWidth * 0.08 * lurePulse), photophoreGlow, 4);
  }

  private drawDebug(fish: Koi, appearance: FishAppearance): void {
    const spine = fish.renderSpine;
    for (let node = 0; node < SPINE_NODES - 1; node += 1) {
      this.outlineLines.lineDirect(
        spine[node].x,
        spine[node].y,
        spine[node + 1].x,
        spine[node + 1].y,
        appearance.eye,
      );
    }
  }
}
