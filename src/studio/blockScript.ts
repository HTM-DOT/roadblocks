// Roadblocks Blocks — Scratch-Style Visual Block Scripting Catalog & Built-In Templates.
// Zero external dependencies (no Blockly). Defines 8 color-coded block categories,
// shapes (hat, stack, c-block, reporter, boolean), typed sockets, and 5 ready-to-use templates.

import type { BlockNode, BlockScriptDoc } from '../../server/types';

export type BlockCategory =
  | 'events'
  | 'control'
  | 'world'
  | 'player'
  | 'sensing'
  | 'operators'
  | 'variables'
  | 'datastore'
  | 'ui';

export type BlockShape = 'hat' | 'stack' | 'c-block' | 'c-else' | 'reporter' | 'boolean';

export interface BlockFieldDef {
  name: string;
  label?: string;
  kind: 'text' | 'number' | 'color' | 'select' | 'bool';
  default: string | number | boolean;
  options?: readonly string[];
  socket?: boolean; // can accept a dropped reporter/boolean pill
}

export interface BlockSpec {
  op: string;
  category: BlockCategory;
  shape: BlockShape;
  label: string;
  fields: readonly BlockFieldDef[];
}

export const BLOCK_CATEGORIES: ReadonlyArray<{ id: BlockCategory; label: string; color: string }> = [
  { id: 'events',    label: 'Events',            color: '#d99b00' },
  { id: 'control',   label: 'Control',           color: '#e07a14' },
  { id: 'world',     label: 'World & Bricks',    color: '#2563eb' },
  { id: 'player',    label: 'Player & Combat',   color: '#dc2626' },
  { id: 'sensing',   label: 'Sensing',           color: '#0891b2' },
  { id: 'operators', label: 'Operators',         color: '#16a34a' },
  { id: 'variables', label: 'Variables',         color: '#c2410c' },
  { id: 'datastore', label: 'DataStore',         color: '#0f766e' },
  { id: 'ui',        label: 'UI, Audio & Rounds',color: '#7c3aed' },
];

export const CATEGORY_COLOR: Record<BlockCategory, string> = Object.fromEntries(
  BLOCK_CATEGORIES.map((c) => [c.id, c.color])
) as Record<BlockCategory, string>;

const TOOLS_OPT = ['Any', 'Sword', 'Rocket', 'Slingshot', 'Bomb', 'Snowball'];
const SOUNDS_OPT = ['Jump', 'Bounce', 'Slash', 'Lunge', 'Rocket', 'Explosion', 'Clatter', 'Oof', 'Chime', 'Checkpoint', 'TileDrop', 'Interact', 'FallThud'];
const ATMOSPHERE_OPT = ['day', 'sunset', 'night', 'storm', 'blizzard', 'volcano', 'sandstorm', 'acid', 'auto'];
const DISASTERS_OPT = ['None', 'Meteor Shower', 'Rising Acid', 'Tornado', 'Earthquake', 'Tsunami', 'Blizzard', 'Volcanic Eruption', 'Thunderstorm', 'Sandstorm', 'Inferno'];
const TEAMS_OPT = ['Red', 'Blue', 'Yellow', 'Green'];
const ACC_PARTS_OPT = ['Head', 'Torso', 'Left Arm', 'Right Arm', 'Left Leg', 'Right Leg'];
const BODY_PARTS_OPT = [...ACC_PARTS_OPT, 'Shirt', 'Pants', 'All'];
const BOOL_OPT = ['True', 'False'];
const MAT_OPT = ['Studded', 'Smooth', 'Neon', 'Truss', 'Spawn', 'Inlet', 'Weld', 'Glue', 'Universal'];
const AXIS_OPT = ['X', 'Y', 'Z'];
const ROUND_OPT = ['round', 'floor', 'ceil', 'abs'];
const TRIG_OPT = ['sin', 'cos', 'sqrt', 'sign', 'pow2'];
const MINMAX_OPT = ['min', 'max'];
const STRCMP_OPT = ['equals', 'contains', 'starts with'];
const DISASTER_EVENTS_OPT = ['None', 'Double', 'LowGravity', 'TurboSpeed', 'Super', 'Blitz'];
const DISASTER_PHASES_OPT = ['Intermission', 'Grace', 'Active', 'Recap'];

export const BLOCK_SPECS: readonly BlockSpec[] = [
  // --- EVENTS (Hat blocks) ---
  { op: 'ev_game_start',      category: 'events', shape: 'hat', label: 'When Game Starts', fields: [] },
  { op: 'ev_round_start',     category: 'events', shape: 'hat', label: 'When Round Starts', fields: [] },
  { op: 'ev_brick_touched',   category: 'events', shape: 'hat', label: 'When Brick Touched', fields: [{ name: 'tag', label: 'tag', kind: 'text', default: 'button' }] },
  { op: 'ev_brick_interact',  category: 'events', shape: 'hat', label: 'When Brick Interacted [E]', fields: [{ name: 'tag', label: 'tag', kind: 'text', default: 'terminal' }] },
  { op: 'ev_brick_clicked',   category: 'events', shape: 'hat', label: 'When Brick Clicked', fields: [{ name: 'tag', label: 'tag', kind: 'text', default: 'clicker' }] },
  { op: 'ev_brick_destroyed', category: 'events', shape: 'hat', label: 'When Brick Destroyed', fields: [{ name: 'tag', label: 'tag', kind: 'text', default: 'target' }] },
  { op: 'ev_brick_impact',    category: 'events', shape: 'hat', label: 'When Brick Impacts', fields: [{ name: 'tag', label: 'tag', kind: 'text', default: 'crate' }, { name: 'minSpeed', label: 'spd >=', kind: 'number', default: 10 }] },
  { op: 'ev_player_spawn',    category: 'events', shape: 'hat', label: 'When Player Spawns', fields: [] },
  { op: 'ev_player_died',     category: 'events', shape: 'hat', label: 'When Player Dies', fields: [] },
  { op: 'ev_player_ko',       category: 'events', shape: 'hat', label: 'When Player Scores KO', fields: [] },
  { op: 'ev_tool_used',       category: 'events', shape: 'hat', label: 'When Tool Used', fields: [{ name: 'tool', kind: 'select', default: 'Any', options: TOOLS_OPT }] },
  { op: 'ev_custom_tool',     category: 'events', shape: 'hat', label: 'When Custom Tool Used', fields: [{ name: 'name', label: 'tool/ev', kind: 'text', default: 'Laser Blaster' }] },
  { op: 'ev_player_chat',     category: 'events', shape: 'hat', label: 'When Chat Contains', fields: [{ name: 'text', kind: 'text', default: '!open' }] },
  { op: 'ev_every_sec',       category: 'events', shape: 'hat', label: 'Every', fields: [{ name: 'sec', label: 'sec', kind: 'number', default: 1 }] },
  { op: 'ev_broadcast',       category: 'events', shape: 'hat', label: 'When Broadcast Received', fields: [{ name: 'msg', kind: 'text', default: 'go' }] },
  { op: 'ev_world_loaded',     category: 'events', shape: 'hat', label: 'When World Loaded', fields: [] },

  // --- CONTROL ---
  { op: 'ctrl_wait',          category: 'control', shape: 'stack',   label: 'Wait', fields: [{ name: 'sec', label: 'sec', kind: 'number', default: 1, socket: true }] },
  { op: 'ctrl_repeat',        category: 'control', shape: 'c-block', label: 'Repeat', fields: [{ name: 'times', label: 'times', kind: 'number', default: 5, socket: true }] },
  { op: 'ctrl_while',         category: 'control', shape: 'c-block', label: 'Repeat While', fields: [{ name: 'cond', kind: 'bool', default: true, socket: true }] },
  { op: 'ctrl_if',            category: 'control', shape: 'c-block', label: 'If', fields: [{ name: 'cond', kind: 'bool', default: true, socket: true }] },
  { op: 'ctrl_if_else',       category: 'control', shape: 'c-else',  label: 'If / Else', fields: [{ name: 'cond', kind: 'bool', default: true, socket: true }] },
  { op: 'ctrl_for_players',   category: 'control', shape: 'c-block', label: 'For Each Player', fields: [] },
  { op: 'ctrl_for_team',      category: 'control', shape: 'c-block', label: 'For Each Player on Team', fields: [{ name: 'team', kind: 'select', default: 'Red', options: TEAMS_OPT, socket: true }] },
  { op: 'ctrl_broadcast',     category: 'control', shape: 'stack',   label: 'Broadcast', fields: [{ name: 'msg', kind: 'text', default: 'go' }] },
  { op: 'ctrl_break',         category: 'control', shape: 'stack',   label: 'Break Loop', fields: [] },
  { op: 'ctrl_continue',      category: 'control', shape: 'stack',   label: 'Continue Loop', fields: [] },
  { op: 'ctrl_stop',          category: 'control', shape: 'stack',   label: 'Stop This Script', fields: [] },

  // --- WORLD & BRICKS ---
  { op: 'w_move_bricks',      category: 'world', shape: 'stack', label: 'Move Bricks', fields: [{ name: 'tag', kind: 'text', default: 'door' }, { name: 'dx', label: 'X', kind: 'number', default: 0, socket: true }, { name: 'dy', label: 'Y', kind: 'number', default: 4, socket: true }, { name: 'dz', label: 'Z', kind: 'number', default: 0, socket: true }] },
  { op: 'w_set_pos',          category: 'world', shape: 'stack', label: 'Set Bricks Pos', fields: [{ name: 'tag', kind: 'text', default: 'door' }, { name: 'x', label: 'X', kind: 'number', default: 0, socket: true }, { name: 'y', label: 'Y', kind: 'number', default: 4, socket: true }, { name: 'z', label: 'Z', kind: 'number', default: 0, socket: true }] },
  { op: 'w_set_material',     category: 'world', shape: 'stack', label: 'Set Bricks Material', fields: [{ name: 'tag', kind: 'text', default: 'door' }, { name: 'mat', kind: 'select', default: 'Neon', options: MAT_OPT }] },
  { op: 'w_scale_bricks',     category: 'world', shape: 'stack', label: 'Set Bricks Size', fields: [{ name: 'tag', kind: 'text', default: 'door' }, { name: 'sx', label: 'SX', kind: 'number', default: 4, socket: true }, { name: 'sy', label: 'SY', kind: 'number', default: 4, socket: true }, { name: 'sz', label: 'SZ', kind: 'number', default: 4, socket: true }] },
  { op: 'w_rotate_bricks',    category: 'world', shape: 'stack', label: 'Rotate Bricks 90°', fields: [{ name: 'tag', kind: 'text', default: 'door' }, { name: 'turns', label: 'turns', kind: 'number', default: 1, socket: true }] },
  { op: 'w_set_color',        category: 'world', shape: 'stack', label: 'Set Bricks Color', fields: [{ name: 'tag', kind: 'text', default: 'door' }, { name: 'colorIdx', kind: 'color', default: 2 }] },
  { op: 'w_set_alpha',        category: 'world', shape: 'stack', label: 'Set Bricks Transparency', fields: [{ name: 'tag', kind: 'text', default: 'door' }, { name: 'alpha', label: '0..1', kind: 'number', default: 0.5, socket: true }] },
  { op: 'w_set_active',       category: 'world', shape: 'stack', label: 'Set Bricks Active', fields: [{ name: 'tag', kind: 'text', default: 'door' }, { name: 'val', kind: 'select', default: 'False', options: BOOL_OPT }] },
  { op: 'w_set_solid',        category: 'world', shape: 'stack', label: 'Set Bricks Solid', fields: [{ name: 'tag', kind: 'text', default: 'door' }, { name: 'val', kind: 'select', default: 'False', options: BOOL_OPT }] },
  { op: 'w_set_anchored',     category: 'world', shape: 'stack', label: 'Set Bricks Anchored', fields: [{ name: 'tag', kind: 'text', default: 'bridge' }, { name: 'val', kind: 'select', default: 'False', options: BOOL_OPT }] },
  { op: 'w_apply_impulse',    category: 'world', shape: 'stack', label: 'Apply Impulse to Bricks', fields: [{ name: 'tag', kind: 'text', default: 'crate' }, { name: 'ix', label: 'IX', kind: 'number', default: 0, socket: true }, { name: 'iy', label: 'IY', kind: 'number', default: 30, socket: true }, { name: 'iz', label: 'IZ', kind: 'number', default: 0, socket: true }] },
  { op: 'w_break_joints',     category: 'world', shape: 'stack', label: 'Break Joints on Tag', fields: [{ name: 'tag', kind: 'text', default: 'tower' }] },
  { op: 'w_set_kill',         category: 'world', shape: 'stack', label: 'Set Bricks Kill-Brick', fields: [{ name: 'tag', kind: 'text', default: 'lava' }, { name: 'val', kind: 'select', default: 'True', options: BOOL_OPT }] },
  { op: 'w_spawn_brick',      category: 'world', shape: 'stack', label: 'Spawn Temp Brick', fields: [{ name: 'x', label: 'X', kind: 'number', default: 0, socket: true }, { name: 'y', label: 'Y', kind: 'number', default: 4, socket: true }, { name: 'z', label: 'Z', kind: 'number', default: 0, socket: true }, { name: 'colorIdx', kind: 'color', default: 0 }, { name: 'life', label: 'sec', kind: 'number', default: 5 }] },
  { op: 'w_explosion',        category: 'world', shape: 'stack', label: 'Create Explosion', fields: [{ name: 'x', label: 'X', kind: 'number', default: 0, socket: true }, { name: 'y', label: 'Y', kind: 'number', default: 4, socket: true }, { name: 'z', label: 'Z', kind: 'number', default: 0, socket: true }, { name: 'r', label: 'rad', kind: 'number', default: 8 }] },
  { op: 'w_gravity',          category: 'world', shape: 'stack', label: 'Set World Gravity', fields: [{ name: 'g', kind: 'number', default: 32, socket: true }] },
  { op: 'w_fluid_level',      category: 'world', shape: 'stack', label: 'Set Hazard Fluid Y', fields: [{ name: 'y', kind: 'number', default: 2, socket: true }] },
  { op: 'w_disaster',         category: 'world', shape: 'stack', label: 'Trigger Disaster', fields: [{ name: 'kind', kind: 'select', default: 'Meteor Shower', options: DISASTERS_OPT }] },
  { op: 'w_disaster_config',  category: 'world', shape: 'stack', label: 'Configure Disaster', fields: [{ name: 'disaster2', label: '2nd', kind: 'select', default: 'None', options: DISASTERS_OPT }, { name: 'event', label: 'event', kind: 'select', default: 'None', options: DISASTER_EVENTS_OPT }, { name: 'phase', label: 'phase', kind: 'select', default: 'Active', options: DISASTER_PHASES_OPT }, { name: 'fallDamage', label: 'fall', kind: 'select', default: 'True', options: BOOL_OPT }, { name: 'debrisDamage', label: 'debris', kind: 'select', default: 'True', options: BOOL_OPT }, { name: 'mapId', label: 'map', kind: 'number', default: '', socket: true }] },
  { op: 'w_combat_rules',     category: 'world', shape: 'stack', label: 'Set Combat Rules', fields: [{ name: 'pvp', label: 'PvP', kind: 'select', default: 'True', options: BOOL_OPT }, { name: 'friendlyFire', label: 'FriendlyFire', kind: 'select', default: 'True', options: BOOL_OPT }] },
  { op: 'w_reset_map',        category: 'world', shape: 'stack', label: 'Reset Map', fields: [] },
  { op: 'w_atmosphere',       category: 'world', shape: 'stack', label: 'Set Sky Atmosphere', fields: [{ name: 'preset', kind: 'select', default: 'sunset', options: ATMOSPHERE_OPT }] },
  { op: 'w_set_prompt',       category: 'world', shape: 'stack', label: 'Set Brick [E] Prompt', fields: [{ name: 'tag', kind: 'text', default: 'terminal' }, { name: 'label', label: 'text', kind: 'text', default: 'Activate', socket: true }] },

  // --- PLAYER & COMBAT ---
  { op: 'p_tp_pos',           category: 'player', shape: 'stack', label: 'Teleport Player To', fields: [{ name: 'x', label: 'X', kind: 'number', default: 0, socket: true }, { name: 'y', label: 'Y', kind: 'number', default: 5, socket: true }, { name: 'z', label: 'Z', kind: 'number', default: 0, socket: true }] },
  { op: 'p_tp_tag',           category: 'player', shape: 'stack', label: 'Teleport Player To Brick', fields: [{ name: 'tag', kind: 'text', default: 'spawn_pad' }] },
  { op: 'p_launch',           category: 'player', shape: 'stack', label: 'Launch Player Vel', fields: [{ name: 'vx', label: 'VX', kind: 'number', default: 0, socket: true }, { name: 'vy', label: 'VY', kind: 'number', default: 42, socket: true }, { name: 'vz', label: 'VZ', kind: 'number', default: 0, socket: true }] },
  { op: 'p_damage',           category: 'player', shape: 'stack', label: 'Damage Player', fields: [{ name: 'amt', kind: 'number', default: 25, socket: true }] },
  { op: 'p_heal',             category: 'player', shape: 'stack', label: 'Heal Player', fields: [{ name: 'amt', kind: 'number', default: 25, socket: true }] },
  { op: 'p_max_hp',           category: 'player', shape: 'stack', label: 'Set Player Max HP', fields: [{ name: 'hp', kind: 'number', default: 150, socket: true }] },
  { op: 'p_speed',            category: 'player', shape: 'stack', label: 'Set Player Walk Speed', fields: [{ name: 'spd', kind: 'number', default: 28, socket: true }] },
  { op: 'p_jump',             category: 'player', shape: 'stack', label: 'Set Player Jump Power', fields: [{ name: 'jmp', kind: 'number', default: 38, socket: true }] },
  { op: 'p_give_tool',        category: 'player', shape: 'stack', label: 'Give Player Tool', fields: [{ name: 'tool', kind: 'select', default: 'Sword', options: TOOLS_OPT.slice(1) }] },
  { op: 'p_give_custom_tool', category: 'player', shape: 'stack', label: 'Give Custom Tool', fields: [{ name: 'name', label: 'name', kind: 'text', default: 'Laser Blaster', socket: true }] },
  { op: 'p_clear_tools',      category: 'player', shape: 'stack', label: 'Clear Player Tools', fields: [] },
  { op: 'p_set_team',         category: 'player', shape: 'stack', label: 'Set Player Team', fields: [{ name: 'team', kind: 'select', default: 'Red', options: TEAMS_OPT, socket: true }] },
  { op: 't_add_score',        category: 'player', shape: 'stack', label: 'Add Team Score', fields: [{ name: 'team', kind: 'select', default: 'Red', options: TEAMS_OPT, socket: true }, { name: 'by', label: 'by', kind: 'number', default: 1, socket: true }] },
  { op: 't_set_score',        category: 'player', shape: 'stack', label: 'Set Team Score', fields: [{ name: 'team', kind: 'select', default: 'Red', options: TEAMS_OPT, socket: true }, { name: 'val', label: 'to', kind: 'number', default: 0, socket: true }] },
  { op: 'p_add_score',        category: 'player', shape: 'stack', label: 'Add Player Score', fields: [{ name: 'amt', kind: 'number', default: 1, socket: true }] },
  { op: 'p_award_tix',        category: 'player', shape: 'stack', label: 'Award Player Tix', fields: [{ name: 'amt', kind: 'number', default: 5 }] },
  { op: 'p_respawn',          category: 'player', shape: 'stack', label: 'Respawn Player', fields: [] },
  { op: 'p_eliminate',        category: 'player', shape: 'stack', label: 'Eliminate Player', fields: [] },
  { op: 'p_portal_place',     category: 'player', shape: 'stack', label: 'Portal Player To Place', fields: [{ name: 'place', label: 'placeId', kind: 'text', default: 'crossroads', socket: true }] },
  { op: 'p_award_badge',      category: 'player', shape: 'stack', label: 'Award Badge', fields: [{ name: 'badge', label: 'badgeId', kind: 'text', default: 'obby_nodeath', socket: true }] },
  // Character look: runtime-only overrides of the player's character (never their saved avatar)
  { op: 'p_play_anim',        category: 'player', shape: 'stack', label: 'Play Animation', fields: [{ name: 'name', label: 'name', kind: 'text', default: 'Wave', socket: true }] },
  { op: 'p_stop_anim',        category: 'player', shape: 'stack', label: 'Stop Animation', fields: [] },
  { op: 'p_body_color',       category: 'player', shape: 'stack', label: 'Set Body Color', fields: [{ name: 'part', kind: 'select', default: 'Shirt', options: BODY_PARTS_OPT }, { name: 'colorIdx', kind: 'color', default: 3 }] },
  { op: 'p_body_scale',       category: 'player', shape: 'stack', label: 'Set Body Scale', fields: [{ name: 'w', label: 'width', kind: 'number', default: 1, socket: true }, { name: 'h', label: 'height', kind: 'number', default: 1.5, socket: true }] },
  { op: 'p_add_accessory',    category: 'player', shape: 'stack', label: 'Attach Brick Accessory', fields: [{ name: 'tag', kind: 'text', default: 'crown', socket: true }, { name: 'part', kind: 'select', default: 'Head', options: ACC_PARTS_OPT }, { name: 'x', label: 'X', kind: 'number', default: 0 }, { name: 'y', label: 'Y', kind: 'number', default: 1.4 }, { name: 'z', label: 'Z', kind: 'number', default: 0 }] },
  { op: 'p_clear_accessories', category: 'player', shape: 'stack', label: 'Clear Brick Accessories', fields: [] },
  { op: 'p_avatar_item',      category: 'player', shape: 'stack', label: 'Avatar Item', fields: [{ name: 'item', kind: 'select', default: 'Hat', options: ['Hat', 'Shirt'] }, { name: 'mode', kind: 'select', default: 'Hide', options: ['Hide', 'Show'] }] },
  { op: 'p_reset_character',  category: 'player', shape: 'stack', label: 'Reset Character Look', fields: [] },

  // --- SENSING (Reporters & Booleans) ---
  { op: 's_player_name',      category: 'sensing', shape: 'reporter', label: 'Player Name', fields: [] },
  { op: 's_player_hp',        category: 'sensing', shape: 'reporter', label: 'Player HP', fields: [] },
  { op: 's_player_score',     category: 'sensing', shape: 'reporter', label: 'Player Score', fields: [] },
  { op: 's_player_coord',     category: 'sensing', shape: 'reporter', label: 'Player Coord', fields: [{ name: 'axis', kind: 'select', default: 'Y', options: AXIS_OPT }] },
  { op: 's_player_speed',     category: 'sensing', shape: 'reporter', label: 'Player Speed', fields: [] },
  { op: 's_player_grounded',  category: 'sensing', shape: 'boolean',  label: 'Player On Ground?', fields: [] },
  { op: 's_player_team',      category: 'sensing', shape: 'reporter', label: 'Player Team', fields: [] },
  { op: 's_player_tool',      category: 'sensing', shape: 'reporter', label: 'Equipped Tool Name', fields: [] },
  { op: 's_player_alive',     category: 'sensing', shape: 'boolean',  label: 'Player Alive?', fields: [] },
  { op: 's_player_touching',  category: 'sensing', shape: 'boolean',  label: 'Player Touching', fields: [{ name: 'tag', kind: 'text', default: 'hill' }] },
  { op: 's_player_near_tag',  category: 'sensing', shape: 'boolean',  label: 'Player Near Brick', fields: [{ name: 'tag', kind: 'text', default: 'target' }, { name: 'dist', label: '<=', kind: 'number', default: 12, socket: true }] },
  { op: 's_dist_to_tag',      category: 'sensing', shape: 'reporter', label: 'Distance to Brick', fields: [{ name: 'tag', kind: 'text', default: 'target' }] },
  { op: 's_brick_coord',      category: 'sensing', shape: 'reporter', label: 'Brick Coord', fields: [{ name: 'tag', kind: 'text', default: 'target' }, { name: 'axis', kind: 'select', default: 'Y', options: AXIS_OPT }] },
  { op: 's_tag_count',        category: 'sensing', shape: 'reporter', label: 'Active Bricks Count', fields: [{ name: 'tag', kind: 'text', default: 'coin' }] },
  { op: 's_alive_count',      category: 'sensing', shape: 'reporter', label: 'Alive Players Count', fields: [] },
  { op: 's_player_kos',       category: 'sensing', shape: 'reporter', label: 'Player Round KOs', fields: [] },
  { op: 's_team_spawn_alive', category: 'sensing', shape: 'boolean',  label: 'Team Spawn Alive?', fields: [{ name: 'team', kind: 'select', default: 'Red', options: TEAMS_OPT, socket: true }] },
  { op: 't_get_score',        category: 'sensing', shape: 'reporter', label: 'Team Score', fields: [{ name: 'team', kind: 'select', default: 'Red', options: TEAMS_OPT, socket: true }] },
  { op: 't_player_count',     category: 'sensing', shape: 'reporter', label: 'Team Player Count', fields: [{ name: 'team', kind: 'select', default: 'Red', options: TEAMS_OPT, socket: true }] },
  { op: 's_player_count',     category: 'sensing', shape: 'reporter', label: 'Total Players', fields: [] },
  { op: 's_round_time',       category: 'sensing', shape: 'reporter', label: 'Round Time Left', fields: [] },
  { op: 's_sim_time',         category: 'sensing', shape: 'reporter', label: 'Game Time (sec)', fields: [] },
  { op: 's_brick_active',     category: 'sensing', shape: 'boolean',  label: 'Brick Active?', fields: [{ name: 'tag', kind: 'text', default: 'door' }] },
  { op: 's_last_clicked_tag', category: 'sensing', shape: 'reporter', label: 'Last Clicked Tag', fields: [] },
  { op: 's_this_brick_idx',   category: 'sensing', shape: 'reporter', label: 'This Brick Index', fields: [] },
  { op: 's_last_event_data',  category: 'sensing', shape: 'reporter', label: 'Last Event Data', fields: [] },

  { op: 'gp_owns_pass',        category: 'sensing', shape: 'boolean',  label: 'Player Owns Gamepass?', fields: [{ name: 'pass', label: 'id/name', kind: 'text', default: 'VIP', socket: true }] },

  // --- OPERATORS ---
  { op: 'op_math',            category: 'operators', shape: 'reporter', label: 'Math', fields: [{ name: 'a', kind: 'number', default: 1, socket: true }, { name: 'fn', kind: 'select', default: '+', options: ['+', '-', '*', '/', 'mod'] }, { name: 'b', kind: 'number', default: 1, socket: true }] },
  { op: 'op_random',          category: 'operators', shape: 'reporter', label: 'Random', fields: [{ name: 'min', kind: 'number', default: 1, socket: true }, { name: 'max', label: 'to', kind: 'number', default: 10, socket: true }] },
  { op: 'op_random_float',    category: 'operators', shape: 'reporter', label: 'Random Decimal', fields: [{ name: 'min', kind: 'number', default: 0, socket: true }, { name: 'max', label: 'to', kind: 'number', default: 1, socket: true }] },
  { op: 'op_cmp',             category: 'operators', shape: 'boolean',  label: 'Compare', fields: [{ name: 'a', kind: 'number', default: 0, socket: true }, { name: 'fn', kind: 'select', default: '>=', options: ['=', '!=', '<', '>', '<=', '>='] }, { name: 'b', kind: 'number', default: 10, socket: true }] },
  { op: 'op_logic',           category: 'operators', shape: 'boolean',  label: 'Logic', fields: [{ name: 'a', kind: 'bool', default: true, socket: true }, { name: 'fn', kind: 'select', default: 'and', options: ['and', 'or'] }, { name: 'b', kind: 'bool', default: true, socket: true }] },
  { op: 'op_not',             category: 'operators', shape: 'boolean',  label: 'Not', fields: [{ name: 'a', kind: 'bool', default: false, socket: true }] },
  { op: 'op_join',            category: 'operators', shape: 'reporter', label: 'Join Text', fields: [{ name: 'a', kind: 'text', default: 'Score: ', socket: true }, { name: 'b', kind: 'text', default: '0', socket: true }] },
  { op: 'op_str_cmp',         category: 'operators', shape: 'boolean',  label: 'Text Check', fields: [{ name: 'a', kind: 'text', default: '', socket: true }, { name: 'fn', kind: 'select', default: 'equals', options: STRCMP_OPT }, { name: 'b', kind: 'text', default: '', socket: true }] },
  { op: 'op_str_len',         category: 'operators', shape: 'reporter', label: 'Text Length', fields: [{ name: 'a', kind: 'text', default: 'hello', socket: true }] },
  { op: 'op_round',           category: 'operators', shape: 'reporter', label: 'Math Fn', fields: [{ name: 'fn', kind: 'select', default: 'round', options: ROUND_OPT }, { name: 'a', kind: 'number', default: 3.7, socket: true }] },
  { op: 'op_trig',            category: 'operators', shape: 'reporter', label: 'Trig / Sci', fields: [{ name: 'fn', kind: 'select', default: 'sin', options: TRIG_OPT }, { name: 'a', kind: 'number', default: 45, socket: true }] },
  { op: 'op_minmax',          category: 'operators', shape: 'reporter', label: 'Min / Max', fields: [{ name: 'fn', kind: 'select', default: 'min', options: MINMAX_OPT }, { name: 'a', kind: 'number', default: 0, socket: true }, { name: 'b', kind: 'number', default: 10, socket: true }] },
  { op: 'op_lerp',            category: 'operators', shape: 'reporter', label: 'Lerp', fields: [{ name: 'a', label: 'from', kind: 'number', default: 0, socket: true }, { name: 'b', label: 'to', kind: 'number', default: 10, socket: true }, { name: 't', label: 't', kind: 'number', default: 0.5, socket: true }] },
  { op: 'op_clamp',           category: 'operators', shape: 'reporter', label: 'Clamp', fields: [{ name: 'val', label: 'v', kind: 'number', default: 5, socket: true }, { name: 'min', kind: 'number', default: 0, socket: true }, { name: 'max', label: 'max', kind: 'number', default: 10, socket: true }] },

  // --- VARIABLES ---
  { op: 'var_set',            category: 'variables', shape: 'stack',    label: 'Set Var', fields: [{ name: 'name', kind: 'text', default: 'score' }, { name: 'val', label: 'to', kind: 'number', default: 0, socket: true }] },
  { op: 'var_change',         category: 'variables', shape: 'stack',    label: 'Change Var', fields: [{ name: 'name', kind: 'text', default: 'score' }, { name: 'by', label: 'by', kind: 'number', default: 1, socket: true }] },
  { op: 'var_get',            category: 'variables', shape: 'reporter', label: 'Var', fields: [{ name: 'name', kind: 'text', default: 'score' }] },
  { op: 'pvar_set',           category: 'variables', shape: 'stack',    label: 'Set Player Var', fields: [{ name: 'name', kind: 'text', default: 'coins' }, { name: 'val', label: 'to', kind: 'number', default: 0, socket: true }] },
  { op: 'pvar_get',           category: 'variables', shape: 'reporter', label: 'Player Var', fields: [{ name: 'name', kind: 'text', default: 'coins' }] },
  // --- DATASTORE ---
  { op: 'ds_save_pvar',        category: 'datastore', shape: 'stack',    label: 'Save Player Data', fields: [{ name: 'key', kind: 'text', default: 'coins' }, { name: 'val', label: 'to', kind: 'text', default: '0', socket: true }] },
  { op: 'ds_add_pvar',         category: 'datastore', shape: 'stack',    label: 'Add Player Data', fields: [{ name: 'key', kind: 'text', default: 'coins' }, { name: 'by', label: 'by', kind: 'number', default: 1, socket: true }] },
  { op: 'ds_load_pvar',        category: 'datastore', shape: 'reporter', label: 'Saved Player Data', fields: [{ name: 'key', kind: 'text', default: 'coins' }, { name: 'def', label: 'default', kind: 'text', default: '0', socket: true }] },
  { op: 'ds_delete_pvar',      category: 'datastore', shape: 'stack',    label: 'Delete Player Data', fields: [{ name: 'key', kind: 'text', default: 'coins' }] },
  { op: 'ds_has_pvar',         category: 'datastore', shape: 'boolean',  label: 'Has Player Data?', fields: [{ name: 'key', kind: 'text', default: 'coins' }] },
  { op: 'ds_save_global',      category: 'datastore', shape: 'stack',    label: 'Save Global Data', fields: [{ name: 'key', kind: 'text', default: 'highScore' }, { name: 'val', label: 'to', kind: 'text', default: '0', socket: true }] },
  { op: 'ds_load_global',      category: 'datastore', shape: 'reporter', label: 'Saved Global Data', fields: [{ name: 'key', kind: 'text', default: 'highScore' }, { name: 'def', label: 'default', kind: 'text', default: '0', socket: true }] },
  { op: 'ds_lb_set',           category: 'datastore', shape: 'stack',    label: 'Set Leaderboard Score', fields: [{ name: 'board', kind: 'text', default: 'Wins' }, { name: 'score', label: 'to', kind: 'number', default: 0, socket: true }] },
  { op: 'ds_lb_top_name',      category: 'datastore', shape: 'reporter', label: 'Leaderboard Top Name', fields: [{ name: 'board', kind: 'text', default: 'Wins' }, { name: 'pos', label: 'place', kind: 'number', default: 1, socket: true }] },
  { op: 'ds_lb_top_score',     category: 'datastore', shape: 'reporter', label: 'Leaderboard Top Score', fields: [{ name: 'board', kind: 'text', default: 'Wins' }, { name: 'pos', label: 'place', kind: 'number', default: 1, socket: true }] },
  { op: 'ds_lb_rank',          category: 'datastore', shape: 'reporter', label: 'My Leaderboard Rank', fields: [{ name: 'board', kind: 'text', default: 'Wins' }] },

  // --- UI, AUDIO & ROUNDS ---
  { op: 'ui_banner',          category: 'ui', shape: 'stack', label: 'Show Banner', fields: [{ name: 'text', kind: 'text', default: 'Door Opened!', socket: true }] },
  { op: 'ui_chat',            category: 'ui', shape: 'stack', label: 'Send System Chat', fields: [{ name: 'text', kind: 'text', default: 'Welcome!', socket: true }] },
  { op: 'ui_sound',           category: 'ui', shape: 'stack', label: 'Play Sound', fields: [{ name: 'sound', kind: 'select', default: 'Chime', options: SOUNDS_OPT }] },
  { op: 'ui_sound_at_tag',    category: 'ui', shape: 'stack', label: 'Play 3D Sound at Tag', fields: [{ name: 'tag', kind: 'text', default: 'speaker' }, { name: 'sound', kind: 'select', default: 'Chime', options: SOUNDS_OPT }] },
  { op: 'ui_ambient',         category: 'ui', shape: 'stack', label: 'Set Ambient Loop', fields: [{ name: 'kind', kind: 'select', default: 'wind', options: ['wind', 'rain', 'water', 'neon', 'cave'] }, { name: 'vol', label: 'vol', kind: 'number', default: 0.2, socket: true }] },
  { op: 'ui_custom_sfx',      category: 'ui', shape: 'stack', label: 'Play Custom SFX', fields: [{ name: 'name', kind: 'text', default: 'Coin Pickup', socket: true }] },
  { op: 'ui_hud_stat',        category: 'ui', shape: 'stack', label: 'Set HUD Stat', fields: [{ name: 'label', kind: 'text', default: 'Score' }, { name: 'val', label: 'to', kind: 'text', default: '0', socket: true }] },
  { op: 'ui_round_timer',     category: 'ui', shape: 'stack', label: 'Set Round Timer', fields: [{ name: 'sec', kind: 'number', default: 60, socket: true }] },
  { op: 'ui_end_round',       category: 'ui', shape: 'stack', label: 'End Round Winner', fields: [{ name: 'text', kind: 'text', default: 'Round Complete!', socket: true }] },

  // --- CUSTOM GUI ---
  { op: 'ev_gui_click',       category: 'ui', shape: 'hat', label: 'When GUI Button Clicked', fields: [{ name: 'name', kind: 'text', default: 'Buy' }] },
  { op: 'ev_gui_grid_click',  category: 'ui', shape: 'hat', label: 'When GUI Grid Item Clicked', fields: [{ name: 'grid', kind: 'text', default: 'Shop' }] },
  { op: 's_gui_item',         category: 'ui', shape: 'reporter', label: 'Clicked Item Id', fields: [] },
  { op: 'gui_set_text',       category: 'ui', shape: 'stack', label: 'Set GUI Text', fields: [{ name: 'name', kind: 'text', default: 'Label' }, { name: 'text', kind: 'text', default: 'Hello!', socket: true }] },
  { op: 'gui_visible',        category: 'ui', shape: 'stack', label: 'Show/Hide GUI', fields: [{ name: 'name', kind: 'text', default: 'Panel' }, { name: 'mode', kind: 'select', default: 'show', options: ['show', 'hide', 'toggle'] }] },
  { op: 'gui_set_bar',        category: 'ui', shape: 'stack', label: 'Set GUI Bar', fields: [{ name: 'name', kind: 'text', default: 'HP' }, { name: 'val', label: 'to', kind: 'number', default: 1, socket: true }] },
  { op: 'gui_set_color',      category: 'ui', shape: 'stack', label: 'Set GUI Color', fields: [{ name: 'name', kind: 'text', default: 'Panel' }, { name: 'part', kind: 'select', default: 'bg', options: ['bg', 'text', 'border', 'bar'] }, { name: 'hex', kind: 'text', default: '#222222' }] },
  { op: 'gui_set_icon',       category: 'ui', shape: 'stack', label: 'Set GUI Icon', fields: [{ name: 'name', kind: 'text', default: 'Icon' }, { name: 'icon', kind: 'text', default: 'heart' }] },
  { op: 'gui_grid_add',       category: 'ui', shape: 'stack', label: 'Add Grid Item', fields: [{ name: 'grid', kind: 'text', default: 'Shop' }, { name: 'id', kind: 'text', default: 'sword', socket: true }, { name: 'icon', kind: 'text', default: 'coin' }, { name: 'text', kind: 'text', default: 'Sword', socket: true }] },
  { op: 'gui_grid_remove',    category: 'ui', shape: 'stack', label: 'Remove Grid Item', fields: [{ name: 'grid', kind: 'text', default: 'Shop' }, { name: 'id', kind: 'text', default: 'sword', socket: true }] },
  { op: 'gui_grid_clear',     category: 'ui', shape: 'stack', label: 'Clear Grid', fields: [{ name: 'grid', kind: 'text', default: 'Shop' }] },

  // --- NETWORK / REMOTE EVENTS (Roblox-style Server <-> Client) ---
  { op: 'ev_server_event',    category: 'events', shape: 'hat', label: 'When Server Event', fields: [{ name: 'name', kind: 'text', default: 'buy_item' }] },
  { op: 'ev_client_event',    category: 'events', shape: 'hat', label: 'When Client Event', fields: [{ name: 'name', kind: 'text', default: 'show_fx' }] },
  { op: 'net_fire_server',    category: 'ui', shape: 'stack', label: 'Fire Server Event', fields: [{ name: 'name', kind: 'text', default: 'buy_item' }, { name: 'data', label: 'data', kind: 'text', default: '', socket: true }] },
  { op: 'net_fire_client',    category: 'ui', shape: 'stack', label: 'Fire Client Event', fields: [{ name: 'target', kind: 'select', default: 'Player', options: ['Player', 'All'] }, { name: 'name', kind: 'text', default: 'show_fx' }, { name: 'data', label: 'data', kind: 'text', default: '', socket: true }] },
];

export const BLOCK_SPEC_MAP: Record<string, BlockSpec> = Object.fromEntries(
  BLOCK_SPECS.map((s) => [s.op, s])
);

let nextBlockSeq = 1;
export function makeBlock(
  op: string,
  fields?: Record<string, string | number | boolean>,
  inputs?: Record<string, BlockNode | null>,
  body?: BlockNode[],
  elseBody?: BlockNode[]
): BlockNode {
  const spec = BLOCK_SPEC_MAP[op];
  const mergedFields: Record<string, string | number | boolean> = {};
  if (spec) {
    for (const f of spec.fields) mergedFields[f.name] = f.default;
  }
  if (fields) Object.assign(mergedFields, fields);
  return {
    id: 'blk-' + (nextBlockSeq++) + '-' + Math.random().toString(36).slice(2, 5),
    op,
    fields: mergedFields,
    inputs: inputs ? { ...inputs } : {},
    body: spec && (spec.shape === 'c-block' || spec.shape === 'c-else') ? (body || []) : undefined,
    elseBody: spec && spec.shape === 'c-else' ? (elseBody || []) : undefined,
  };
}

export interface ScriptTemplateDef {
  id: string;
  name: string;
  desc: string;
  build: () => BlockScriptDoc;
}

export const SCRIPT_TEMPLATES: readonly ScriptTemplateDef[] = [
  {
    id: 'tpl_button_door',
    name: 'Button Opens Door',
    desc: 'Touch "button" → hide "door", show banner, play Chime, +1 score, wait 3s, close "door".',
    build: () => ({
      id: 'scr-' + Math.random().toString(36).slice(2, 8),
      name: 'Button Opens Door',
      enabled: true,
      targetTag: 'button',
      stacks: [[
        makeBlock('ev_brick_touched', { tag: 'button' }),
        makeBlock('w_set_active', { tag: 'door', val: 'False' }),
        makeBlock('ui_banner', { text: 'Door Opened!' }),
        makeBlock('ui_sound', { sound: 'Chime' }),
        makeBlock('p_add_score', { amt: 1 }),
        makeBlock('var_change', { name: 'opens', by: 1 }),
        makeBlock('ui_hud_stat', { label: 'Door Opens', val: '0' }, { val: makeBlock('var_get', { name: 'opens' }) }),
        makeBlock('ctrl_wait', { sec: 3 }),
        makeBlock('w_set_active', { tag: 'door', val: 'True' }),
      ]],
    }),
  },
  {
    id: 'tpl_coin_collector',
    name: 'Coin Collector',
    desc: 'Touch "coin" → hide brick, play Chime, +1 score & HUD update, respawn after 5s.',
    build: () => ({
      id: 'scr-' + Math.random().toString(36).slice(2, 8),
      name: 'Coin Collector',
      enabled: true,
      targetTag: 'coin',
      stacks: [[
        makeBlock('ev_brick_touched', { tag: 'coin' }),
        makeBlock('w_set_active', { tag: 'coin', val: 'False' }),
        makeBlock('ui_sound', { sound: 'Chime' }),
        makeBlock('p_add_score', { amt: 1 }),
        makeBlock('var_change', { name: 'coins', by: 1 }),
        makeBlock('ui_hud_stat', { label: 'Coins', val: '0' }, { val: makeBlock('var_get', { name: 'coins' }) }),
        makeBlock('ctrl_wait', { sec: 5 }),
        makeBlock('w_set_active', { tag: 'coin', val: 'True' }),
      ]],
    }),
  },
  {
    id: 'tpl_speed_zone',
    name: 'Speed & Low-Gravity Zone',
    desc: 'Touch "boost" → boost walk speed & jump power for 5 seconds, then reset.',
    build: () => ({
      id: 'scr-' + Math.random().toString(36).slice(2, 8),
      name: 'Speed & Low-Gravity Zone',
      enabled: true,
      targetTag: 'boost',
      stacks: [[
        makeBlock('ev_brick_touched', { tag: 'boost' }),
        makeBlock('p_speed', { spd: 32 }),
        makeBlock('p_jump', { jmp: 42 }),
        makeBlock('ui_banner', { text: 'Speed & Jump Boost Active!' }),
        makeBlock('ui_sound', { sound: 'Bounce' }),
        makeBlock('ctrl_wait', { sec: 5 }),
        makeBlock('p_speed', { spd: 16.5 }),
        makeBlock('p_jump', { jmp: 25.5 }),
      ]],
    }),
  },
  {
    id: 'tpl_rising_lava',
    name: 'Rising Lava Survival',
    desc: 'On round start → announce warning and steadily raise the hazard fluid every 0.5s.',
    build: () => ({
      id: 'scr-' + Math.random().toString(36).slice(2, 8),
      name: 'Rising Lava Survival',
      enabled: true,
      stacks: [[
        makeBlock('ev_round_start'),
        makeBlock('var_set', { name: 'lavaY', val: -4 }),
        makeBlock('ui_banner', { text: 'Warning: Rising Lava!' }),
        makeBlock('ctrl_repeat', { times: 40 }, {}, [
          makeBlock('var_change', { name: 'lavaY', by: 0.5 }),
          makeBlock('w_fluid_level', { y: 0 }, { y: makeBlock('var_get', { name: 'lavaY' }) }),
          makeBlock('ctrl_wait', { sec: 0.5 }),
        ]),
      ]],
    }),
  },
  {
    id: 'tpl_koth',
    name: 'King of the Hill',
    desc: 'Every 1s → for each player touching "hill" → +1 score & HUD stat; win at 20 points.',
    build: () => ({
      id: 'scr-' + Math.random().toString(36).slice(2, 8),
      name: 'King of the Hill',
      enabled: true,
      stacks: [[
        makeBlock('ev_every_sec', { sec: 1 }),
        makeBlock('ctrl_for_players', {}, {}, [
          makeBlock('ctrl_if', {}, { cond: makeBlock('s_player_touching', { tag: 'hill' }) }, [
            makeBlock('p_add_score', { amt: 1 }),
            makeBlock('ui_hud_stat', { label: 'Hill Points', val: '0' }, { val: makeBlock('s_player_score') }),
            makeBlock('ctrl_if', {}, { cond: makeBlock('op_cmp', { fn: '>=', b: 20 }, { a: makeBlock('s_player_score') }) }, [
              makeBlock('ui_end_round', { text: 'King of the Hill Victor!' }),
            ]),
          ]),
        ]),
      ]],
    }),
  },
  {
    id: 'tpl_click_shop',
    name: 'ClickDetector Tool Dispenser',
    desc: 'Click brick tagged "clicker" → give Custom Tool "Laser Blaster", announce & chime.',
    build: () => ({
      id: 'scr-' + Math.random().toString(36).slice(2, 8),
      name: 'ClickDetector Tool Dispenser',
      enabled: true,
      targetTag: 'clicker',
      stacks: [[
        makeBlock('ev_brick_clicked', { tag: 'clicker' }),
        makeBlock('p_give_custom_tool', { name: 'Laser Blaster' }),
        makeBlock('ui_banner', { text: 'Equipped Laser Blaster!' }),
        makeBlock('ui_sound', { sound: 'Chime' }),
      ]],
    }),
  },
  {
    id: 'tpl_rpg_hud',
    name: 'RPG HUD',
    desc: 'Ability bar (Z/X/C, cooldown bars), coin counter, and B-toggled inventory grid. Applies its sample GUI to an empty place. The banner shows to everyone in multiplayer.',
    build: () => ({
      id: 'scr-' + Math.random().toString(36).slice(2, 8),
      name: 'RPG HUD',
      enabled: true,
      targetTag: 'coin',
      stacks: [
        [
          makeBlock('ev_player_spawn'),
          makeBlock('gui_set_text', { name: 'Coins' }, { text: makeBlock('ds_load_pvar', { key: 'coins', def: '0' }) }),
        ],
        [
          makeBlock('ev_gui_click', { name: 'AbilityZ' }),
          makeBlock('ui_banner', { text: 'Fire!' }),
          makeBlock('gui_set_bar', { name: 'CooldownZ', val: 0 }),
        ],
        [
          makeBlock('ev_gui_click', { name: 'AbilityX' }),
          makeBlock('ui_banner', { text: 'Ice!' }),
          makeBlock('gui_set_bar', { name: 'CooldownX', val: 0 }),
        ],
        [
          makeBlock('ev_gui_click', { name: 'AbilityC' }),
          makeBlock('ui_banner', { text: 'Lightning!' }),
          makeBlock('gui_set_bar', { name: 'CooldownC', val: 0 }),
        ],
        [
          makeBlock('ev_gui_click', { name: 'BagButton' }),
          makeBlock('gui_visible', { name: 'InventoryPanel', mode: 'toggle' }),
        ],
        [
          makeBlock('ev_brick_touched', { tag: 'coin' }),
          makeBlock('ds_add_pvar', { key: 'coins', by: 1 }),
          makeBlock('gui_set_text', { name: 'Coins' }, { text: makeBlock('ds_load_pvar', { key: 'coins', def: '0' }) }),
          makeBlock('gui_grid_add', { grid: 'Inventory', id: 'coin', icon: 'coin', text: 'Coin' }),
        ],
        [
          makeBlock('ev_gui_grid_click', { grid: 'Inventory' }),
          makeBlock('ui_banner', {}, { text: makeBlock('op_join', { a: 'Picked: ', b: '' }, { b: makeBlock('s_gui_item') }) }),
        ],
      ],
    }),
  },
];
