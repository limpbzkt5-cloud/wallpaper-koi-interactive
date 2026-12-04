import * as THREE from "three";
import { TINY_FISH } from "./config";
import { SurfaceGeometryBatch } from "./surface-geometry";
import { TinyFishSchools, type TinyFishAgent, TinyFishSpecies } from "./tiny-fish";

interface TinyFishPalette {
  body: THREE.Color;
  light: THREE.Color;
  accent: THREE.Color;
  fin: THREE.Color;
  eye: THREE.Color;
}

const PALETTES: readonly TinyFishPalette[] = TINY_FISH.palettes.map(
  (palette) => ({
    body: new THREE.Color(palette.body),
    light: new THREE.Color(palette.light),
    accent: new THREE.Color(palette.accent),
    fin: new THREE.Color(palette.fin),
    eye: new THREE.Color(palette.eye),
  }),
);

const SPECIES_PALETTES: Record<TinyFishSpecies, TinyFishPalette> = {
  [TinyFishSpecies.Medaka]: {
    body: new THREE.Color(0xf6d365),
    light: new THREE.Color(0xfff5cc),
    accent: new THREE.Color(0xe67e22),
    fin: new THREE.Color(0xfad390),
    eye: new THREE.Color(0x2d3436),
  },
  [TinyFishSpecies.NeonDanio]: {
    body: new THREE.Color(0x2e59ba),
    light: new THREE.Color(0x54a0ff),
    accent: new THREE.Color(0x00d2d3),
    fin: new THREE.Color(0x48dbfb),
    eye: new THREE.Color(0x130f40),
  },
  [TinyFishSpecies.RosyBitterling]: {
    body: new THREE.Color(0xf78fb3),
    light: new THREE.Color(0xf8a5c2),
    accent: new THREE.Color(0xf5cd79),
    fin: new THREE.Color(0xfc5c65),
    eye: new THREE.Color(0x303952),
  },
  [TinyFishSpecies.GhostMinnow]: {
    body: new THREE.Color(0xdfe4ea),
    light: new THREE.Color(0xf1f2f6),
    accent: new THREE.Color(0xa4b0be),
    fin: new THREE.Color(0xced6e0),
    eye: new THREE.Color(0x2f3542),
  },
  [TinyFishSpecies.EmeraldRasbora]: {
    body: new THREE.Color(0x20bf6b),
    light: new THREE.Color(0x26de81),
    accent: new THREE.Color(0xf7b731),
    fin: new THREE.Color(0xfa8231),
    eye: new THREE.Color(0x1e272e),
  },
};

export class TinyFishRenderer {
  public readonly shadowGroup = new THREE.Group();
  public readonly group = new THREE.Group();

  private readonly shadowGeometry = new THREE.BufferGeometry();
  private readonly shapeGeometry = new THREE.BufferGeometry();
  private readonly detailGeometry = new THREE.BufferGeometry();
  private readonly shadowMaterial = new THREE.MeshBasicMaterial({
    color: TINY_FISH.shadow.color,
    opacity: TINY_FISH.shadow.opacity,
    transparent: true,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private readonly shadowBatch = new SurfaceGeometryBatch(
    this.shadowGeometry,
    16_384,
  );
  private readonly shapeBatch = new SurfaceGeometryBatch(
    this.shapeGeometry,
    32_768,
    true,
  );
  private readonly detailBatch = new SurfaceGeometryBatch(
    this.detailGeometry,
    24_576,
    true,
  );

  public constructor() {
    this.shadowGeometry.name = "tiny fish shadows";
    this.shapeGeometry.name = "tiny fish silhouettes";
    this.detailGeometry.name = "tiny fish markings";

    const colorMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    const shadowMesh = new THREE.Mesh(this.shadowGeometry, this.shadowMaterial);
    const shapeMesh = new THREE.Mesh(this.shapeGeometry, colorMaterial);
    const detailMesh = new THREE.Mesh(this.detailGeometry, colorMaterial);
    shadowMesh.frustumCulled = false;
    shapeMesh.frustumCulled = false;
    detailMesh.frustumCulled = false;
    shadowMesh.renderOrder = 1;
    shapeMesh.renderOrder = 4;
    detailMesh.renderOrder = 5;
    this.shadowGroup.add(shadowMesh);
    this.group.add(shapeMesh, detailMesh);
    this.refreshConfig();
  }

  public refreshConfig(): void {
    this.shadowMaterial.color.setHex(TINY_FISH.shadow.color);
    this.shadowMaterial.opacity = TINY_FISH.shadow.opacity;
    for (const [index, palette] of TINY_FISH.palettes.entries()) {
      const target = PALETTES[index];
      if (!target) continue;
      target.body.setHex(palette.body);
      target.light.setHex(palette.light);
      target.accent.setHex(palette.accent);
      target.fin.setHex(palette.fin);
      target.eye.setHex(palette.eye);
    }
  }

  public update(schools: TinyFishSchools): void {
    this.shadowBatch.reset();
    this.shapeBatch.reset();
    this.detailBatch.reset();

    for (const fish of schools.fish) {
      if (fish.schoolIndex >= TINY_FISH.visibleSchoolCount) continue;
      this.drawFish(fish);
    }

    this.shadowBatch.commit();
    this.shapeBatch.commit();
    this.detailBatch.commit();
  }

  private drawFish(fish: TinyFishAgent): void {
    const palette = SPECIES_PALETTES[fish.species] ?? PALETTES[fish.palette % PALETTES.length];
    const vx = fish.velocity.x;
    const vy = fish.velocity.y;
    const vLen = Math.sqrt(vx * vx + vy * vy);
    const fx = vLen > 0.0001 ? vx / vLen : 1;
    const fy = vLen > 0.0001 ? vy / vLen : 0;
    const sx = -fy;
    const sy = fx;
    const px = fish.position.x;
    const py = fish.position.y;
    const bl = fish.bodyLength;
    const bw = fish.bodyWidth;

    this.drawBody(
      this.shadowBatch,
      px + TINY_FISH.shadow.offset.x,
      py + TINY_FISH.shadow.offset.y,
      fx,
      fy,
      sx,
      sy,
      fish,
    );
    this.drawBody(
      this.shapeBatch,
      px,
      py,
      fx,
      fy,
      sx,
      sy,
      fish,
      palette,
    );

    const finReach = fish.species === TinyFishSpecies.RosyBitterling
      ? TINY_FISH.finReachScale * 1.15
      : fish.species === TinyFishSpecies.GhostMinnow
        ? TINY_FISH.finReachScale * 0.85
        : TINY_FISH.finReachScale;

    const finRootX = px + fx * (bl * 0.02);
    const finRootY = py + fy * (bl * 0.02);
    const finBackX = px - fx * (bl * 0.18);
    const finBackY = py - fy * (bl * 0.18);
    const finSpan = bw * finReach;
    this.shapeBatch.triangleDirect(
      finRootX, finRootY,
      finRootX - sx * finSpan, finRootY - sy * finSpan,
      finBackX, finBackY,
      palette.fin,
    );
    this.shapeBatch.triangleDirect(
      finRootX, finRootY,
      finRootX + sx * finSpan, finRootY + sy * finSpan,
      finBackX, finBackY,
      palette.fin,
    );

    if (fish.species === TinyFishSpecies.NeonDanio) {
      // Radiant iridescent dorsal spine streak
      const ssX = px + fx * (bl * 0.28);
      const ssY = py + fy * (bl * 0.28);
      const seX = px - fx * (bl * 0.30);
      const seY = py - fy * (bl * 0.30);
      const shw = bw * 0.36;
      const sxOff = sx * shw;
      const syOff = sy * shw;
      this.detailBatch.triangleDirect(
        ssX + sxOff, ssY + syOff,
        ssX - sxOff, ssY - syOff,
        seX - sxOff, seY - syOff,
        palette.accent,
      );
      this.detailBatch.triangleDirect(
        ssX + sxOff, ssY + syOff,
        seX - sxOff, seY - syOff,
        seX + sxOff, seY + syOff,
        palette.accent,
      );
    } else if (fish.species === TinyFishSpecies.GhostMinnow) {
      // Ethereal silver visceral pearl
      this.detailBatch.circleDirect(
        px + fx * (bl * 0.05),
        py + fy * (bl * 0.05),
        Math.max(0.2, bw * 0.32),
        palette.accent,
        4,
      );
    } else {
      const sfX = px + fx * (bl * 0.08);
      const sfY = py + fy * (bl * 0.08);
      const sbX = px - fx * (bl * 0.09);
      const sbY = py - fy * (bl * 0.09);
      const sw = bw * 0.78;
      const sxOff = sx * sw;
      const syOff = sy * sw;
      this.detailBatch.triangleDirect(
        sfX + sxOff, sfY + syOff,
        sfX - sxOff, sfY - syOff,
        sbX - sxOff, sbY - syOff,
        palette.accent,
      );
      this.detailBatch.triangleDirect(
        sfX + sxOff, sfY + syOff,
        sbX - sxOff, sbY - syOff,
        sbX + sxOff, sbY + syOff,
        palette.accent,
      );
    }

    const eyeFwdX = px + fx * (bl * 0.31);
    const eyeFwdY = py + fy * (bl * 0.31);
    const eyeLat = bw * 0.58;
    this.detailBatch.circleDirect(
      eyeFwdX - sx * eyeLat,
      eyeFwdY - sy * eyeLat,
      TINY_FISH.eyeRadius,
      palette.eye,
      5,
    );
    this.detailBatch.circleDirect(
      eyeFwdX + sx * eyeLat,
      eyeFwdY + sy * eyeLat,
      TINY_FISH.eyeRadius,
      palette.eye,
      5,
    );
  }

  private drawBody(
    batch: SurfaceGeometryBatch,
    cx: number,
    cy: number,
    fx: number,
    fy: number,
    sx: number,
    sy: number,
    fish: TinyFishAgent,
    palette?: TinyFishPalette,
  ): void {
    const bl = fish.bodyLength;
    const bw = fish.bodyWidth;
    const noseX = cx + fx * (bl * 0.5);
    const noseY = cy + fy * (bl * 0.5);
    const fMidX = cx + fx * (bl * 0.16);
    const fMidY = cy + fy * (bl * 0.16);
    const flX = fMidX + sx * bw;
    const flY = fMidY + sy * bw;
    const frX = fMidX - sx * bw;
    const frY = fMidY - sy * bw;
    const bMidX = cx - fx * (bl * 0.34);
    const bMidY = cy - fy * (bl * 0.34);
    const bHalfW = bw * 0.58;
    const blX = bMidX + sx * bHalfW;
    const blY = bMidY + sy * bHalfW;
    const brX = bMidX - sx * bHalfW;
    const brY = bMidY - sy * bHalfW;
    const tailRootX = cx - fx * (bl * 0.44);
    const tailRootY = cy - fy * (bl * 0.44);
    const bodyColor = palette?.body;
    const frontColor = palette?.light;

    batch.triangleDirect(noseX, noseY, flX, flY, cx, cy, frontColor);
    batch.triangleDirect(noseX, noseY, cx, cy, frX, frY, frontColor);
    batch.triangleDirect(flX, flY, blX, blY, cx, cy, bodyColor);
    batch.triangleDirect(cx, cy, blX, blY, brX, brY, bodyColor);
    batch.triangleDirect(cx, cy, brX, brY, frX, frY, bodyColor);
    batch.triangleDirect(blX, blY, tailRootX, tailRootY, brX, brY, bodyColor);

    const tailLength = bl * TINY_FISH.tailLengthScale;
    const tailSwing = Math.sin(fish.tailPhase) * bw * 0.44;
    const tailCX = tailRootX - fx * tailLength + sx * tailSwing;
    const tailCY = tailRootY - fy * tailLength + sy * tailSwing;
    const tailHalfWidth = bw * TINY_FISH.tailWidthScale;
    const tailColor = palette?.fin;

    if (fish.species === TinyFishSpecies.RosyBitterling) {
      const forkDepth = tailLength * 0.52;
      const tipSpan = tailHalfWidth * 1.35;
      const crotchX = tailRootX - fx * (tailLength - forkDepth) + sx * (tailSwing * 0.45);
      const crotchY = tailRootY - fy * (tailLength - forkDepth) + sy * (tailSwing * 0.45);
      batch.triangleDirect(
        tailRootX, tailRootY,
        tailCX + sx * tipSpan, tailCY + sy * tipSpan,
        crotchX, crotchY,
        tailColor,
      );
      batch.triangleDirect(
        tailRootX, tailRootY,
        crotchX, crotchY,
        tailCX - sx * tipSpan, tailCY - sy * tipSpan,
        tailColor,
      );
    } else {
      const notchX = tailRootX - fx * (tailLength * 0.62) + sx * (tailSwing * 0.44);
      const notchY = tailRootY - fy * (tailLength * 0.62) + sy * (tailSwing * 0.44);
      batch.triangleDirect(
        tailRootX, tailRootY,
        tailCX + sx * tailHalfWidth, tailCY + sy * tailHalfWidth,
        notchX, notchY,
        tailColor,
      );
      batch.triangleDirect(
        tailRootX, tailRootY,
        notchX, notchY,
        tailCX - sx * tailHalfWidth, tailCY - sy * tailHalfWidth,
        tailColor,
      );
    }
  }
}
