# Single-player Menus Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Single player becomes three full-screen carousels (mode → map → car), then starts the chosen match, adding bots for every mode except Free Roam.

**Architecture:** A generic `openPicker` carousel (header, left info column, centre stage, thumbnail strip, key-hint footer) drives all three screens. The mode and map screens put a GPT image on the stage. The car screen reuses the existing `gallery.ts` turntable, moved onto the picker. The start uses only the existing host messages, in an order worked out by the pure function `soloPlan()`.

**Tech Stack:** TypeScript, Vite, three.js, zod, vitest, Playwright, `codex` CLI image generation.

**Spec:** `docs/superpowers/specs/2026-12-15-single-player-menus-design.md`

## Global Constraints
- No server changes. No new message types.
- Multiplayer flow and host lobby unchanged (except that the lobby's "Change car" also gets the new car screen, since it shares `openGallery`).
- Layout from the reference only. No Wreckfest names, logos or colours; use the game's existing `style.css` palette and fonts.
- Bots for non-Free-Roam modes: **5**. Free Roam: **0**.
- Maps with `bots: false` are hidden for every mode except Free Roam.
- Art: `content/graphics/menu/modes/<modeId>.webp` and `content/graphics/menu/maps/<mapId>.webp`, about 1280×720, generic unbadged cars, no real brands.
- Keys: `←`/`→` browse, `Enter` select, `Esc` back. Capture phase, so driving and settings never see them (as `gallery.ts` does today).

## Review Focus
- **Esc on the car screen** goes back to the map screen with the previous map still selected, and back again to the mode screen with the mode still selected. Test in Task 3 (picker `initial` option) and Task 5 e2e.
- **Sumo → The Plate:** The Plate does not support `free-roam`, so the server refuses `action: 'map'` for it. `soloPlan` must skip the map step and let `start` move the room. Test in Task 2.
- **Reload during a solo match** (the `sessionStorage.solo` resume path) must not reopen the pickers or add another 5 bots. Test in Task 5 e2e.
- **Server unreachable (offline):** today Single player still drives offline. The pickers can still run, but the bots and the start step need a room, so offline only Free Roam is offered (the mode list gets the `offline` flag). Test in Task 2.
- **A missing image** (a new map added later with no art): the stage shows a gradient with the name instead of a broken image. Test in Task 3.

---

### Task 1: Mode blurbs

**Files:**
- Modify: `packages/shared/src/schemas.ts` (`ModesConfigSchema`: add `blurb: z.string().min(1)` to all 10 mode objects)
- Modify: `content/config/modes.json` (a `blurb` per mode, one or two lines in the crude tone of the car blurbs, e.g. sedan's "Two kids, one dog, zero dignity left.")
- Test: `packages/shared/src/config.test.ts`

- [ ] **Step 1:** Add test `every mode has a blurb`: for each `m` of `MODES`, `expect(modesConfig[m].blurb.length).toBeGreaterThan(10)`.
- [ ] **Step 2:** `pnpm vitest run packages/shared/src/config.test.ts` → FAIL (blurb undefined / schema).
- [ ] **Step 3:** Add the schema field and the 10 blurbs.
- [ ] **Step 4:** Run the test again → PASS. Then run `pnpm lint` → clean.
- [ ] **Step 5:** Commit `Add a blurb to every game mode`.

### Task 2: `soloPlan` and `mapsForMode`

**Files:**
- Create: `apps/client/src/singlePlayer.ts`
- Test: `apps/client/src/singlePlayer.test.ts`

**Interfaces:**
- Produces:
  - `modesFor(offline: boolean): ModeId[]` — `MODES` in order, or `['free-roam']` when offline.
  - `mapsForMode(mode: ModeId): MapDef[]` — maps whose `modes` include `mode`, minus `bots === false` maps unless `mode === 'free-roam'`. Same order as `Object.values(maps)`.
  - `soloPlan(mode: ModeId, mapId: string): { lobbyMap?: string; bots: number; start?: ModeId }`
    - `lobbyMap`: `mapId` if `maps[mapId].modes` includes `'free-roam'`, otherwise undefined.
    - `bots`: 0 for free-roam, otherwise 5.
    - `start`: undefined for free-roam, otherwise `mode`.

- [ ] **Step 1:** Write the tests:
  - `mapsForMode('free-roam')` includes `quarry-pit`. `mapsForMode('ctf')` excludes `quarry-pit` and includes `junkyard`. `mapsForMode('sumo')` maps to `['the-plate']`.
  - `soloPlan('free-roam','junkyard')` equals `{ lobbyMap: 'junkyard', bots: 0 }`.
  - `soloPlan('sumo','the-plate')` equals `{ bots: 5, start: 'sumo' }`.
  - `soloPlan('derby','the-pit')` equals `{ lobbyMap: 'the-pit', bots: 5, start: 'derby' }`.
  - `modesFor(true)` equals `['free-roam']`. `modesFor(false).length === 10`.
  - Every mode in `modesFor(false)` has at least 1 map in `mapsForMode`.
- [ ] **Step 2:** `pnpm vitest run apps/client/src/singlePlayer.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement the three functions.
- [ ] **Step 4:** Run the tests again → PASS.
- [ ] **Step 5:** Commit `Single-player plan: maps per mode and start order`.

### Task 3: `openPicker` carousel, and the car screen moved onto it

**Files:**
- Create: `apps/client/src/picker.ts`
- Modify: `apps/client/src/gallery.ts` (`openGallery` keeps its signature but is built on `openPicker` with a 3D stage)
- Modify: `apps/client/src/style.css` (replace the `#gallery` rules with a `.picker` section)
- Test: `e2e/polish.spec.ts` (the picker's DOM behaviour is covered there in Task 5. This task checks it by eye in the browser)

**Interfaces:**
- Produces:
  ```ts
  export interface PickItem { id: string; name: string; blurb: string; image?: string }
  export interface PickerOpts {
    title: string;               // "Choose mode" / "Choose map" / "Choose car"
    step: string;                // "1 / 3"
    items: PickItem[];
    initial?: string;            // id selected on open
    info?(item: PickItem): string;        // extra HTML under the blurb (car stat bars)
    stage?(canvasHost: HTMLElement): { show(item: PickItem): void; dispose(): void }; // replaces the image stage
  }
  export function openPicker(opts: PickerOpts): Promise<string | null>; // null = Esc / Back
  ```
- Layout (DOM, `div.picker[role=dialog][aria-label=title]`):
  - `header`: `h2` holding the title, and the step text.
  - `.info`: `h3` holding the name, `p.blurb`, then `info()` output.
  - `.stage`: an `img`, or the stage hook's element. The `img` has a CSS gradient background showing the name when `image` is missing or fails (`onerror` hides the img).
  - `.strip`: a `‹` button, one `button.thumb` per item (image or name, `aria-pressed` when selected), and a `›` button.
  - `footer`: the `Enter` Select · `Esc` Back · `← →` Browse hints.
- Input: ←/→ wrap around. Clicking a thumb selects it, clicking the selected thumb or pressing Enter resolves it, and Esc resolves `null`. Swipe: `pointerdown`/`pointerup` on `.stage` with dx > 50 px.
- Car screen: `openGallery(garage, current, paint)` calls `openPicker` with `title: 'Choose car'`. `step` is a new optional 4th parameter (`'3 / 3'`) and defaults to `''` for the lobby. `info` shows the existing hp/weight figures and the Toughness/Handling/Acceleration bars from `carStats`. The `stage` hook is the existing turntable renderer. Car thumbnails come from rendering each car once with that renderer, using `toDataURL`.

- [ ] **Step 1:** Implement `openPicker` and the CSS.
- [ ] **Step 2:** Rebuild `openGallery` on it. Delete the old gallery DOM and CSS.
- [ ] **Step 3:** `pnpm lint` → clean. Then `pnpm vitest run` → all PASS.
- [ ] **Step 4:** Start the `dev` preview. Host a multiplayer room and open the lobby's car gallery. Check that the car spins, the stats show, ←/→/Enter/Esc work and the thumbnails show cars. Take a screenshot.
- [ ] **Step 5:** Commit `Carousel picker; garage uses it`.

### Task 4: Menu art (18 images)

**Files:**
- Create: `content/graphics/menu/modes/<modeId>.webp` ×10, `content/graphics/menu/maps/<mapId>.webp` ×8
- Create: `scripts/menu-art.md` (the prompts used, so the art can be redone)

- [ ] **Step 1:** Write one shared style line: "Stylised cinematic game key art, dusk light, dust and sparks, beat-up unbadged generic cars, gritty demolition-derby world, no text, no logos, no real car brands, 16:9". Then write one subject line per mode, using its name and blurb (e.g. Hot Potato: a rusty hatchback with a fizzing bomb strapped to the roof, being chased). Then write one per map from its blurb (e.g. Galleria Del Regret: a dead 1980s mall atrium with cars on the tiles).
- [ ] **Step 2:** Generate each image with `codex exec --full-auto "<style line> <subject>. Save the image as <abs path>.png"`, one per run, into the scratchpad.
- [ ] **Step 3:** Convert to webp at 1280×720 (`cwebp -q 82 -resize 1280 720`, or `sharp` if cwebp is missing). Check that all 18 files exist and are under 250 KB each.
- [ ] **Step 4:** Look at each image. Regenerate any image that shows text, a logo, a real brand or another game's art.
- [ ] **Step 5:** Commit `Menu art for modes and maps`.

### Task 5: Wire Single player

**Files:**
- Modify: `apps/client/index.html` (`#pick-single` text becomes `Single player`)
- Modify: `apps/client/src/loading.ts` (comment only)
- Modify: `apps/client/src/main.ts` (`join()`: run the pickers after `chooseMode` returns `'single'`, then run `soloPlan` after `myPlayer()` exists)
- Modify: `apps/client/src/ui.ts:67` (comment: Free drive → Single player)
- Modify: `e2e/polish.spec.ts`, `e2e/quarry.spec.ts`
- Test: `e2e/polish.spec.ts`

**Interfaces:**
- Consumes: `modesFor`, `mapsForMode` and `soloPlan` (Task 2), `openPicker` and `openGallery(…, step)` (Task 3), `modesConfig[m].blurb` (Task 1), and the art paths (Task 4) via `import.meta.glob('../../../content/graphics/menu/**/*.webp', { eager: true, query: '?url', import: 'default' })`.
- New in `main.ts`: `async function pickSingle(offline: boolean): Promise<{ mode: ModeId; map: string; car: string } | null>`. It loops mode → map → car, and Esc steps back one screen while keeping the previous selection as `initial`. Esc on the mode screen returns `null`, which goes back to the main menu.
- After the solo room connects (and only when the pickers ran this load, not on the `sessionStorage.solo` resume):
  1. `lobby.car(car)`.
  2. If `plan.lobbyMap`, send `lobby.map(...)` and wait until `state().mapId === plan.lobbyMap`.
  3. `await addBot()` × `plan.bots`.
  4. If `plan.start`, send `lobby.start(...)`.
- Offline: `pickSingle(true)` (Free Roam only). Then keep today's `spawnLocal(0)` path, with the chosen car.

- [ ] **Step 1:** Update `polish.spec.ts` test `Single player: mode, map, car, then a match with bots`:
  - Click `Single player`. Press ArrowRight until the dialog's `h3` reads `Classic Derby`, then press Enter.
  - Expect the dialog title `Choose map` and the thumb `The Pit`. Press Enter.
  - Expect `Choose car`. Press Esc and expect `Choose map` with `The Pit` still selected. Press Enter twice.
  - `waitForFunction`: `room.state.phase === 'playing'` and `state.mode === 'derby'` and `players.size === 6`.
  - Reload: expect no `.picker` dialog, and `players.size` still 6 after 3 s.
- [ ] **Step 2:** In the second polish test and in `quarry.spec.ts`, replace `Free drive` with `Single player`, select Free Roam and the test's map (`Quarry Pit` in quarry.spec), and Enter through the car screen.
- [ ] **Step 3:** `pnpm e2e e2e/polish.spec.ts e2e/quarry.spec.ts` → FAIL.
- [ ] **Step 4:** Implement the wiring.
- [ ] **Step 5:** Run `pnpm e2e e2e/polish.spec.ts e2e/quarry.spec.ts` → PASS. Then `pnpm vitest run` and `pnpm lint` → clean.
- [ ] **Step 6:** In the preview, play through Free Roam → Junkyard, and Sumo → The Plate (the room moves to The Plate and the bots spawn). Take a screenshot of each picker screen.
- [ ] **Step 7:** Commit `Single player: mode, map and car pickers, bots and auto-start`.
