import * as THREE from "three";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "./config";

export interface SurfacePoint {
  x: number;
  y: number;
}

const DEFAULT_COLOR = new THREE.Color(0xffffff);

export class SurfaceGeometryBatch {
  private readonly positions: Float32Array;
  private readonly positionAttribute: THREE.BufferAttribute;
  private readonly colors?: Float32Array;
  private readonly colorAttribute?: THREE.BufferAttribute;
  private cursor = 0;
  private lastCommittedCursor = -1;

  public constructor(
    private readonly geometry: THREE.BufferGeometry,
    capacity: number,
    includeColors = false,
  ) {
    this.positions = new Float32Array(capacity);
    this.positionAttribute = new THREE.BufferAttribute(this.positions, 3);
    this.positionAttribute.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute("position", this.positionAttribute);
    this.geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(CANVAS_WIDTH * 0.5, CANVAS_HEIGHT * 0.5, 0),
      Math.hypot(CANVAS_WIDTH, CANVAS_HEIGHT),
    );

    if (includeColors) {
      this.colors = new Float32Array(capacity);
      this.colorAttribute = new THREE.BufferAttribute(this.colors, 3);
      this.colorAttribute.setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute("color", this.colorAttribute);
    }
  }

  public reset(): void {
    this.cursor = 0;
  }

  public point(point: SurfacePoint, color: THREE.Color = DEFAULT_COLOR): void {
    this.pointDirect(point.x, point.y, color);
  }

  public pointDirect(x: number, y: number, color: THREE.Color = DEFAULT_COLOR): void {
    if (this.cursor + 3 > this.positions.length) return;
    this.positions[this.cursor] = x;
    this.positions[this.cursor + 1] = y;
    this.positions[this.cursor + 2] = 0;
    if (this.colors) {
      this.colors[this.cursor] = color.r;
      this.colors[this.cursor + 1] = color.g;
      this.colors[this.cursor + 2] = color.b;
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

  public circleDirect(
    cx: number,
    cy: number,
    radius: number,
    color: THREE.Color = DEFAULT_COLOR,
    segments = 8,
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

  public triangle(
    a: SurfacePoint,
    b: SurfacePoint,
    c: SurfacePoint,
    color: THREE.Color = DEFAULT_COLOR,
  ): void {
    this.pointDirect(a.x, a.y, color);
    this.pointDirect(b.x, b.y, color);
    this.pointDirect(c.x, c.y, color);
  }

  public line(
    a: SurfacePoint,
    b: SurfacePoint,
    color: THREE.Color = DEFAULT_COLOR,
  ): void {
    this.pointDirect(a.x, a.y, color);
    this.pointDirect(b.x, b.y, color);
  }

  public circle(
    center: SurfacePoint,
    radius: number,
    color: THREE.Color = DEFAULT_COLOR,
    segments = 8,
  ): void {
    this.circleDirect(center.x, center.y, radius, color, segments);
  }

  public commit(): void {
    this.geometry.setDrawRange(0, this.cursor / 3);
    if (this.cursor === 0 && this.lastCommittedCursor === 0) return;
    this.lastCommittedCursor = this.cursor;
    if (this.cursor === 0) return;
    this.positionAttribute.clearUpdateRanges();
    this.positionAttribute.addUpdateRange(0, this.cursor);
    this.positionAttribute.needsUpdate = true;
    if (this.colorAttribute) {
      this.colorAttribute.clearUpdateRanges();
      this.colorAttribute.addUpdateRange(0, this.cursor);
      this.colorAttribute.needsUpdate = true;
    }
  }
}
