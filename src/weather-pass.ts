import * as THREE from "three";
import {
  DEFAULT_WEATHER_PRESET_ID,
  getWeatherPreset,
  type WeatherPreset,
  type WeatherPresetId,
} from "./weather";

const vertexShader = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  precision highp float;

  uniform sampler2D uScene;
  uniform float uTime;
  uniform vec3 uTintBrightness;
  uniform float uContrast;
  uniform float uSaturation;
  uniform float uVignette;
  uniform float uCloudStrength;
  uniform vec3 uLightColor;
  uniform float uLightStrength;
  uniform vec2 uLightDirection;
  varying vec2 vUv;

  void main() {
    vec3 color = texture2D(uScene, vUv).rgb;

    if (uCloudStrength > 0.0001) {
      float cloudWave =
        sin(vUv.x * 5.2 + vUv.y * 2.1 + uTime * 0.035)
        + sin(vUv.x * 2.3 - vUv.y * 4.7 - uTime * 0.022)
        + sin((vUv.x + vUv.y) * 8.1 + uTime * 0.016);
      cloudWave = cloudWave * (1.0 / 6.0) + 0.5;
      color *= 1.0 - uCloudStrength * (0.055 + cloudWave * 0.075);
    }

    color *= uTintBrightness;
    float luminance = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = mix(vec3(luminance), color, uSaturation);
    color = (color - 0.5) * uContrast + 0.5;

    vec2 centered = vUv - 0.5;
    if (uLightStrength > 0.0001) {
      float directionalLight = dot(centered, uLightDirection) + 0.5;
      directionalLight = smoothstep(0.05, 0.95, directionalLight);
      color += uLightColor * (directionalLight * uLightStrength);
    }

    if (uVignette > 0.0001) {
      float edge = smoothstep(0.36, 0.76, length(centered * vec2(1.0, 1.3)));
      color *= 1.0 - edge * uVignette;
    }
    gl_FragColor = vec4(max(color, vec3(0.0)), 1.0);
  }
`;

const scalarProperties = [
  "brightness",
  "contrast",
  "saturation",
  "vignette",
  "cloudStrength",
  "lightStrength",
] as const;

interface WeatherState {
  tint: THREE.Color;
  lightColor: THREE.Color;
  lightDirection: THREE.Vector2;
  brightness: number;
  contrast: number;
  saturation: number;
  vignette: number;
  cloudStrength: number;
  lightStrength: number;
}

function stateFromPreset(preset: WeatherPreset): WeatherState {
  return {
    tint: new THREE.Color().setRGB(...preset.tint),
    lightColor: new THREE.Color().setRGB(...preset.lightColor),
    lightDirection: new THREE.Vector2(...preset.lightDirection),
    brightness: preset.brightness,
    contrast: preset.contrast,
    saturation: preset.saturation,
    vignette: preset.vignette,
    cloudStrength: preset.cloudStrength,
    lightStrength: preset.lightStrength,
  };
}

export class WeatherPass {
  public readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private readonly material: THREE.ShaderMaterial;
  private readonly current = stateFromPreset(
    getWeatherPreset(DEFAULT_WEATHER_PRESET_ID),
  );
  private target = stateFromPreset(getWeatherPreset(DEFAULT_WEATHER_PRESET_ID));
  private readonly tintBrightness = new THREE.Color();
  private readonly normalizedLightDirection = new THREE.Vector2();
  private previousTime = -1;

  public constructor(sceneTexture: THREE.Texture) {
    this.syncDerivedUniforms();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uScene: { value: sceneTexture },
        uTime: { value: 0 },
        uTintBrightness: { value: this.tintBrightness },
        uContrast: { value: this.current.contrast },
        uSaturation: { value: this.current.saturation },
        uVignette: { value: this.current.vignette },
        uCloudStrength: { value: this.current.cloudStrength },
        uLightColor: { value: this.current.lightColor },
        uLightStrength: { value: this.current.lightStrength },
        uLightDirection: { value: this.normalizedLightDirection },
      },
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.mesh.frustumCulled = false;
  }

  private syncDerivedUniforms(): void {
    const b = this.current.brightness;
    this.tintBrightness.setRGB(
      this.current.tint.r * b,
      this.current.tint.g * b,
      this.current.tint.b * b,
    );
    const lx = this.current.lightDirection.x;
    const ly = this.current.lightDirection.y;
    const len = Math.sqrt(lx * lx + ly * ly);
    if (len > 1e-6) {
      this.normalizedLightDirection.set(lx / len, ly / len);
    } else {
      this.normalizedLightDirection.set(0, 0);
    }
  }

  public setPreset(id: WeatherPresetId): void {
    this.target = stateFromPreset(getWeatherPreset(id));
  }

  public update(time: number): void {
    const deltaTime =
      this.previousTime < 0 ? 0 : Math.min(0.1, time - this.previousTime);
    this.previousTime = time;
    const blend = 1 - Math.exp(-deltaTime * 2.25);

    this.current.tint.lerp(this.target.tint, blend);
    this.current.lightColor.lerp(this.target.lightColor, blend);
    this.current.lightDirection.lerp(this.target.lightDirection, blend);
    for (const property of scalarProperties) {
      this.current[property] +=
        (this.target[property] - this.current[property]) * blend;
    }
    this.syncDerivedUniforms();

    const uniforms = this.material.uniforms;
    uniforms.uTime.value = time;
    uniforms.uContrast.value = this.current.contrast;
    uniforms.uSaturation.value = this.current.saturation;
    uniforms.uVignette.value = this.current.vignette;
    uniforms.uCloudStrength.value = this.current.cloudStrength;
    uniforms.uLightStrength.value = this.current.lightStrength;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
