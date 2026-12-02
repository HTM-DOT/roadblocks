---
name: accessory-lab
description: Render Roadblocks catalog accessories (hats) from several angles and as catalog portraits in the browser for visual QA. Use after changing pushHat/HAT_DEFS or adding a catalog item.
---

Visual check of accessories using the real engine, without touching project files.

1. Make sure the Vite dev server is running (`npm run dev`; note the port it prints, usually 3001) and open it in the built-in browser.
2. Run the contents of `lab.js` (next to this file) with the browser JavaScript tool. It defines:
   - `__grid(ids)` — 3/4, side and back shots per hat id (3 columns, one row per item)
   - `__busts()` — catalog bust portraits of every hat (what the shop shows)
   - `__shot(id, angle, t)` — a single data-URL shot; `t` is simTime (animated items like the Ice Crown change over time)
3. After calling a grid, force a repaint before the screenshot (the pane can serve a stale frame): scroll down 1 and up 1, then screenshot.
4. Reload the page (navigate to the same URL) after editing engine code so the new module is used, then re-run `lab.js`.
5. For a critique, pass the screenshot file paths to the `art-director` agent.
6. Remove the overlay when done: `document.querySelectorAll('#hatgrid').forEach(e => e.remove())`.
