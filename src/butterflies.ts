import * as THREE from "three";
import {
  BUTTERFLIES,
  BUTTERFLY_SPAWNS,
  CANVAS,
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  LOTUS,
  LOTUS_FLOWERS,
  LOTUS_LEAVES,
  viewportPoint,
} from "./config";
import {
  SurfaceGeometryBatch,
  type SurfacePoint,
} from "./surface-geometry";

type ButterflyState = "wander" | "approach" | "orbit" | "rest";

interface ButterflyPalette {
  wing: THREE.Color;
  wingLight: THREE.Color;
  accent: THREE.Color;
  body: THREE.Color;
}

interface Butterfly {
  position: SurfacePoint;
  velocity: SurfacePoint;
  wanderTarget: SurfacePoint;
  restOffset: SurfacePoint;
  state: ButterflyState;
  stateAge: number;
  stateDuration: number;
  flowerIndex: number;
  orbitAngle: number;
  orbitRadius: number;
  orbitSpeed: number;
  orbitDirection: number;
  cruiseSpeed: number;
  flapSpeed: number;
  turnAngle: number;
  turnTarget: number;
  turnTimer: number;
  curveFrequency: number;
  speedPhase: number;
  phase: number;
  palette: number;
  randomState: number;
}

let PALETTES: ButterflyPalette[] = BUTTERFLIES.palettes.map(
  (palette) => ({
    wing: new THREE.Color(palette.wing),
    wingLight: new THREE.Color(palette.wingLight),
    accent: new THREE.Color(palette.accent),
    body: new THREE.Color(palette.body),
  }),
);

const SHADOW_COLOR = new THREE.Color(BUTTERFLIES.shadow.color);

export class ButterflyPass {
  public readonly shadowGroup = new THREE.Group();
  public readonly group = new THREE.Group();

  private readonly shadowGeometry = new THREE.BufferGeometry();
  private readonly shapeGeometry = new THREE.BufferGeometry();
  private readonly lineGeometry = new THREE.BufferGeometry();
  private readonly shadowBatch = new SurfaceGeometryBatch(
    this.shadowGeometry,
    4_096,
  );
  private readonly shapeBatch = new SurfaceGeometryBatch(
    this.shapeGeometry,
    8_192,
    true,
  );
  private readonly lineBatch = new SurfaceGeometryBatch(
    this.lineGeometry,
    1_024,
    true,
  );
  private readonly shadowMaterial = new THREE.MeshBasicMaterial({
    color: BUTTERFLIES.shadow.color,
    opacity: BUTTERFLIES.shadow.opacity,
    transparent: true,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private butterflies: Butterfly[] = [];
  private lastTime = -1;
  private readonly flowerPosScratch: SurfacePoint = { x: 0, y: 0 };

  public constructor() {
    this.butterflies = this.createButterflies();

    this.shadowGeometry.name = "butterfly shadows";
    this.shapeGeometry.name = "butterflies";
    this.lineGeometry.name = "butterfly antennae";

    const shapeMaterial = new THREE.MeshBasicMaterial({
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

    const shadowMesh = new THREE.Mesh(this.shadowGeometry, this.shadowMaterial);
    const shapeMesh = new THREE.Mesh(this.shapeGeometry, shapeMaterial);
    const lines = new THREE.LineSegments(this.lineGeometry, lineMaterial);
    shadowMesh.frustumCulled = false;
    shapeMesh.frustumCulled = false;
    lines.frustumCulled = false;
    shadowMesh.renderOrder = 4;
    shapeMesh.renderOrder = 10;
    lines.renderOrder = 11;
    this.shadowGroup.add(shadowMesh);
    this.group.add(shapeMesh, lines);
    this.refreshConfig();
  }

  public refreshConfig(preserveMovement = false): void {
    this.shadowMaterial.color.setHex(BUTTERFLIES.shadow.color);
    this.shadowMaterial.opacity = BUTTERFLIES.shadow.opacity;
    SHADOW_COLOR.setHex(BUTTERFLIES.shadow.color);
    PALETTES = BUTTERFLIES.palettes.map((palette) => ({
      wing: new THREE.Color(palette.wing),
      wingLight: new THREE.Color(palette.wingLight),
      accent: new THREE.Color(palette.accent),
      body: new THREE.Color(palette.body),
    }));
    const previous = this.butterflies;
    this.butterflies = this.createButterflies();
    if (preserveMovement) {
      for (const [index, butterfly] of this.butterflies.entries()) {
        const old = previous[index];
        if (old) Object.assign(butterfly, old);
      }
    } else {
      this.lastTime = -1;
    }
  }

  public resize(scaleX: number, scaleY: number): void {
    for (const butterfly of this.butterflies) {
      butterfly.position.x *= scaleX;
      butterfly.position.y *= scaleY;
      butterfly.wanderTarget.x *= scaleX;
      butterfly.wanderTarget.y *= scaleY;
    }
  }

  private createButterflies(): Butterfly[] {
    const spawns: { x: number; y: number; phase: number; palette: number }[] = [...BUTTERFLY_SPAWNS];
    // Complementary ambient butterfly spawns across the pond for a livelier visual presence
    const extraSpawns = [
      { x: 168, y: 125, phase: 2.7, palette: 4 },
      { x: 326, y: 148, phase: 4.1, palette: 5 },
      { x: 220, y: 80, phase: 1.2, palette: 6 },
      { x: 280, y: 200, phase: 5.6, palette: 7 },
    ];
    for (const extra of extraSpawns) {
      if (spawns.length < 8) spawns.push(extra);
    }

    return spawns.map((spawn, index) => {
      const randomState = (0x9e3779b9 ^ ((index + 1) * 0x85ebca6b)) >>> 0;
      const placement = viewportPoint(spawn.x, spawn.y);
      const butterfly: Butterfly = {
        position: { ...placement },
        velocity: {
          x: Math.cos(spawn.phase) * BUTTERFLIES.minimumSpeed,
          y: Math.sin(spawn.phase) * BUTTERFLIES.minimumSpeed,
        },
        wanderTarget: { ...placement },
        restOffset: { x: 0, y: 0 },
        state: "wander",
        stateAge: 0,
        stateDuration: 0,
        flowerIndex: 0,
        orbitAngle: spawn.phase,
        orbitRadius: BUTTERFLIES.flowerOrbitRadius[0],
        orbitSpeed: BUTTERFLIES.flowerOrbitSpeed[0],
        orbitDirection: index % 2 === 0 ? 1 : -1,
        cruiseSpeed: BUTTERFLIES.minimumSpeed,
        flapSpeed: BUTTERFLIES.flapSpeed[0],
        turnAngle: 0,
        turnTarget: 0,
        turnTimer: 0,
        curveFrequency: BUTTERFLIES.curvedFlightFrequency[0],
        speedPhase: spawn.phase * 1.73,
        phase: spawn.phase,
        palette: spawn.palette % (PALETTES.length || 1),
        randomState,
      };
      this.beginWander(butterfly);
      butterfly.stateAge = this.random(butterfly) * butterfly.stateDuration;
      return butterfly;
    });
  }

  public update(time: number): void {
    const deltaTime =
      this.lastTime < 0 ? 0 : Math.min(0.05, Math.max(0, time - this.lastTime));
    this.lastTime = time;

    this.shadowBatch.reset();
    this.shapeBatch.reset();
    this.lineBatch.reset();

    const targetCount = BUTTERFLIES.visibleCount === 0 ? 0 : Math.max(BUTTERFLIES.visibleCount, 8);
    const visibleCount = Math.min(
      targetCount,
      this.butterflies.length,
    );
    for (let index = 0; index < visibleCount; index += 1) {
      const butterfly = this.butterflies[index];
      this.moveButterfly(butterfly, time, deltaTime);
      this.drawButterfly(butterfly, time);
    }

    this.shadowBatch.commit();
    this.shapeBatch.commit();
    this.lineBatch.commit();
  }

  private moveButterfly(
    butterfly: Butterfly,
    time: number,
    deltaTime: number,
  ): void {
    butterfly.stateAge += deltaTime;
    if (butterfly.stateAge >= butterfly.stateDuration) {
      this.advanceState(butterfly);
    }

    butterfly.turnTimer -= deltaTime;
    if (butterfly.turnTimer <= 0) this.chooseTurn(butterfly);

    let targetX = butterfly.wanderTarget.x;
    let targetY = butterfly.wanderTarget.y;
    let targetSpeed = butterfly.cruiseSpeed;
    if (butterfly.state === "approach") {
      this.writeFlowerPosition(butterfly.flowerIndex, time, this.flowerPosScratch);
      targetX = this.flowerPosScratch.x;
      targetY = this.flowerPosScratch.y;
      targetSpeed = BUTTERFLIES.flowerApproachSpeed;
      const adx = butterfly.position.x - targetX;
      const ady = butterfly.position.y - targetY;
      if (adx * adx + ady * ady < BUTTERFLIES.flowerArrivalRadius * BUTTERFLIES.flowerArrivalRadius) {
        this.beginOrbit(butterfly);
      }
    } else if (butterfly.state === "orbit") {
      butterfly.orbitAngle +=
        butterfly.orbitSpeed * butterfly.orbitDirection * deltaTime;
      this.writeFlowerPosition(butterfly.flowerIndex, time, this.flowerPosScratch);
      targetX = this.flowerPosScratch.x + Math.cos(butterfly.orbitAngle) * butterfly.orbitRadius;
      targetY = this.flowerPosScratch.y + Math.sin(butterfly.orbitAngle) * butterfly.orbitRadius;
      targetSpeed = butterfly.cruiseSpeed * 0.72;
    } else if (butterfly.state === "rest") {
      this.writeFlowerPosition(butterfly.flowerIndex, time, this.flowerPosScratch);
      targetX = this.flowerPosScratch.x + butterfly.restOffset.x;
      targetY = this.flowerPosScratch.y + butterfly.restOffset.y;
      targetSpeed = butterfly.cruiseSpeed * 0.12;
    } else {
      const wdx = butterfly.position.x - targetX;
      const wdy = butterfly.position.y - targetY;
      if (wdx * wdx + wdy * wdy < 144) {
        this.chooseWanderTarget(butterfly);
        targetX = butterfly.wanderTarget.x;
        targetY = butterfly.wanderTarget.y;
      }
    }

    const tdx = targetX - butterfly.position.x;
    const tdy = targetY - butterfly.position.y;
    const tMag = Math.sqrt(tdx * tdx + tdy * tdy);
    let directX: number;
    let directY: number;
    if (tMag > 0.0001) {
      directX = tdx / tMag;
      directY = tdy / tMag;
    } else {
      const vMag = Math.sqrt(
        butterfly.velocity.x * butterfly.velocity.x +
        butterfly.velocity.y * butterfly.velocity.y,
      );
      if (vMag > 0.0001) {
        directX = butterfly.velocity.x / vMag;
        directY = butterfly.velocity.y / vMag;
      } else {
        directX = 1;
        directY = 0;
      }
    }
    const turnScale =
      butterfly.state === "wander"
        ? 1
        : butterfly.state === "approach"
          ? 0.32
          : butterfly.state === "orbit"
            ? 0.12
            : 0;
    const turnSmoothing = Math.min(
      1,
      BUTTERFLIES.turnSmoothing * deltaTime,
    );
    butterfly.turnAngle +=
      (butterfly.turnTarget - butterfly.turnAngle) * turnSmoothing;
    const curvedFlight =
      (Math.sin(time * butterfly.curveFrequency + butterfly.phase) +
        Math.sin(time * butterfly.curveFrequency * 2.17 + butterfly.phase * 2.3) *
          0.38) *
      BUTTERFLIES.curvedFlightStrength *
      turnScale;
    const turn = butterfly.turnAngle * turnScale + curvedFlight;
    const cosine = Math.cos(turn);
    const sine = Math.sin(turn);
    const dirX = directX * cosine - directY * sine;
    const dirY = directX * sine + directY * cosine;
    const wobble =
      Math.sin(time * 1.45 + butterfly.phase) *
      BUTTERFLIES.driftAmount *
      turnScale;
    const speedPulse =
      butterfly.state === "rest"
        ? 1
        : 1 +
          BUTTERFLIES.speedVariation *
            (Math.sin(time * 0.73 + butterfly.speedPhase) * 0.68 +
              Math.sin(time * 1.91 + butterfly.speedPhase * 1.4) * 0.32);
    targetSpeed *= speedPulse;
    const desiredVx = dirX * targetSpeed - dirY * wobble;
    const desiredVy = dirY * targetSpeed + dirX * wobble;
    const steering = Math.min(
      1,
      BUTTERFLIES.turnResponsiveness * deltaTime,
    );
    butterfly.velocity.x += (desiredVx - butterfly.velocity.x) * steering;
    butterfly.velocity.y += (desiredVy - butterfly.velocity.y) * steering;
    butterfly.position.x += butterfly.velocity.x * deltaTime;
    butterfly.position.y += butterfly.velocity.y * deltaTime;

    const margin = BUTTERFLIES.edgeMargin;
    if (butterfly.position.x < margin || butterfly.position.x > CANVAS_WIDTH - margin) {
      butterfly.position.x = Math.max(
        margin,
        Math.min(CANVAS_WIDTH - margin, butterfly.position.x),
      );
      butterfly.velocity.x *= -0.6;
      this.chooseWanderTarget(butterfly);
    }
    if (butterfly.position.y < margin || butterfly.position.y > CANVAS_HEIGHT - margin) {
      butterfly.position.y = Math.max(
        margin,
        Math.min(CANVAS_HEIGHT - margin, butterfly.position.y),
      );
      butterfly.velocity.y *= -0.6;
      this.chooseWanderTarget(butterfly);
    }
  }

  private advanceState(butterfly: Butterfly): void {
    if (butterfly.state === "wander") {
      if (
        this.visibleFlowerCount() > 0 &&
        this.random(butterfly) < BUTTERFLIES.flowerVisitChance
      ) {
        this.beginApproach(butterfly);
      } else {
        this.beginWander(butterfly);
      }
    } else if (butterfly.state === "approach") {
      this.beginWander(butterfly);
    } else if (butterfly.state === "orbit") {
      this.beginRest(butterfly);
    } else {
      this.beginWander(butterfly);
    }
  }

  private beginWander(butterfly: Butterfly): void {
    butterfly.state = "wander";
    butterfly.stateAge = 0;
    butterfly.stateDuration = this.randomRange(
      butterfly,
      BUTTERFLIES.wanderDuration,
    );
    butterfly.cruiseSpeed = this.randomRangeValues(
      butterfly,
      BUTTERFLIES.minimumSpeed,
      BUTTERFLIES.maximumSpeed,
    );
    butterfly.flapSpeed = this.randomRange(butterfly, BUTTERFLIES.flapSpeed);
    butterfly.curveFrequency = this.randomRange(
      butterfly,
      BUTTERFLIES.curvedFlightFrequency,
    );
    this.chooseWanderTarget(butterfly);
  }

  private beginApproach(butterfly: Butterfly): void {
    butterfly.state = "approach";
    butterfly.stateAge = 0;
    butterfly.stateDuration = 8;
    butterfly.flowerIndex = Math.floor(
      this.random(butterfly) * this.visibleFlowerCount(),
    );
  }

  private beginOrbit(butterfly: Butterfly): void {
    butterfly.state = "orbit";
    butterfly.stateAge = 0;
    butterfly.stateDuration = this.randomRange(
      butterfly,
      BUTTERFLIES.flowerVisitDuration,
    );
    butterfly.orbitRadius = this.randomRange(
      butterfly,
      BUTTERFLIES.flowerOrbitRadius,
    );
    butterfly.orbitSpeed = this.randomRange(
      butterfly,
      BUTTERFLIES.flowerOrbitSpeed,
    );
    butterfly.orbitDirection = this.random(butterfly) < 0.5 ? -1 : 1;
  }

  private beginRest(butterfly: Butterfly): void {
    butterfly.state = "rest";
    butterfly.stateAge = 0;
    butterfly.stateDuration = this.randomRange(
      butterfly,
      BUTTERFLIES.flowerRestDuration,
    );
    const angle = this.random(butterfly) * Math.PI * 2;
    const radius = this.random(butterfly) * 2.4;
    butterfly.restOffset.x = Math.cos(angle) * radius;
    butterfly.restOffset.y = Math.sin(angle) * radius;
  }

  private chooseWanderTarget(butterfly: Butterfly): void {
    const margin = BUTTERFLIES.edgeMargin;
    const heading = Math.atan2(butterfly.velocity.y, butterfly.velocity.x);
    const angle =
      heading +
      (this.random(butterfly) - 0.5) * BUTTERFLIES.wanderTargetTurnRange;
    const distance = this.randomRange(
      butterfly,
      BUTTERFLIES.wanderTargetDistance,
    );
    butterfly.wanderTarget.x = Math.max(
      margin,
      Math.min(CANVAS_WIDTH - margin, butterfly.position.x + Math.cos(angle) * distance),
    );
    butterfly.wanderTarget.y = Math.max(
      margin,
      Math.min(CANVAS_HEIGHT - margin, butterfly.position.y + Math.sin(angle) * distance),
    );
  }

  private chooseTurn(butterfly: Butterfly): void {
    butterfly.turnTimer = this.randomRange(
      butterfly,
      BUTTERFLIES.randomTurnInterval,
    );
    const sharp = this.random(butterfly) < BUTTERFLIES.sharpTurnChance;
    const maximumAngle = sharp
      ? BUTTERFLIES.sharpTurnAngle
      : BUTTERFLIES.randomTurnAngle;
    butterfly.turnTarget = (this.random(butterfly) * 2 - 1) * maximumAngle;
  }

  private visibleFlowerCount(): number {
    const limit = Math.min(LOTUS.visibleFlowerCount, LOTUS_FLOWERS.length);
    const leafLimit = LOTUS.visibleLeafCount;
    let count = 0;
    for (let i = 0; i < limit; i += 1) {
      if (LOTUS_FLOWERS[i].leafIndex < leafLimit) count += 1;
    }
    return count;
  }

  private writeFlowerPosition(
    flowerIndex: number,
    time: number,
    out: SurfacePoint,
  ): void {
    const limit = Math.min(LOTUS.visibleFlowerCount, LOTUS_FLOWERS.length);
    const leafLimit = LOTUS.visibleLeafCount;
    let chosen: (typeof LOTUS_FLOWERS)[number] | undefined;
    let seen = 0;
    for (let i = 0; i < limit; i += 1) {
      const candidate = LOTUS_FLOWERS[i];
      if (candidate.leafIndex >= leafLimit) continue;
      chosen = candidate;
      if (seen === flowerIndex) break;
      seen += 1;
    }
    if (!chosen) {
      out.x = CANVAS_WIDTH * 0.5;
      out.y = CANVAS_HEIGHT * 0.5;
      return;
    }
    const leaf = LOTUS_LEAVES[chosen.leafIndex];
    out.x =
      (leaf.x / CANVAS.width) * CANVAS_WIDTH +
      Math.sin(time * 0.12 + leaf.phase) * LOTUS.driftX +
      chosen.offsetX;
    out.y =
      (leaf.y / CANVAS.height) * CANVAS_HEIGHT +
      Math.cos(time * 0.15 + leaf.phase * 1.3) * LOTUS.driftY +
      chosen.offsetY;
  }

  private drawButterfly(butterfly: Butterfly, time: number): void {
    const palette = PALETTES[butterfly.palette % PALETTES.length];
    const vx = butterfly.velocity.x;
    const vy = butterfly.velocity.y;
    const vMag = Math.sqrt(vx * vx + vy * vy);
    const fx = vMag > 0.0001 ? vx / vMag : Math.cos(butterfly.phase);
    const fy = vMag > 0.0001 ? vy / vMag : Math.sin(butterfly.phase);
    const sx = -fy;
    const sy = fx;
    const px = butterfly.position.x;
    const py = butterfly.position.y;

    const resting = butterfly.state === "rest";
    const flap = resting
      ? 0.2
      : 0.3 +
        Math.abs(Math.sin(time * butterfly.flapSpeed + butterfly.phase)) * 0.7;
    const wingWidth = BUTTERFLIES.wingWidth * (0.28 + flap * 0.72);

    this.drawWings(
      this.shadowBatch,
      px + BUTTERFLIES.shadow.offset.x,
      py + BUTTERFLIES.shadow.offset.y,
      fx,
      fy,
      sx,
      sy,
      BUTTERFLIES.wingLength * BUTTERFLIES.shadow.scale,
      wingWidth * BUTTERFLIES.shadow.scale,
      SHADOW_COLOR,
      SHADOW_COLOR,
    );
    this.drawWings(
      this.shapeBatch,
      px,
      py,
      fx,
      fy,
      sx,
      sy,
      BUTTERFLIES.wingLength,
      wingWidth,
      palette.wing,
      palette.wingLight,
    );

    const halfBodyLen = BUTTERFLIES.bodyLength * 0.58;
    const bfX = px + fx * halfBodyLen;
    const bfY = py + fy * halfBodyLen;
    const bbX = px - fx * halfBodyLen;
    const bbY = py - fy * halfBodyLen;
    const bsX = sx * BUTTERFLIES.bodyWidth;
    const bsY = sy * BUTTERFLIES.bodyWidth;

    this.shapeBatch.triangleDirect(
      bfX + bsX, bfY + bsY,
      bfX - bsX, bfY - bsY,
      bbX - bsX, bbY - bsY,
      palette.body,
    );
    this.shapeBatch.triangleDirect(
      bfX + bsX, bfY + bsY,
      bbX - bsX, bbY - bsY,
      bbX + bsX, bbY + bsY,
      palette.body,
    );
    this.shapeBatch.circleDirect(bfX, bfY, BUTTERFLIES.headRadius, palette.body, 6);

    const spotDistance = wingWidth * 0.68;
    const spotBaseX = px - fx * (BUTTERFLIES.wingLength * 0.08);
    const spotBaseY = py - fy * (BUTTERFLIES.wingLength * 0.08);
    this.shapeBatch.circleDirect(
      spotBaseX - sx * spotDistance,
      spotBaseY - sy * spotDistance,
      BUTTERFLIES.wingSpotRadius,
      palette.accent,
      5,
    );
    this.shapeBatch.circleDirect(
      spotBaseX + sx * spotDistance,
      spotBaseY + sy * spotDistance,
      BUTTERFLIES.wingSpotRadius,
      palette.accent,
      5,
    );

    const antRootX = bfX + fx * (BUTTERFLIES.headRadius * 0.4);
    const antRootY = bfY + fy * (BUTTERFLIES.headRadius * 0.4);
    const antFwdX = antRootX + fx * 2.0;
    const antFwdY = antRootY + fy * 2.0;
    this.lineBatch.lineDirect(
      antRootX, antRootY,
      antFwdX - sx * 0.95, antFwdY - sy * 0.95,
      palette.body,
    );
    this.lineBatch.lineDirect(
      antRootX, antRootY,
      antFwdX + sx * 0.95, antFwdY + sy * 0.95,
      palette.body,
    );
  }

  private drawWings(
    batch: SurfaceGeometryBatch,
    cx: number,
    cy: number,
    fx: number,
    fy: number,
    sx: number,
    sy: number,
    wingLen: number,
    width: number,
    primary: THREE.Color,
    light: THREE.Color,
  ): void {
    const shX = cx + fx * (wingLen * 0.2);
    const shY = cy + fy * (wingLen * 0.2);
    const ofBaseX = cx + fx * (wingLen * 0.42);
    const ofBaseY = cy + fy * (wingLen * 0.42);
    const obBaseX = cx - fx * (wingLen * 0.48);
    const obBaseY = cy - fy * (wingLen * 0.48);
    const tailX = cx - fx * (wingLen * 0.68);
    const tailY = cy - fy * (wingLen * 0.68);
    const wBack = width * 0.82;

    for (let sIdx = 0; sIdx < 2; sIdx += 1) {
      const direction = sIdx === 0 ? -1 : 1;
      const ofX = ofBaseX + sx * (width * direction);
      const ofY = ofBaseY + sy * (width * direction);
      const obX = obBaseX + sx * (wBack * direction);
      const obY = obBaseY + sy * (wBack * direction);
      batch.triangleDirect(shX, shY, ofX, ofY, obX, obY, light);
      batch.triangleDirect(shX, shY, obX, obY, tailX, tailY, primary);
    }
  }

  private random(butterfly: Butterfly): number {
    butterfly.randomState =
      (Math.imul(butterfly.randomState, 1664525) + 1013904223) >>> 0;
    return butterfly.randomState / 0x100000000;
  }

  private randomRange(
    butterfly: Butterfly,
    range: readonly [number, number],
  ): number {
    return range[0] + this.random(butterfly) * (range[1] - range[0]);
  }

  private randomRangeValues(
    butterfly: Butterfly,
    low: number,
    high: number,
  ): number {
    return low + this.random(butterfly) * (high - low);
  }
}
