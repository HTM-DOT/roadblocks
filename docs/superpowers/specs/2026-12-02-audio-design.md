# Roadblocks Audio — Design

Date: 2026-12-02 · Status: draft for approval

## 1. Intent

Roadblocks sounds like a test tone generator. Every built-in sound is a single bare oscillator (or noise) gliding in pitch, so it reads as robotic, generic, "AI slop", and it tires fast because nothing varies. Map creators, meanwhile, are boxed in: the SFX editor makes one waveform with small tweaks, and the music editor can only import a `.mid` (or pick one of 4 motifs) and play all tracks with one shared timbre — notes cannot be edited.

The goal is one coherent audio system with a **toy identity** ("sons de brinquedo"): sounds that feel like physical plastic and rubber objects, satisfying and varied, shared between the game itself and what creators build.

Who it serves:
- **Players**: a game that sounds cohesive, tactile and never grating on the 100th jump.
- **Map creators** (Studio): tools to make rich SFX (layers, saturation, reverb, chorus), real music (editable notes, a different instrument per track, looping soundtracks built from patterns, one-shot stingers like fanfares), and sounds that live in the world (positional) and stay in sync across players.

## 2. Goals, non-goals, anti-goals

Goals
1. One audio engine for game, Studio preview and creator content (one `AudioContext`, mix buses, master limiter).
2. One sound format ("patch") used by built-in game sounds, creator SFX and music instruments.
3. Re-make every built-in game sound with the toy kit; add the missing ones (footsteps, landing, UI, equip, respawn).
4. SFX editor: multiple layers, envelopes, effects (saturation, chorus, reverb), per-play variation, presets (including every built-in game sound).
5. Music editor: editable piano roll, per-track instrument, patterns chained into a song, loop on/off; `.mid` import lands in the editor.
6. Multiplayer: creator sounds can be positional (at a point, a brick or a player) and bricks can carry looping sound emitters; soundtracks are synchronized across players (same section/position, within network latency).

Non-goals
- Recorded or pre-rendered audio files. The engine stays 100% procedural (no samples, no bundle growth in `server/inline-html.ts`).
- Sample-accurate (millisecond) music sync between clients.
- Copying sounds from Roblox or any other game. Sounds are our own, *in the spirit of* classic toy-like Roblox; e.g. no recreation of the Roblox "oof".
- A full DAW (automation lanes, mixing console, audio recording, microphone input).

Anti-goals (failure even if it "works")
- Sounds that still read as bare synth beeps/sweeps.
- Repetition fatigue: the same frequent sound (steps, clicks, jump) sounding identical every time.
- Frequent sounds (steps, clicks) that are loud or attention-grabbing.
- Breaking existing published maps: old custom SFX must keep playing, close to how they sound today.
- Frame-rate cost: no per-frame allocation in engine hot paths.

## 3. Identity — the toy kit (validated by a listening spike)

A throwaway spike page compared current sounds against three directions (Plastic, Rubber, Wood). The user picked:

| Sound | Pick | Why (user's words, paraphrased) |
|---|---|---|
| Jump | Plastic | matches the game's aesthetic |
| Break / death | Plastic (pieces scattering) | matches the break-apart animation |
| Footstep | Rubber | quieter, more organic |
| UI click | Plastic | matches the aesthetic |

Rule derived from this: **plastic for actions and UI, rubber for continuous movement.** Wood was not chosen for anything; metal-toy may still be used where an object is metal (e.g. truss impacts), at the builder's discretion.

How the spike made "toy" (the recipe the engine must support):
- **Modal body**: a few inharmonic sine partials (plastic ratios ≈ 1, 1.59, 2.14, 2.92, 3.6; wood ≈ 1, 2.76, 5.4, 8.93), higher partials decaying faster.
- **Transient**: a few-ms band-passed noise click on top ("tec" of plastic).
- **Rubber**: low soft sine thump plus a short band-pass noise sweep; or for boings a pitch sweep with decaying vibrato and mild tanh saturation.
- **Scatter**: several randomized small modal hits spread over ~0.3 s (break apart).
- **Per-play variation**: every trigger randomizes base pitch (±4–10%), partial detune, timing and gain slightly.

The spike source is the reference for the built-in sounds' first pass: [`assets/2026-12-02-toy-sounds-spike.html`](assets/2026-12-02-toy-sounds-spike.html) (open in a browser; the chosen columns are A for jump/break/click and B for footstep). The builder copies its recipes into the patch presets; the spike page itself is not shipped. Sounds that were not in the spike (weapons, chimes, UI set, etc.) get a listening check with the user before their phase is called done.

## 4. Approaches considered

1. **Unified engine; game sounds as data presets in the same patch format** — *chosen.* One context and bus graph fixes volume and 3D for creator sounds in one place; built-in sounds become presets creators can open and remix; music instruments are the same patches. Cost: largest up-front work and a schema migration.
2. **Keep two systems, improve each** (`SoundEngine` hand-coded toy sounds; `CustomSfxPlayer` gains effects separately). Faster start, but the two synths diverge, built-in sounds never reach creators, two `AudioContext`s remain and every volume/spatial fix is done twice.
3. **Recorded / pre-rendered samples.** Potentially richest, but breaks the zero-audio-files engine, grows the inline HTML deploy, is not creator-tweakable, and variation needs many files. Rejected.

## 5. Design

### 5.1 Engine and mix

- A single `AudioContext` owned by one engine (evolution of `SoundEngine` in `src/engine/audio.ts`); `CustomSfxPlayer` stops creating its own context and plays through the engine. Studio preview uses the same engine (its analyser taps the master or a bus).
- Bus graph: `sfx`, `ui`, `music`, `ambient` → master → `DynamicsCompressor` used as a limiter → destination. One shared reverb (`ConvolverNode` with an impulse generated procedurally at init) fed by per-voice send gains.
- Settings expose master volume (exists) plus music volume at minimum; whether sfx/ui get their own sliders is the builder's call.
- Voice management: a global cap on concurrent voices with oldest-quietest stealing, and per-sound cooldowns (generalizing today's `lastClatter`, `lastFoleyMs`, 150 ms asset debounce).
- Spatialization: keep today's distance attenuation + stereo pan model (`getOutput`), now applicable to any patch, including creator sounds. Looping emitters update their gain/pan when the listener moves; this update must not allocate per frame.
- Unlock/resume on first user gesture as today; the platform portal (outside a game) also uses the engine so UI sounds work there.

### 5.2 The patch format

A patch describes one sound. It is pure data (JSON), shared by built-in presets, creator SFX and instruments. Sketch (builder finalizes names/limits):

- `layers` (1–4), each one of:
  - `tone`: waveform (preset name or the existing 64-sample drawn wave), pitch curve (existing 32-point semitone curve), base frequency.
  - `body`: material (`plastic` | `rubber` | `wood` | `metal`) or custom partial ratios, base frequency, decay.
  - `noise`: filter type, cutoff (optionally swept), Q.
  - per layer: gain, start offset, amplitude envelope (attack/decay/sustain/release, or the existing 32-point curve).
- Global: duration, lowpass, volume.
- `fx`: saturation amount, chorus (mix, rate, depth), reverb send.
- `variation`: random pitch, gain and timing ranges applied per trigger.
- `scatter` (optional): repeat the patch N times with random pitch/time/gain spread (for break-apart sounds).

Played as an instrument, a patch is triggered at a note's pitch (relative to its base frequency), with velocity mapped to gain, and the note's length driving sustain/release.

**Migration**: existing `CustomSfxAsset` of kind `wave` converts losslessly into a patch with one `tone` layer (+ one `noise` layer if `noiseMix > 0`), same curves, filter, volume. Conversion happens on load (client and server tolerate both shapes during rollout). Old `midi` assets convert into a **stinger** song (`loop: false`, see 5.4) so published maps sound the same: they keep playing through `Play Custom SFX` on the `sfx` bus as today (layering over other SFX, only stopping a previous stinger), never as "the soundtrack". `midiSpeed`, trim and muted tracks are baked into the converted notes/tracks; timbre `'custom'` becomes a per-asset patch built from the asset's drawn wave, and the other timbres map to built-in instrument presets.

### 5.3 Built-in game sounds (toy kit)

All existing sounds are re-made as presets; physics/netcode IDs (`SFX_JUMP` … `SFX_FALL_THUD`) stay the same so network compatibility holds. Direction per sound:

| Sound | Direction |
|---|---|
| Jump | plastic pop + light upward sweep (spike A) |
| Death / reset (`SFX_OOF` id) | plastic thunk + scattered pieces (spike A); replaces the current "oof" tone |
| Footsteps (new) | rubber soft thump + squish (spike B), quiet, alternating L/R, varied by floor material using existing material ids |
| Land (new) | rubber/plastic thud scaled by fall speed (may absorb `SFX_FALL_THUD`) |
| UI click (new) | plastic double click (spike A) |
| UI set (new) | hover (very soft or none), open/close window, notification, purchase, error — plastic family |
| Tool equip (new), respawn (new) | plastic family |
| Bounce pad | rubber boing |
| Sword slash / lunge, rocket, slingshot, explosion | re-voiced so they sit in the toy world (e.g. plastic sword whoosh+clack, toy rocket); builder designs, checked by ear |
| Brick clatter, tile drop, impact foley | plastic bodies per material (metal truss = metal-toy) |
| Checkpoint, round chime, interact | short melodic toy chimes (plastic/bell bodies), kept short |
| Ambient loops (wind, rain, water, neon, cave) | moved onto the `ambient` bus; re-voicing optional |

Frequent sounds (steps, clicks, clatter) must be quiet and short; every sound uses variation.

### 5.4 Music

- New asset shape "song" (replaces kind `midi`; old ones migrate):
  - `bpm`, time signature (4/4 default), `tracks[]` — each with name, instrument (a creator patch id or a built-in instrument preset incl. a drum kit), volume, mute.
  - `patterns[]` — each a fixed number of bars holding notes per track.
  - `order[]` — sequence of pattern ids; `loop` flag and loop start position. A stinger (fanfare) is simply a song with `loop: false`.
- Drum kit: a built-in instrument mapping GM drum notes (channel 10 convention) to toy-voiced kick/snare/hat/tom patches.
- `.mid` import: each MIDI track becomes a song track (channel 10 → drum kit), tempo from the file; quantize only if the creator chooses. The whole file lands as one long pattern the creator can split.
- Playback is scheduled ahead in small windows (look-ahead scheduler) instead of creating every note's nodes at start, so long looping songs do not allocate thousands of nodes up front.
- Scripts: existing `Play Custom SFX` keeps working for SFX and stingers. New blocks: play music (song name, optional crossfade), stop music, jump to section/pattern. Only one soundtrack plays at a time; starting another crossfades.

### 5.5 Editor (Studio)

SFX editor (`src/studio/sfxEditor.ts`):
- Layer list (add/remove/reorder, up to 4), each with its own controls; the current wave canvas, pitch curve and amp curve become the controls of a `tone` layer.
- Effects panel: saturation, chorus, reverb.
- Variation controls and a "play 5 times" audition to hear variation.
- Preset browser: built-in toy kit (every game sound), material starters (plastic/rubber/wood/metal hit), current presets (coin, laser, jump, boom, alarm) re-made in the new format.
- Keep: live audition, oscilloscope/FFT/clip meter, mini piano.

Music editor:
- Piano roll with grid snap: click to add, drag to move/resize, delete, velocity; per-track lanes or track selector; playhead; zoom.
- Track list: instrument picker (creator patches + built-ins), volume, mute/solo.
- Pattern list and song order strip; loop toggle and loop start.
- `.mid` drop/browse as today, landing in this editor.
- Undo/redo inside the editor.

### 5.6 Multiplayer

- **Positional one-shots**: `Play Custom SFX` gains an optional location (a point, the script's brick, or a player). The script FX packet (`fxKind 2`, `encodeScriptFxPacket` in `netcode.ts`) carries a has-position flag + x,y,z; clients spatialize through the engine. Without a location it stays 2D as today.
- **Brick sound emitters**: a brick property to attach a looping sound (a patch or a song) with range and volume; saved with the place; active in Play/online for all players, positional. Studio property UI follows existing brick properties. *(Builder's call, user may override:)* emitters are ambient and purely local — they start from saved place data on each client's own clock, need no network state, are independent of the one-soundtrack rule (several can play alongside the soundtrack, bounded by the voice cap), and are not script-controlled in this round.
- **Authorities** *(builder's call)*: everything here must work under both multiplayer authorities that exist — the peer host (`NetRole 'host'`) and the dedicated `server/gameRoom.ts`, which already broadcasts script FX. Song-timing logic (position from bpm/patterns/order/loop) therefore lives in shared pure code that runs in Node without an `AudioContext`; whichever side is authoritative tracks the soundtrack position and sends it to late joiners.
- **Synced soundtrack**: the authority broadcasts music state changes (song id, pattern/position) with the elapsed song time at send; clients start at elapsed + ½ RTT (existing ping measurement in `netcode.ts`). Players who join mid-song receive the current state and start at the right position. Target: same section, offset within network latency; no continuous drift correction beyond re-sync on section jumps.
- Duplicate-trigger fixes from commit 00d5e1a (host broadcast + local play debounce) must keep holding; extend `server/multiplayer.test.ts` / `src/engine/netcode.test.ts` coverage to the new packets.

### 5.7 Data and server

- `server/types.ts`: `CustomSfxAsset` evolves into patch/song shapes (versioned, e.g. `v: 2`); migration code shared by client and server.
- Version mixing *(builder's call)*: the web client and server ship together on each deploy, so mixed old/new clients in one room are not supported beyond not crashing. Packets may be extended (e.g. `fxKind 2` gains the position flag), decoders ignore unknown trailing data, and the server stores v2 after migrating on load.
- Server validation at the trust boundary (today `server/index.ts` only slices to 32 assets): validate shapes, clamp numeric ranges, cap layers, tracks, patterns, total notes and serialized size per place. Public summaries keep stripping custom audio (existing test in `server/gameRoom.test.ts`).

## 6. Constraints

- Follow `CLAUDE.md`: CRLF files; no per-frame allocation in hot paths (listener/emitter updates, footstep timing); never hand-edit `server/inline-html.ts` (regenerate via `npm run build:inline`); `git fetch` before committing since Antigravity edits in parallel; commit/push/deploy only when the user asks.
- Web Audio node creation per triggered sound is inherent and acceptable (event-driven, not per frame); voice caps bound it.
- Old maps must keep working (migration, not breakage).
- Tests: `npx tsx src/studio/sfxSynth.test.ts` grows to cover patch validation, migration, MIDI→song, pattern scheduling; netcode packet round-trips in `src/engine/netcode.test.ts`.

## 7. Delivery order (builder's proposal; user may reorder)

1. Engine foundation: single context, buses, limiter, reverb, voice cap, patch player, migration of existing assets (no audible change for creators yet).
2. Toy kit: all built-in sounds as presets, new sounds (steps, land, UI, equip, respawn), wired into game and portal.
3. SFX editor v2: layers, effects, variation, preset browser.
4. Music: song format, scheduler, piano roll, per-track instruments, patterns/loop, script blocks.
5. Multiplayer: positional SFX, brick emitters, synced soundtrack.

Each phase is shippable on its own.

## 8. Left to the builder

- Exact patch/song field names, numeric limits and caps.
- Envelope representation per layer (ADSR vs curve vs both).
- Chorus/saturation implementation details and per-voice vs bus placement, within the voice cap.
- Exact voicing of weapons, chimes and ambient loops within the toy identity.
- Settings UI for extra volume sliders.
- Editor layout details, following the existing Studio styling.
