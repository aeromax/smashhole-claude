# Single-player menus: mode → map → car

## Intent
Single player should feel like picking a real game, not dropping into an empty sandbox. Three big full-screen pickers, one after another, replace the "Free drive" shortcut.

## Goals
- Main menu: **Single player** (replaces "Free drive") and **Multiplayer** (unchanged).
- Screen 1, **Mode**: all 10 modes, Free Roam included.
- Screen 2, **Map**: only maps whose `modes` list includes the chosen mode. For any mode other than Free Roam, maps with `bots: false` are hidden (there would be nobody to play against).
- Screen 3, **Car**: every car in the garage, shown as its real 3D model spinning slowly.
- Start: open the solo room, switch to the chosen map, set the car, and for any mode other than Free Roam add 5 bots and start the match. Free Roam starts with no bots.

## Non-goals
- No change to the Multiplayer flow or the host lobby.
- No server changes.
- No new cars, maps or modes.

## Anti-goals
- Must not look like Wreckfest. The screenshot it was based on is for layout only: this game's own logo, colours, art and names.
- No wait in a blank room: once Start is pressed the match begins without another click (except Free Roam, which is driving straight away anyway).

## Layout (all three screens share it)
Based on the reference garage screen:
- **Header**: step title ("Choose mode" / "Choose map" / "Choose car") and a step counter, 1/3 to 3/3.
- **Left column**: big name, then the description. On the car screen this is followed by 4 stat bars.
- **Centre stage**: the 16:9 GPT image (mode and map screens) or the 3D car view (car screen).
- **Bottom strip**: thumbnails of every option, with the selected one highlighted and ‹ › arrows at the ends.
- **Footer**: key hints: `Enter` Select · `Esc` Back · `← →` Browse.
- **Input**: arrow keys, mouse clicks on thumbnails or arrows, and swipe. Esc on screen 1 goes back to the main menu.

## Content
- **Mode descriptions**: new `blurb` field per mode in `content/config/modes.json`, one or two lines in the game's crude tone (the car blurbs are the model).
- **Map descriptions**: the existing `blurb` in each `map.json`.
- **Car stats**, worked out from `car.json` and scaled 0–10 across the garage:
  - **Acceleration**: peak torque ÷ mass.
  - **Top speed**: redline ÷ (top gear × final drive).
  - **Handling**: max steer angle ÷ mass.
  - **Strength**: mass.
- **Art**: 10 mode images and 8 map images, made with the `codex` CLI's image generation in one consistent style (moody, cinematic, stylised banger-derby look). Each shows generic, unbadged cars, never real brands or another game's art. Saved as `.webp` in `content/graphics/menu/`, about 1280×720.

## Approaches considered (car display)
- **A. Small dedicated three.js view in the car panel that loads the real `car.glb`** — chosen: always matches the car you'll drive, as in the reference.
- B. GPT draws each car — rejected: the drawing won't match the real model, and every new car needs new art.
- C. Put the car in the main game scene behind the menu — rejected: the map is loading underneath, so the background looks messy and the code gets tangled.

## How it fits the existing code
- The loading-screen menu (`loading.ts` `chooseMode`) returns `'single'`. A new `pickSingle()` then runs the three screens and returns `{ mode, map, car }`, or `null` when Esc is pressed on screen 1.
- After the solo room connects (`main.ts`), the client uses the existing host messages and handlers (map, car setup, add-bot ×5, start mode). The new code adds no new message types.
- A reload that resumes the solo room skips the pickers, as it does today.

## Left to the builder
- How to put the screens in the DOM and CSS (new `apps/client/src/pickers.ts` and a `style.css` section).
- How to wait between "map switched" and "add bots / start" (wait for the room state to show the new map, like the respawn fix in `9dcd140`).
- Exact prompts for the art.
