// Official Roadblocks Places catalog definitions (zero fake/seeded stats or legacy lore).
// All 6 core Places and their Badges are owned by the official 'Roadblocks' account.

import {
  MODE_HUB,
  MODE_OBBY,
  MODE_SFOTH,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SPLEEF,
  DISASTER_METEOR,
} from '../engine/physics';

export type PlaceId = 'crossroads' | 'obby' | 'sfoth' | 'doomspire' | 'disaster' | 'spleef';
export type PlaceGenre = 'Social' | 'Obby' | 'Fighting' | 'Destruction' | 'Survival';

export interface BadgeDef {
  id: string;
  placeId: PlaceId;
  name: string;
  desc: string;
  icon: 'star' | 'trophy' | 'sword' | 'tower' | 'flame' | 'shield' | 'bolt' | 'crown';
  color: string;
  rewardTix: number;
  rewardBux: number;
}

export interface CameraPose {
  label: string;
  eye: readonly [number, number, number];
  target: readonly [number, number, number];
}

export interface PlaceDef {
  id: PlaceId;
  mode: number;
  title: string;
  shortTitle: string;
  creator: 'Roadblocks';
  genre: PlaceGenre;
  maxPlayers: number;
  tagline: string;
  description: string;
  rules: readonly string[];
  controls: readonly string[];
  defaultBots: number;
  thumbDisaster?: number;
  cameraPoses: readonly [CameraPose, CameraPose, CameraPose];
  badges: readonly BadgeDef[];
}

export const PLACES: readonly PlaceDef[] = [
  {
    id: 'crossroads',
    mode: MODE_HUB,
    title: 'Crossroads',
    shortTitle: 'Crossroads',
    creator: 'Roadblocks',
    genre: 'Social',
    maxPlayers: 8,
    tagline: 'Open brickbattle hangout with towers, jump pads, and live teleporters to all 5 arenas.',
    description:
      'Explore the sunlit studded plaza, climb the central monument tower, launch off cyan bounce pads, blast the Red Fort ruins with rockets, or step onto any of the 5 glowing Teleporter Pads along the north ridge to jump straight into another Place.',
    rules: [
      'Free-for-all social sandbox: equip Linked Sword (1), Rocket Launcher (2), or Slingshot (3).',
      'Step onto the 5 glowing Teleporter Pads to switch directly to Obby, SFOTH, Doomspire, Disaster Island, or Spleef.',
      'Earn +5 Tix per KO and unlock badges by exploring and battling friends.',
    ],
    controls: [
      'WASD / Arrows: Move',
      'Space: Jump / Climb Truss',
      '1 / 2 / 3: Equip Tools',
      'Click / Double-Click: Use / Sword Lunge',
      'Right-Drag & Scroll: Camera Orbit & Zoom',
      'Shift: Shift-Lock | /: Chat | Tab: Players | Esc: Menu',
    ],
    defaultBots: 5,
    cameraPoses: [
      { label: 'Crossroads Plaza & Tower', eye: [28, 17, 34], target: [0, 8, -8] },
      { label: 'North Teleporter Portals', eye: [-24, 12, -2], target: [0, 5, -32] },
      { label: 'Red Fort & Trampoline View', eye: [-22, 16, 48], target: [-6, 6, 16] },
    ],
    badges: [
      { id: 'crossroads_welcome', placeId: 'crossroads', name: 'Welcome to Crossroads', desc: 'Visit Crossroads for the first time.', icon: 'star', color: '#2b82d9', rewardTix: 20, rewardBux: 5 },
      { id: 'crossroads_bloxxer', placeId: 'crossroads', name: '10 KO Champion', desc: 'Score 10 total KOs across Roadblocks matches.', icon: 'sword', color: '#c4281c', rewardTix: 35, rewardBux: 10 },
      { id: 'crossroads_social', placeId: 'crossroads', name: 'Plaza Chatterbox', desc: 'Send a chat message in-game.', icon: 'bolt', color: '#2ea44f', rewardTix: 15, rewardBux: 5 },
    ],
  },
  {
    id: 'obby',
    mode: MODE_OBBY,
    title: 'Mega Fun Obby',
    shortTitle: 'Mega Fun Obby',
    creator: 'Roadblocks',
    genre: 'Obby',
    maxPlayers: 8,
    tagline: 'Race across neon kill-bricks, moving platforms, vanishing grids, and truss climbs to the gold trophy.',
    description:
      'Test your platforming skills across glowing kill-bricks, moving teal platforms, vanishing neon tiles, and a vertical truss climb. Reach the Golden Finish Trophy Pad first to win the round and set a leaderboard time.',
    rules: [
      'Touch green Spawn Checkpoints to save your respawn position.',
      'Avoid glowing red Kill-Bricks and do not fall into the void.',
      'First player to reach the Golden Trophy Pad wins the round and earns +25 Tix.',
    ],
    controls: [
      'WASD + Space: Run & Jump',
      '1: Linked Sword (Double-Click for Speed Lunge)',
      'Shift: Shift-Lock for precision jumps',
      'R: Reset to last Checkpoint',
    ],
    defaultBots: 4,
    cameraPoses: [
      { label: 'Neon Stepping Course', eye: [18, 14, 14], target: [0, 3, -34] },
      { label: 'Vanishing Grid & Truss Climb', eye: [24, 18, -88], target: [0, 12, -118] },
      { label: 'Golden Finish Trophy', eye: [18, 30, -148], target: [0, 24, -170] },
    ],
    badges: [
      { id: 'obby_finisher', placeId: 'obby', name: 'Obby Conqueror', desc: 'Reach the Golden Trophy Pad in Mega Fun Obby.', icon: 'trophy', color: '#eab308', rewardTix: 30, rewardBux: 10 },
      { id: 'obby_nodeath', placeId: 'obby', name: 'No-Death Obby', desc: 'Finish an Obby round cleanly without wiping out.', icon: 'shield', color: '#16a34a', rewardTix: 45, rewardBux: 15 },
      { id: 'obby_speed', placeId: 'obby', name: 'Speedrunner', desc: 'Finish the course in under 45 seconds.', icon: 'bolt', color: '#0ea5e9', rewardTix: 30, rewardBux: 10 },
    ],
  },
  {
    id: 'sfoth',
    mode: MODE_SFOTH,
    title: 'Sword Fights on the Heights',
    shortTitle: 'SFOTH',
    creator: 'Roadblocks',
    genre: 'Fighting',
    maxPlayers: 8,
    tagline: 'Multi-tier floating sky arena. Master Linked Sword slashes, lunges, and high-ground jump pads.',
    description:
      'Step onto the floating stone platforms of Sword Fights on the Heights. Duel rivals across narrow catwalks, launch up to the Golden Duel Altar via neon jump pads, and master Linked Sword footwork and double-click lunges to rack up KO streaks.',
    rules: [
      'Everyone spawns with the Linked Sword (1).',
      'Single-click to slash; double-click rapidly to execute a high-damage Lunge.',
      'Most KOs when the timer finishes claims the round crown.',
    ],
    controls: [
      'Click: Sword Slash',
      'Double-Click: Power Lunge',
      'Shift: Shift-Lock strafing',
      'Jump Pads: Launch to Upper Sky Ring',
    ],
    defaultBots: 5,
    cameraPoses: [
      { label: 'Main Sky Arena & Heights', eye: [36, 22, 36], target: [0, 6, 0] },
      { label: 'Upper Golden Duel Altar', eye: [-26, 20, -24], target: [0, 12, 0] },
      { label: 'Catwalk Duel Perspective', eye: [20, 9, 34], target: [0, 4, 0] },
    ],
    badges: [
      { id: 'sfoth_firstko', placeId: 'sfoth', name: 'First Strike', desc: 'Score your first Linked Sword KO in SFOTH.', icon: 'sword', color: '#2563eb', rewardTix: 20, rewardBux: 5 },
      { id: 'sfoth_streak', placeId: 'sfoth', name: 'KO Streak', desc: 'Rack up 5 KOs in a single SFOTH match.', icon: 'flame', color: '#dc2626', rewardTix: 35, rewardBux: 10 },
      { id: 'sfoth_champion', placeId: 'sfoth', name: 'Champion of the Heights', desc: 'Win a full round of Sword Fights on the Heights.', icon: 'crown', color: '#f59e0b', rewardTix: 50, rewardBux: 15 },
    ],
  },
  {
    id: 'doomspire',
    mode: MODE_DOOMSPIRE,
    title: 'Doomspire Brickbattle',
    shortTitle: 'Doomspire',
    creator: 'Roadblocks',
    genre: 'Destruction',
    maxPlayers: 8,
    tagline: '4 destructible color towers. Blast enemy spawns with Rockets, Slingshots & Timebombs until one stands.',
    description:
      'Four-tower brickbattle mayhem. Defend your team tower while firing Rockets (1), rapid Slingshot pellets (2), and heavy Timebombs (3) to shatter rival bridges, pillars, and floors into tumbling studded debris. Destroy an enemy tower rooftop Spawn Pad to stop them from respawning.',
    rules: [
      '4 Teams: Red, Blue, Yellow, and Green towers linked to the central stone hub.',
      'Every wall, floor, and bridge brick detaches into rigid-body physics debris on impact.',
      'Destroy rival Team Spawn Pads and eliminate remaining opponents to win.',
    ],
    controls: [
      '1: Rocket Launcher (Heavy Blast)',
      '2: Slingshot (Rapid Pellets)',
      '3: Timebomb (Structural Collapse)',
      'Truss Ladders: Climb interior tower shafts',
    ],
    defaultBots: 5,
    cameraPoses: [
      { label: 'Four Color Towers Overview', eye: [42, 28, 42], target: [0, 10, 0] },
      { label: 'Mid-Battle Rocket Strike', eye: [-34, 18, 22], target: [0, 11, -18] },
      { label: 'Rooftop Spawn Pad View', eye: [20, 29, 36], target: [0, 18, 12] },
    ],
    badges: [
      { id: 'doom_toppler', placeId: 'doomspire', name: 'Tower Toppler', desc: 'Blast bricks and shatter a Doomspire tower.', icon: 'tower', color: '#dc2626', rewardTix: 25, rewardBux: 5 },
      { id: 'doom_victor', placeId: 'doomspire', name: 'Last Tower Standing', desc: 'Win a round of Doomspire Brickbattle.', icon: 'crown', color: '#eab308', rewardTix: 40, rewardBux: 15 },
      { id: 'doom_demo', placeId: 'doomspire', name: 'Demolition Expert', desc: 'Score 3+ KOs in a Doomspire Brickbattle match.', icon: 'flame', color: '#ea580c', rewardTix: 30, rewardBux: 10 },
    ],
  },
  {
    id: 'disaster',
    mode: MODE_DISASTER,
    title: 'Natural Disaster Island',
    shortTitle: 'Disaster Island',
    creator: 'Roadblocks',
    genre: 'Survival',
    maxPlayers: 8,
    tagline: '5 rotating maps, 10 deadly disasters, random round events, and a live elevated Lobby Tower.',
    description:
      'Wait in the elevated Lobby Tower overlooking the arena as 5 destructible maps rotate every round (Classic Island, Glass Office Tower, Alpine Ski Lodge, Harbor Lighthouse & Pier, and Sandstone Fortress). Survive 10 unique disasters and chaotic random events like Double Disaster, Low Gravity, Turbo Speed, Super Disaster, and Blitz Rounds!',
    rules: [
      '5 Rotating Maps & 10 Disasters: Meteor Shower, Acid Flood, Tornado, Earthquake, Tsunami, Blizzard, Volcano, Thunderstorm, Sandstorm, and Inferno.',
      'Random Events can trigger Double Disasters, Low Gravity, Turbo Speed, Super Disasters, or 35s Blitz Rounds.',
      'Eliminated players spectate live from the Lobby Tower; all survivors win when the timer reaches zero!',
    ],
    controls: [
      'WASD + Space: Dodge & Climb',
      '1: Linked Sword (Speed Lunge to safety)',
      'Truss Ladders: Scale the House Roof & Watchtower',
    ],
    defaultBots: 5,
    thumbDisaster: DISASTER_METEOR,
    cameraPoses: [
      { label: 'Island & House Storm', eye: [36, 22, 38], target: [0, 6, 0] },
      { label: 'Watchtower & Hill Overlook', eye: [-34, 19, -28], target: [6, 7, 4] },
      { label: 'Beachfront Disaster View', eye: [28, 12, -32], target: [-4, 6, 6] },
    ],
    badges: [
      { id: 'dis_survivor', placeId: 'disaster', name: 'Disaster Survivor', desc: 'Survive a full round on Natural Disaster Island.', icon: 'shield', color: '#16a34a', rewardTix: 30, rewardBux: 10 },
      { id: 'dis_storm', placeId: 'disaster', name: 'Storm Chaser', desc: 'Play 3 rounds of Natural Disaster Island.', icon: 'bolt', color: '#ea580c', rewardTix: 30, rewardBux: 10 },
      { id: 'dis_highground', placeId: 'disaster', name: 'High Ground Hero', desc: 'Reach the Watchtower roof or western summit.', icon: 'star', color: '#0284c7', rewardTix: 20, rewardBux: 5 },
    ],
  },
  {
    id: 'spleef',
    mode: MODE_SPLEEF,
    title: 'Spleef Arena',
    shortTitle: 'Spleef Arena',
    creator: 'Roadblocks',
    genre: 'Destruction',
    maxPlayers: 8,
    tagline: '3 stacked layers of falling studded tiles. Keep moving and blast tiles out from under rivals.',
    description:
      'Battle across three suspended layers of 8×8 studded tiles. Every tile you step on flashes neon red and drops into the void—and your Snowball Blaster (1) shatters distant tiles beneath rivals. Be the last player standing above the abyss.',
    rules: [
      'Tiles flash and fall shortly after being stepped on or hit by a Snowball Blaster shot.',
      '3 stacked color layers give you two chances to recover from a drop.',
      'Last player standing wins the round.',
    ],
    controls: [
      'WASD + Space: Keep Moving & Hop Gaps',
      '1 + Click: Fire Snowball Blaster to drop rival tiles',
      'Shift: Shift-Lock for rapid aiming',
    ],
    defaultBots: 5,
    cameraPoses: [
      { label: 'Three-Layer Studded Cage', eye: [36, 26, 36], target: [0, 8, 0] },
      { label: 'Top Deck Action View', eye: [-28, 25, 22], target: [0, 14, 0] },
      { label: 'Lower Layer Abyss Angle', eye: [32, 10, -32], target: [0, 6, 0] },
    ],
    badges: [
      { id: 'spleef_win', placeId: 'spleef', name: 'Last Stud Standing', desc: 'Win a round of Spleef Arena.', icon: 'trophy', color: '#9333ea', rewardTix: 35, rewardBux: 10 },
      { id: 'spleef_drop', placeId: 'spleef', name: 'Tile Shatterer', desc: 'Survive past 20 seconds in Spleef Arena.', icon: 'bolt', color: '#0891b2', rewardTix: 20, rewardBux: 5 },
      { id: 'spleef_champ', placeId: 'spleef', name: 'Spleef Legend', desc: 'Win 3 total rounds across any Roadblocks Place.', icon: 'crown', color: '#d97706', rewardTix: 45, rewardBux: 15 },
    ],
  },
];

export const PLACE_BY_ID: Record<PlaceId, PlaceDef> = Object.fromEntries(
  PLACES.map((p) => [p.id, p])
) as Record<PlaceId, PlaceDef>;

export const PLACE_BY_MODE: Record<number, PlaceDef> = Object.fromEntries(
  PLACES.map((p) => [p.mode, p])
) as Record<number, PlaceDef>;

export const ALL_BADGES: readonly BadgeDef[] = PLACES.flatMap((p) => p.badges);
