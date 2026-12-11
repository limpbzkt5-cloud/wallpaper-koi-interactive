# 🎏 Nagomi Koi Pond — Interactive 3D Live Wallpaper

<div align="center">

![Nagomi Koi Preview](./preview.png)

### Procedural Hydrodynamic Koi Simulation for Wallpaper Engine & Lively Wallpaper

[![Three.js](https://img.shields.io/badge/Three.js-r186-blue.svg)](https://threejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0-blue.svg)](https://www.typescriptlang.org/)
[![Vitest](https://img.shields.io/badge/Vitest-136%2F136%20Passing-brightgreen.svg)]()
[![Wallpaper Engine](https://img.shields.io/badge/Wallpaper%20Engine-Compatible-orange.svg)]()
[![Lively Wallpaper](https://img.shields.io/badge/Lively%20Wallpaper-Compatible-cyan.svg)]()
[![License](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

*A procedural 3D aquatic desktop wallpaper featuring real-time shallow water wave simulation, biomechanical spine kinematics, frosted glassmorphism pond clock, artisanal Funamori wooden boat with bow anchor and Kelvin V-wake hydrodynamics, seasonal petal/leaf/snow drift, floating Tōrō Nagashi paper lanterns, cursor glide wakes, weather-adaptive procedural soundscapes, interactive pond fauna, and 14 mythical koi mutations.*

[Features](#-key-features) • [Installation](#-installation-guide) • [Math & Physics](#-mathematical--computational-model) • [Development](#-development--scripts)

</div>

---

## 🌟 Key Features

### 🌊 Hydrodynamic Shallow Water Waves, Cursor Glide & Seasonal Drift
- **2D Shallow Water Physics & Cursor Glide Wake**: Real-time wave propagation driven by pointer clicks, smooth hover cursor glides (configurable strength), swimming fish motion, raindrops, and boat wakes.
- **Wave-Induced Plant Drift & Lotus Blossom Interaction**: Lotus leaves and duckweed clusters physically bob, rotate, and glide in response to passing ripples; clicking any lotus blossom triggers an elastic petal bloom and golden pollen shimmer.
- **Seasonal Drift (Sakura, Lotus Petals, Momiji, Snow)**: Auto-syncs with device calendar date (or manually selects *Spring Sakura*, *Summer Lotus Petals*, *Autumn Momiji Maple Leaves*, *Winter Snow*, or *Off*) with configurable density (`10–200%`) and wind speed (`0–200%`). Petals and leaves float on the water and physically part around passing ripples and koi.
- **Floating Paper Lanterns (*Tōrō Nagashi*)**: Handcrafted pixel-art cedar & washi paper lanterns with shimmering warm amber water reflections drifting during *Sunset* and *Moonlight* (or *Always On*), configurable count (`1–5`), plus **double-click** on open water (or press `L`) to release a lantern at the cursor.
- **Weather-Adaptive Procedural Soundscape & Interactive SFX**: Synthesizes gentle rain patter and quiet night crickets alongside the ambient river stream, plus toggleable micro-SFX (water plops, pellet splashes, frog croaks, lotus chimes, anchor & lantern bells).

### 🐟 Biomechanical Koi Kinematics & Flocking
- **Cephalocaudal Stiffness Gradient**: Anatomical spine curve modeling cranial rigidity transitioning smoothly to flexible caudal fin oscillations.
- **Vertebral Curvature Safety Clamping**: Strict angular deflection bounds ($\sum |\Delta \theta_i| \le 52.7^\circ$) eliminate unnatural mesh pinching or folding during sharp turns.
- **Autonomous Boids Schooling**: Multi-tier flocking algorithm balancing cohesion, alignment, depth-weighted separation, and obstacle avoidance around frozen ice blocks.
- **Smooth Dispersal Dynamics**: Gentle 5-second post-feeding and post-click dispersal governed by a sinusoidal smoothstep envelope, preventing abrupt directional jumps.

### ⛵ Funamori Pixel Boat, Mini Anchor & Stern Wake
- **Bow-Mounted Mini Anchor**:
  - Handcrafted pixel-art iron anchor mounted at the bow prow with deployable chain links.
  - Interactive drop/haul: clicking the anchor drops it on a chain, decelerating the boat with quadratic fluid resistance to a full stop. Clicking again hauls the anchor up and smoothly resumes cruising orbit.
- **Hydrodynamic Kelvin Stern Wake**:
  - Physically grounded Funamori Kelvin V-wake ($\approx 19.47^\circ$ crest highlight + subtle trough shadow) anchored smoothly along the hull waterline with UV-mapped organic procedural noise and FPS-independent exponential foam drag.
- **Audio-Reactive Gramophone**:
  - Brass trumpet horn and spinning vinyl record synchronized with audio tempo and frequency spectrum.
  - Interactive click on the gramophone toggles audio playback with smooth volume ramps.
- **Direct Pond & Proximity Feeding**:
  - Click the stern feeder compartment, **right-click** anywhere on open water, or **press-and-hold** on open water (or press `B`) to drop floating pellets that drift on the surface; koi swim over and gulp them with radial ripples.
- **Fluid Drag & Return**: Click-and-drag the boat across the surface with realistic fluid inertia; upon release, it gently glides back to its cruising orbit.

### 🐸 Pond Fauna Ecosystem & Interactive Wildlife
- **Handcrafted Japanese Tree Frog (*Amagaeru*)**: Detailed 32×32 pixel-art frog with idle blinking, gentle breathing, animated breaststroke kicks, and reliable on-screen lily pad perching (never clipping flowers or idling off-edge). Click directly on the frog for a playful hop & croak, or disturb nearby water to make it dive.
- **Cross-Bundle Swimming Migration**: Smoothly dives into the water, steers tangentially around intermediate lily pads with zero stalling, and hops onto a visible pad across the pond.
- **Tongue Strike Predation**: Tracks nearby dragonflies and fires a rapid tapered pink tongue strike, swallowing prey with a puffed-cheek gulp animation.
- **Soft Radial Bioluminescent Fireflies (8 Fireflies)**: Custom GLSL multi-layered radial glow orbs with asymmetric luciferase flash envelopes, smooth inward-guided meandering flight, and shimmering reflections on moonlit water.

### 🕒 Frosted Glassmorphism Pond Clock
- **Refractive Optics**: Custom GLSL shader with surface normal bevels, Blinn-Phong specular rim reflection, internal caustics, and subtle fluid undulation.
- **Display Modes**:
  - `Submerged`: Positioned underwater beneath swimming fish paths; koi swim across the clock face while caustics play through the glass.
  - `Floating`: Surface HUD resting gently on the water with organic wave buoyancy.
  - `Off`: Completely detaches the clock mesh with **zero draw calls**.
- **Tick Micro-Ripples**: Emits subtle radial Gaussian wave pulses on every second transition.

### 🧬 14 Metamorphic Koi Mutations & Streamlined Settings
- **14 Mythical Varieties**: Abyssal, Astraeus, Serene, Umbra, Aurora, Midas, Frozen, Electric, Nuclear, Mythical, Rainbow Cluster, Ishmael, Crimson, and Bunny (with strict $O(1)$ immutable base dimensions preventing runaway size inflation).
- **Individual Mutation Checkboxes (Default Off for Custom Diversity)**:
  - Every one of the 14 mythical mutations features its own dedicated checkbox toggle.
  - All mutation toggles default to **Off**, allowing the pond to display serene, natural Nishikigoi out-of-the-box while giving you complete creative freedom to enable any combination of mythical variants (*Abyssal*, *Astraeus*, *Serene*, *Umbra*, *Aurora*, *Midas*, *Frozen*, *Electric*, *Nuclear*, *Mythical*, *Rainbow Cluster*, *Ishmael*, *Crimson*, *Bunny*).
- **Dedicated Weather Control Modes**:
  - **Manual Preset**: Select any of the 7 hand-tuned atmospheric presets (*Sunny*, *Sunset*, *Moonlight*, *Rain*, *Overcast*, *Mist*, *Deep Clear*).
  - **Sync with Device Time**: Automatically maps local PC clock to pond illumination (gentle morning mist at dawn, radiant sunny/deep clear at midday, warm sunset at dusk, deep moonlight with glowing fireflies at night).
  - **Cycle Automatically**: Continuously and smoothly transitions across the weather presets on a periodic timer.

### ⚡ Performance & Adaptive Screen Aspect Ratio
- **Full Viewport Display**: Automatically adapts to any monitor ratio (16:9, 16:10, 21:9 ultrawide, 3:2, 4:3) with 100% full-screen coverage and zero letterbox/pillarbox black bars.
- **0% GPU Background Suspension**: Automatically pauses rendering when full-screen applications or 3D games are active, preserving 100% of GPU resources.
- **Frame Rate Limiter**: Native (Uncapped), 60 FPS, 45 FPS, and 30 FPS options to optimize laptop battery life.

---

## 🚀 Installation Guide

Nagomi Koi Pond is designed to run seamlessly across **Lively Wallpaper**, **Wallpaper Engine**, and **Web Browsers**. Choose your platform below:

---

### Option 1: Lively Wallpaper (Free & Open Source)

Lively Wallpaper supports importing the interactive pond either directly via **`index.html`** (or dragging the folder) or via the bundled **`.livelypack`**. Both methods grant you full access to all customizable pond, weather, seasonal, lantern, audio, and mutation controls.

#### Method A: Direct `index.html` Import (Most Popular & Recommended for ZIP Downloads)
If you downloaded the repository as a ZIP from GitHub (**Code ➔ Download ZIP**) or cloned the repo:
1. **Extract the ZIP** to a permanent folder on your PC (e.g. `Documents\NagomiKoi` or your preferred wallpaper directory).
2. Open **Lively Wallpaper**.
3. Click the **Add Wallpaper (+)** button in the upper-right corner.
4. Under the **"Choose a file"** section, click **Browse** (or simply drag the extracted folder / `index.html` file directly into the Lively window).
5. Select the **`index.html`** file inside the folder:
   - *If using the default release (`main` branch)*: Select `index.html` in the root directory.
   - *If building from source (`source` branch)*: Run `npm run build` first, then select `dist/index.html`.
6. Lively will automatically read `LivelyInfo.json`, showing the wallpaper title, author, and preview thumbnail. Click **OK**.
7. **Customizing Settings**: Right-click the Nagomi Koi wallpaper tile in Lively ➔ select **Customise Wallpaper** (gear icon) to adjust lighting presets, fish counts, clock styles, and individual koi mutations.

#### Method B: Drag & Drop `.livelypack` (1-Click Install)
1. Download [`NagomiKoi.livelypack`](./NagomiKoi.livelypack) from the repository root.
2. Open **Lively Wallpaper**.
3. Drag and drop `NagomiKoi.livelypack` into the Lively window.
4. Click **OK** to apply as your active desktop wallpaper.

#### Method C: Developer / Automatic 1-Click Sync
If you are developing locally with Node.js installed:
- Double-click [`Sync-Lively-Wallpaper.bat`](./Sync-Lively-Wallpaper.bat) or run:
  ```bash
  npm run sync:lively
  ```
- The cross-machine script compiles the latest code, links it directly into your local Lively Wallpaper library directory, and updates `NagomiKoi.livelypack`.

---

### Option 2: Wallpaper Engine (Steam)

#### Method A: 1-Click Automatic Sync (Recommended)
1. Double-click [`Sync-Wallpaper-Engine.bat`](./Sync-Wallpaper-Engine.bat) or run:
   ```bash
   npm run sync:we
   ```
2. The dynamic sync script automatically locates your Steam and Wallpaper Engine installation (supporting drives `C:`, `D:`, `E:`), copies the production build into `projects/myprojects/nagomi_koi`, and signals Wallpaper Engine to reload.
3. Open Wallpaper Engine and select **Interactive Koi Pond**.

#### Method B: Manual File Copy
1. Run `npm run build` (or use the pre-built files from the `main` branch).
2. Copy the contents of the `dist/` folder (including `index.html`, `project.json`, `assets/`, `audio/`) into:
   ```text
   <Your_Steam_Path>\steamapps\common\wallpaper_engine\projects\myprojects\nagomi_koi\
   ```
3. Open Wallpaper Engine ➔ your custom wallpaper will appear in the installed list.

#### Method C: Open from File in Wallpaper Engine
1. In Wallpaper Engine, click **Open Wallpaper** (bottom left) ➔ **Open from file**.
2. Browse to and select `project.json` or `index.html` from the pre-built directory.

---

### Option 3: Synchronize Both Platforms Simultaneously
If you have both Wallpaper Engine and Lively Wallpaper installed:
```bash
npm run sync:all
```
*(Or double-click [`Sync-All-Wallpapers.bat`](./Sync-All-Wallpapers.bat))*

---

### Option 4: Web Browser & Cloud Hosting (Vercel / GitHub Pages)
You can also run Nagomi Koi Pond directly as a standalone web application without installing any wallpaper engine:
- **Local Browser**: Run `npm run dev` and open `http://localhost:5173`.
- **Deploy to Vercel**: Connect your GitHub repository to [Vercel](https://vercel.com) with Framework Preset `Vite`, Build Command `npm run build`, and Output Directory `dist`. You'll get a public live URL accessible from any desktop, phone, or tablet!

---

### 🎛️ Customizing Settings in Lively & Wallpaper Engine
Settings are cleanly organized with automatic conditional hiding in Wallpaper Engine and matching controls in Lively Wallpaper:
- **Weather & Atmosphere**:
  - `Weather Mode`: Choose *Manual Preset*, *Sync with Device Time*, or *Cycle Automatically*.
  - `Weather Preset`: Select specific mood (*Sunny*, *Sunset*, *Moonlight*, *Rain*, *Overcast*, *Mist*, *Deep Clear*) when in Manual mode.
  - `Rain Ripples`: Toggle dynamic rain droplets and ripples.
- **Seasonal Drift & Lanterns**:
  - `Seasonal Drift`: *Auto (Device Date)*, *Spring (Sakura)*, *Summer (Lotus Petals)*, *Autumn (Momiji)*, *Winter (Snow)*, or *Off*, with `Seasonal Drift Density (%)` (`10–200%`) and `Seasonal Wind Speed (%)` (`0–200%`).
  - `Floating Paper Lanterns`: *Auto (Sunset & Moonlight)*, *Always On*, or *Off*, with `Floating Lantern Count` (`1–5`).
- **Interactivity & Audio**:
  - `Cursor Glide Wake` & `Cursor Glide Wake Strength (%)` (`20–200%`).
  - `Ambient River Audio` & separate `Interactive Sound Effects` toggle.
- **Clock HUD & Boat**: Display mode (*Submerged* / *Floating* / *Off*), 12h/24h format, seconds counter, opacity; wooden boat scale & cruising speed.
- **Fauna & Mutations (All Default Off)**: Koi population (1–48), rare visitor frequency, metamorphosis rate, and 14 individual mutation checkboxes.
- **Performance**: Frame rate limiter (Native, 60, 45, 30 FPS).

### 🖱️ Interactive Controls & Hotkeys
| Input | Pond Action |
| :--- | :--- |
| **Hover / Move Cursor** | Creates subtle **Cursor Glide Wake** ripples; slow glides attract curious koi, fast swipes scatter tiny fish |
| **Left Click (Open Water)** | Emits water ripple rings, calls nearby koi, and plays a soft water plop SFX |
| **Right Click** or **Hold (~0.4s)** | Drops floating koi food pellets directly at the cursor position |
| **Double Click** or **`L`** | Releases a glowing *Tōrō Nagashi* floating paper lantern at the cursor |
| **Click Frog** | Triggers a playful lily-pad hop & soft tree-frog croak |
| **Click Lotus Blossom** | Elastic petal bloom shimmer + golden pollen burst + pentatonic chime |
| **Click / Drag Wooden Boat** | Bow: drop/haul anchor • Mid-deck: toggle music • Stern: drop food • Drag: glide boat across pond |
| **`Space` / `B` / `C` / `R`** | `Space`: scatter koi • `B`: feed from boat • `C`: cycle clock style • `R`: reset pond |

---

## 📐 Mathematical & Computational Model

### 1. 2D Shallow Water Wave Propagation (FDTD)
Surface elevation $h(x, y, t)$ is modeled using finite-difference time-domain discretization of the 2D acoustic-gravity wave equation with viscous damping $\gamma$:

$$
\frac{\partial^2 h}{\partial t^2} = c^2 \nabla^2 h - \gamma \frac{\partial h}{\partial t} = c^2 \left(\frac{\partial^2 h}{\partial x^2} + \frac{\partial^2 h}{\partial y^2}\right) - \gamma \frac{\partial h}{\partial t}
$$

Discretized over a spatial grid $\Delta x = \Delta y = 1$ with timestep $\Delta t$:

$$
h^{t+\Delta t}_{i,j} = (2 - \gamma\Delta t) h^t_{i,j} - (1 - \gamma\Delta t) h^{t-\Delta t}_{i,j} + c^2 \Delta t^2 \left(h^t_{i+1,j} + h^t_{i-1,j} + h^t_{i,j+1} + h^t_{i,j-1} - 4h^t_{i,j}\right)
$$

Numerical stability is unconditionally guaranteed under the Courant-Friedrichs-Lewy (CFL) condition:

$$
c \frac{\Delta t}{\Delta x} \le \frac{1}{\sqrt{2}}
$$

### 2. Biomechanical Spline Kinematics & Curvature Safety
Each koi body is represented by $N = 10$ linked vertebral nodes with segment lengths $\ell_i$. Node $i$ follows preceding node $i-1$ subject to a cephalocaudal stiffness gradient:

$$
\mathbf{p}_i = \mathbf{p}_{i-1} - \ell_i \begin{bmatrix} \cos \theta_i \\ \sin \theta_i \end{bmatrix}
$$

Total body bending curvature is bounded by an anatomical deflection threshold $\theta_{\max}$:

$$
\sum_{i=1}^{N-1} |\theta_i - \theta_{i-1}| \le \theta_{\max} = 52.7^\circ
$$

preventing self-intersection and unnatural mesh folding during high-speed swimming maneuvers.

### 3. Autonomous Schooling & Sinusoidal Dispersal Envelope
Fish steering velocity integrates cohesion, alignment, depth-weighted separation, and obstacle deflection:

$$
\mathbf{F}_{\text{steer}} = w_{\text{sep}} \mathbf{F}_{\text{sep}} + w_{\text{align}} \mathbf{F}_{\text{align}} + w_{\text{coh}} \mathbf{F}_{\text{coh}} + \mathbf{F}_{\text{radial}}
$$

Following feeding completion or interaction, cluster dispersal is modulated by a smooth sinusoidal envelope over duration $T = 6.0\,\text{s}$:

$$
I_{\text{scatter}}(\tau) = I_{\text{peak}} \sin(\pi \tau), \quad \tau = \text{clamp}\left(1 - \frac{t_{\text{remaining}}}{T}, 0, 1\right)
$$

Because $I_{\text{scatter}}(0) = I_{\text{scatter}}(1) = 0$ with $\mathcal{C}^1$ continuity, fish disperse across the pond with zero abrupt heading or velocity discontinuities.

### 4. Funamori Kelvin Wake & Anchor Deceleration Physics
As the wooden boat glides with planar velocity $\mathbf{v}(t)$, trailing wake crests expand along the classical Kelvin wave half-angle $\alpha_K = \arcsin(1/3) \approx 19.47^\circ$ with FPS-independent exponential fluid drag $e^{-k\,\Delta t}$ on trailing foam particles:

$$
W(\xi) = \left(W_0 + W_{\text{diff}} \xi^{0.5}\right)(1 - 0.22\xi) \cdot s, \quad \xi = \frac{t_{\text{age}}}{\tau_{\text{trail}}} \in [0, 1]
$$

When the mini anchor is deployed, boat deceleration follows quadratic hydrodynamic fluid resistance:

$$
\frac{d v}{d t} = -\left(k_1 v + k_2 v^2\right)
$$

bringing the boat smoothly to a complete rest with zero jitter.

### 5. Frog Parabolic Jump Kinematics & Swimming Migration
Jump trajectories between lily pads follow a parameterized 3D parabolic arc with normalized progress $p = t / t_{\text{jump}} \in [0, 1]$:

$$
\mathbf{x}(p) = (1 - p)\mathbf{x}_{\text{start}} + p\mathbf{x}_{\text{target}}, \quad z(p) = 4 h_{\max} \cdot p(1 - p)
$$

During cross-bundle swimming migration, forward propulsion follows breaststroke pulsation:

$$
v_{\text{swim}}(\phi) = v_{\text{base}} + v_{\text{stroke}} \sin^2(\pi \phi), \quad \phi = (t \cdot \nu_{\text{stroke}}) \bmod 1.0
$$

### 6. Nocturnal Firefly Bioluminescent Dynamics
Each firefly $i \in \{1, \dots, 8\}$ drifts along smooth multi-harmonic curves bounded by soft inward restoring acceleration (preventing edge trapping), paired with an asymmetric luciferase flash envelope $F(u)$ (crisp smoothstep rise followed by lingering exponential decay $e^{-3.1 t}$). Multi-band Gaussian radial GLSL shaders ($e^{-26 r^2}$ ivory-gold core + $e^{-5.6 r^2}$ inner halo + soft edge-tapered bloom) plus shimmering water reflections render with additive blending $\left(\mathbf{C}_{\text{dst}} \gets \mathbf{C}_{\text{dst}} + \mathbf{C}_{\text{src}} \cdot \alpha\right)$ over moonlit water.

### 7. Frosted Glass Normals & Specular Rim Optics
Surface normal vectors $\mathbf{n}_{\text{bevel}}$ are extracted via central difference gradient on font texture alpha channel $\alpha(x, y)$:

$$
\mathbf{n}_{\text{bevel}} = \frac{1}{2} \begin{bmatrix} \alpha(x+1, y) - \alpha(x-1, y) \\ \alpha(x, y+1) - \alpha(x, y-1) \end{bmatrix}
$$

Specular rim gleam along curved glass bevel contours is evaluated via Blinn-Phong reflectance:

$$
I_{\text{rim}} = \max\left(0, \mathbf{n}_{\text{bevel}} \cdot (-\mathbf{L})\right)^{2.5} \times \text{smoothstep}\left(0.10, 0.50, \|\mathbf{n}_{\text{bevel}}\|\right)
$$

### 8. Adaptive Viewport & Isotropic Resolution Scaling
For any monitor resolution $W_{\text{screen}} \times H_{\text{screen}}$ with aspect ratio $A = W_{\text{screen}} / H_{\text{screen}}$, the pixel-art simulation canvas dynamically sizes as:

$$
W_{\text{render}} = \begin{cases}
\text{round}(H_{\text{base}} \cdot A) & \text{if } A \ge 1.0 \text{ (Landscape)} \\
H_{\text{base}} & \text{if } A < 1.0 \text{ (Portrait)}
\end{cases}
$$

The resulting display scale factors satisfy:

$$
S_x = \frac{W_{\text{screen}}}{W_{\text{render}}} = \frac{H_{\text{screen}}}{H_{\text{render}}} = S_y
$$

ensuring perfectly isotropic square pixels and complete full-screen coverage with **zero black bars** across all display standards (16:9, 16:10, 21:9 ultrawide, 3:2, 4:3).

---

## 🛠️ Development & Scripts

```bash
# Install dependencies
npm install

# Start local development server with Vite HMR
npm run dev

# Run full Vitest test suite (136 tests)
npm run test

# Compile TypeScript and build production bundle
npm run build

# Synchronize directly to Wallpaper Engine
npm run sync:we

# Synchronize directly to Lively Wallpaper & build .livelypack
npm run sync:lively

# Synchronize both platforms simultaneously
npm run sync:all
```

---

## 📜 License
MIT License. Created with passion for procedural computer graphics and aquatic simulation.
