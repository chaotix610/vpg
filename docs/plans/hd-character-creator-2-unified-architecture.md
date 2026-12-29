# HD Character Creator 2 — Unified Base Mesh & Modular Parts Plan

> **Status:** Draft for user approval (no code or asset changes started yet)  
> **Target Quality Bar:** SvR 2010 roster GLB fidelity (~1,500–2,500 tris, clean anatomical silhouettes, crisp proportions, zero body holes, zero deformed heads, zero missing scalp/crown)

---

## 1. Core Product Goals

1. **Original-GLB Visual Quality:** Every assembled wrestler (e.g., Jeff Hardy, Undertaker, Hornswoggle, Eve) must look solid, cleanly proportioned, and recognizable — matching the visual standard of the original SvR 2010 GLB models, with **zero** holes in bodies, **zero** lumpy/deformed heads, and **zero** missing tops/backs of heads.
2. **Strictly ONE Roster Entry Per Character (Newest Only):**
   - Each character appears **once** (their newest version only — e.g., one Undertaker, one Jeff Hardy, one John Cena, one Triple H).
   - Remove the `"2 ATTIRES" / "3 ATTIRES"` multi-version switcher completely from both the roster list and character options screen.
   - Older versions (2008 / 2009) are **never** kept as alternate character bodies or skin textures. Only their **individual clothing items** (pants, shirts, singlets, trunks, tights, boots, pads, wristbands, gloves) are harvested as standalone clothing items usable by *any* wrestler.
3. **True Mix-and-Match Modular Architecture:**
   - **Any face / head shape / hairstyle / bald head** works seamlessly on **any body build** with a **0.0 mm welded neck seam** and complete round skull.
   - **Zero hair or facial hair on face/head textures:** Head hair, bangs, sideburns, buzzcuts, and facial hair (beards, goatees, mustaches, stubble) are completely removed from every face/head texture and separated into their own standalone layers/items.
   - **Tattoos separated into Tattoo layers:** Wrestler tattoos (e.g., Undertaker's arm sleeves & neck tattoo, Jeff Hardy's arm/back tattoos) are extracted into standalone transparent PNG layers on the Unified Body UV — removable/swappable in the **Tattoo** category while every character's base body skin stays clean and skin-tone-changeable.
   - **Clothing split cleanly into Texture Layers vs 3D Meshes (Zero Triangle-Culling Hacks):**
     - *Skin-tight garments* (singlets, trunks, tights, t-shirts/tanks, arm sleeves, wrist tape, knee/elbow pads) -> transparent **body-UV texture layers** (mathematically impossible to clip or create holes on any body shape).
     - *Bulky / sculpted 3D garments* (baggy cargo pants, jorts, boots, gloves, jackets, belts, hats, necklaces, 3D hair) -> standalone **clothing-only 3D meshes** (zero skin meshes, zero skin textures) fitted cleanly to the unified base mesh so they deform in lockstep with any body/head morph and the VPG Rig 2.0 idle animation.

---

## 2. Technical Architecture

### 2.1 Step 0 — Clean Baseline Reset
- Revert commit `cc4a81a0` (removing the forced `10_mm_H` low-poly head override, the body-hole triangle culler, the conehead crown hacks, and the automated Python raycast face textures).
- Keep all verified good work from `a0c37254` and earlier:
  - 71-bone Male / 73-bone Female VPG Rig 2.0 with 5-finger hands
  - Idle animation playback
  - VirtualController D-Pad, A, B, L/R, Z, C-button, and gamepad bindings
  - Original Character Creator layout & 17 Appearance categories
  - Combined Body-only Skin Colour + independent Eye Colour
  - `Creator Parts 2` settings page (`data/creator2/parts-catalog.json`)
- Remove the multi-year `"2 ATTIRES" / "3 ATTIRES"` switcher and `roster-outfit` whole-body overlays from the UI & catalog.

### 2.2 Unified Base Body & Bald Head (Built in Blender)
- **Source & Fidelity:** Authored in Blender from real SvR 2010 roster mesh proportions and polygon density (~1,500–2,500 tris), cleaned up to be 100% symmetrical, smooth, and watertight:
  - **Unified Base Body** (`public/assets/characters/creator2/unified/base_body.glb`):
    - Watertight anatomical body mesh with 5 individually skinned fingers per hand (VPG Rig 2.0).
    - Clean, non-overlapping **512×512 body UV map** (front torso, back torso, arms, legs, feet) shared across every male and female build.
    - Clean **Female Base Morph** sculpted from SvR 2010 female roster GLBs (`2010_Eve`, `2010_KellyKelly`, `2010_Stephanie`) sharing the **exact same vertex topology & UV map**, paired with the 73-bone female rig (`breast_l` / `breast_r`).
  - **Unified Base Bald Head** (`public/assets/characters/creator2/unified/base_head.glb`):
    - Complete, smooth, round, watertight **bald** skull (front face, eyelids, nose, lips, ears, forehead, crown, back of head, nape, neck).
    - **Exact shared neck collar ring** matching `base_body.glb` vertex-for-vertex (**0.0 mm seam gap** on every head/body combination without runtime collar hacks).
    - **Separate 3D Eyeball (`eyes`) and Teeth (`teeth`) submeshes** inside modeled sockets so Skin Colour never tints sclera/irises/teeth and Eye Colour cleanly tints irises only.
    - Clean, generous, symmetrical **512×512 head UV map** with predictable regions for face, forehead, bald scalp, ears, and neck.

### 2.3 Blender-Fitted Per-Wrestler Morph Targets (Zero Runtime Distortion Hacks)
- For each wrestler, we load their original newest GLB in Blender alongside the Unified Base Body & Head:
  - **Head Shape Morph (`morphs/head/<id>.bin` / JSON delta):** Shrinkwrap + landmark-locked sculpt fitting `base_head` cleanly to the wrestler's real 3D face/jaw/brow/nose/cranium proportions (while keeping the neck collar ring locked to 0.0 mm and preserving a smooth round cranium).
  - **Body Shape Morph (`morphs/body/<id>.bin` / JSON delta):** Fit `base_body` cleanly to the wrestler's real 3D stature, shoulder/chest/waist/hip/limb proportions, and height scale (so Hornswoggle has his authentic stature and proportions, Undertaker has his tall broad frame, Jeff Hardy has his lean athletic frame, Eve has her feminine build).
- At runtime, applying or blending any body build or head shape is pure deterministic morph interpolation (`basePos + delta * amount`) — zero vertex spikes, zero coneheads, zero holes.

### 2.4 Clean Face Textures + Separated Facial Hair, Hairlines & Tattoos
- **Face Baking (Blender Cycles / Selected-to-Active):** Bake each wrestler's original GLB face texture cleanly onto the fitted `base_head` 512×512 UV map (crisp likeness, zero raycast polygon tears).
- **Hair & Facial-Hair Removal (`faces/<id>.png`):** Remove **all** head hair, bangs, sideburns, buzzcuts, beards, goatees, and mustaches from the baked face texture (using Nano Banana / `image-generator` cleanup + seamless skin matching), leaving a 100% clean, hairless, facial-hair-free face/head texture with natural skin grain across the entire bald skull.
- **Separated Facial Hair (`facial_hair/<id>.png`):** Extract the removed beard/goatee/mustache/sideburns into a standalone transparent 512×512 PNG in Unified Head UV space (selectable under **Facial Hair**, toggleable to `NONE`, tintable with Facial Hair Colour, usable on any character).
- **Separated Hairline / Buzzcut (`hairlines/<id>.png`):** Only when a character has a painted buzzcut or shaved hairline, extract it as a standalone transparent PNG that is **never** shown when Bald.
- **Separated Tattoos (`tattoos/<id>_<region>.png`):** Bake each wrestler's original torso/arm/neck/leg tattoos cleanly onto the Unified Body 512×512 UV and extract them as standalone transparent PNGs (selectable/removable in the **Tattoo** category; default equipped on that wrestler's preset while keeping their underlying base skin 100% clean and tintable).

### 2.5 Individual Clothing Items (2010 + Harvested 2009 / 2008 Garments)
- **Skin-Tight Garments (Body-UV Texture Layers):**
  - Baked cleanly in Blender from original 2010/2009/2008 clothing regions onto the Unified Body 512×512 UV as transparent clothing-only PNGs (ZERO skin pixels):
    - Singlets, tights, trunks, shirts/tank tops, arm sleeves, wrist tape/wristbands, elbow pads, knee pads.
  - Registered as named items in their proper Appearance categories (`ring_attire`, `upper_body`, `wristband`, `elbow_pad`, `knee_pad`, `gloves`) and editable in **Creator Parts 2**.
- **3D Sculpted Garments (Standalone Clothing-Only Meshes):**
  - Extracted cleanly in Blender from original 2010/2009/2008 GLBs (deleting all skin primitives/faces — zero skin meshes, zero skin textures):
    - Baggy pants (e.g., Jeff Hardy's cargo pants), jorts, boots, gloves, jackets, belts, hats (e.g., Hornswoggle's hat), necklaces/accessories, and 3D hairstyles.
  - Fitted cleanly to `base_body` / `base_head` in Blender with VPG Rig 2.0 weights AND nearest-surface morph-delta binding transferred from the unified base mesh, so every 3D garment moves cleanly with any body build, head shape, and idle animation — **zero body triangle culling and zero holes**.

---

## 3. Phased Rollout & Approval Checkpoints

### Phase 0 — Baseline Reset
- Revert `cc4a81a0`.
- Remove `"2 ATTIRES" / "3 ATTIRES"` multi-version UI & whole-body alternate-attire logic.

### Phase 1 — Unified Base Meshes (**Checkpoint 1 — User Visual Sign-Off**)
- Build `base_body.glb` (Male + Female morph, VPG Rig 2.0, 5-finger hands, 512×512 UV) and `base_head.glb` (round watertight bald head, separate eyes & teeth, 0.0 mm welded neck collar, 512×512 UV) in Blender.
- **STOP for User Approval:** Present Textured + Clay screenshots (front, side, back, face close-up, male + female builds, bald + sample hair) before building any wrestler assets.

### Phase 2 — 4-Wrestler Pilot (**Checkpoint 2 — User Visual Sign-Off**)
Prove the entire end-to-end pipeline on 4 deliberately diverse stress-test wrestlers:
1. **Jeff Hardy** (2010 + harvested 2009/2008 clothing): Lean male build, baggy cargo pants (3D), boots (3D), arm sleeves/wristbands, long 3D hair, clean hairless face, separated arm/back tattoos.
2. **Undertaker** (2010 + harvested 2009/2008 clothing): Tall heavy male build, sculpted head shape, clean hairless face, separated goatee/mustache texture, separated arm/neck tattoos, long 3D hair + bald check, 2010/2009/2008 singlets & tights (body-UV layers) + boots/gloves/elbow pads (3D/layers) — **zero** 2008/2009 skin.
3. **Hornswoggle** (2010): Extreme stature & head-to-body ratio test, complete round bald head, separated 3D hair, separated leprechaun hat (Hat/Headgear category), individual clothing items.
4. **Eve** (2010): Female body (73-bone rig with breast bones), feminine head shape with complete round bald skull (fixing her original back-of-head gap), clean hairless face with zero painted bangs, separated 3D hair, individual clothing items.

- **STOP for User Approval:** Visually inspect all 4 pilot wrestlers inside HD Character Creator 2 (default looks side-by-side with original GLBs, bald, clean-shaven, tattoo toggle, cross-wrestler clothing swaps including harvested 2008/2009 garments, cross-gender head/body checks, Textured + Clay views).

### Phase 3 — Scale-Out to Remaining 58 Wrestlers
- Only after Checkpoint 2 is approved, scale the proven Blender + texture-cleanup + manifest pipeline across the remaining 58 unique characters (newest version only) and harvest unique 2008/2009 clothing items into standalone parts.
- Update `data/creator2/parts-catalog.json` so every item is cleanly named and organizable in **Creator Parts 2**.
- Full verification (`npm run typecheck`, `npm run validate:data`, `npm test`, Vite bundle check with `copyPublicDir: false`, Playwright visual verification).

---

## 4. Proposed Multi-Agent Coordination Plan

> **Important constraint:** Blender MCP on port `9876` hosts a **single shared Blender session**, so **only one agent may control Blender at a time** to avoid scene collisions. All non-Blender workstreams run in parallel.

| Role | Agent | Responsibilities | Parallelism |
| --- | --- | --- | --- |
| **Coordinator & Primary Blender 3D Pipeline** | **Antigravity / Gemini** (this session) | Owns git reset (`cc4a81a0`), overall coordination, checkpoint sign-offs, and **Blender MCP (`port 9876`)**: building `base_body.glb` & `base_head.glb`, fitting the 4 pilot wrestlers' body/head morphs, baking face/clothing/tattoo textures onto unified UVs, and extracting standalone 3D hair, hats, and bulky 3D clothing meshes. | Serial owner of Blender MCP (`port 9876`) |
| **Face / Hair / Facial-Hair / Tattoo Texture Cleanup** | **Nano Banana (`image-generator` subagents)** | Runs in parallel per character to cleanly remove head hair, bangs, sideburns, and facial hair from Blender-baked 512×512 face textures while preserving facial likeness and natural skin grain; paired with clean alpha extraction for `facial_hair/`, `hairlines/`, and `tattoos/`. | Parallel (4 at once for pilot; batched during scale-out) |
| **TypeScript Engine, Stage & UI Refactor** | **Claude** (Orca worker in isolated worktree) | Works in parallel with Phase 1 Blender authoring: removes `"2/3 ATTIRES"` UI & old overlay/culling hacks, implements the clean vertex-delta morph loader (`base + delta * amount`), unified 512×512 body/head/tattoo/facial-hair/clothing texture layer compositor, standalone 3D garment weight/morph-binding loader, and updates `Creator Parts 2` & JSON schemas. Can also take sequential Blender batches in Phase 3 if helpful (never concurrently with Gemini on port 9876). | Parallel with Blender work in Phases 1–2 |
| **Independent QA, Geometry Audits & Playwright Visual Verification** | **ChatGPT / Codex** (Orca worker — no Blender needed) | Uses **`sculta` (`npx -y sculta-3d`)** and its sibling **`hullyeah`** (pure-Rust/WASM, zero Blender needed) as a strict automated mesh gate on every exported `.glb` (checking `WT=ok`, `NM=0`, `B=0`, `floating_parts`, `cross_intersections`, bilateral symmetry, and generating instant studio-clay diagnostic PNGs), writes & runs unit/rig/schema tests (0.0 mm neck seam, 5-finger bone balance, zero skin meshes/textures in clothing items), runs `typecheck` / `validate:data` / `vitest` / Vite bundle checks, and runs Playwright multi-angle Textured + Clay verification before Checkpoints 1 & 2. | Parallel with implementation; gates Checkpoints 1 & 2 |

### Tool Split: Blender MCP vs. Headless Blender (`/opt/blender/blender`) vs. Sculta / Hullyeah

- **Interactive Blender MCP (`port 9876`, live GUI)** — best for **Phase 1 & Phase 2 creative authoring and visual iteration** (single owner at a time):
  - Crafting and visually inspecting `base_body.glb` & `base_head.glb` (anatomy, edge loops, 0.0 mm neck seam, eye sockets, 512×512 UV layout, VPG Rig 2.0 weights) with live viewport feedback and `look()` multi-angle checks.
  - Iterating on the **4 pilot wrestlers** (Jeff Hardy, Undertaker, Hornswoggle, Eve) side-by-side against their original GLBs and debugging any tricky one-off character (e.g., Hornswoggle's hat/hair or masked characters).
- **Headless Blender (`/opt/blender/blender --background --python scripts/blender/...`)** — best for **repeatable, isolated, parallel batch pipelines (Phase 2 exports & Phase 3 58-wrestler scale-out)**:
  - Runs from a clean, deterministic state (`--factory-startup` + locked `unified_base.blend`) with zero leftover scene clutter and without touching your open Blender GUI session.
  - **Usable by ALL agents (Gemini, Claude, AND ChatGPT/Codex)** and **parallelizable across multiple processes** — turning Phase 3 (58 wrestlers' morph fitting, Cycles Selected-to-Active 512×512 texture baking, and 3D garment/hair extraction) from slow serial MCP calls into fast, reproducible, version-controlled scripts under `scripts/blender/`.
- **Sculta (`npx -y sculta-3d`) & Hullyeah** — best for **instant, zero-Blender automated geometry QA, linting, fast clay inspection, and hard-surface props**:
  - Audits every exported `.glb` in milliseconds for holes (`B > 0`), non-manifold edges (`NM > 0`), floating scraps, self-intersections, and bilateral symmetry.
  - Generates instant headless studio-clay PNGs alongside Playwright renders before Checkpoints 1 & 2, and can author clean rigid accessories/props (belts, glasses, weapons/props) if needed later.
