/**
 * The tool-call events' messages (`tool-event`, `tool-resend`, `tool-restatement`). Their types,
 * limits and checks. They ride unsequenced (`session.send`, like `laser`), so a page that does
 * not know them ignores them without a hole in its `seq` run. An event is told once, when it
 * happens; its place in its sender's run of numbers is what makes a lost one askable again.
 * Nothing is stored anywhere but the relay's window of recent events, which serves the resends.
 */
import { SCENE_RANGES } from '../scene/sceneLimits';

export const MARK_LIMITS = {
  /** A sender's events the relay keeps for the resends, per sender. */
  cachePerSender: 1000,
  /** The most flat numbers (x, y pairs) one restated measurement carries. */
  measurePoints: 128,
} as const;

/** The shape a measurement is made with: a ruler is a path with corners, the others are areas. */
export type WireShape = 'ruler' | 'circle' | 'cone' | 'square' | 'line';

/** The kinds the Draw tool draws as. */
export type WireDrawType = 'pen' | 'line' | 'rectangle' | 'circle';

/** A measurement's own look, where it is not its sender's (what only the GM's kept ones have). */
export interface WireMeasure {
  shape: WireShape;
  pts: readonly number[];
  width?: number;
  free?: true;
  color?: string;
  effect?: string;
  aura?: { token: string; reach: number };
  /** v4: who besides its maker and the GM may do what (`hidden`/`visible`/`write`/`owner`, by session id); unnamed sessions read. The GM's broadcast carries it; a player's own keep names none. */
  grants?: Record<string, 'hidden' | 'visible' | 'write' | 'owner'>;
  /** v4: the authoritative entity's id, told by the GM's broadcasts — how every client's mirror knows which entity a call names. */
  id?: string;
  /** The maker's session id, as the GM's broadcast tells it; a player's own keep names none (the relay knows the sender). */
  by?: string;
}

/** The look a drawing under way is drawn with. */
export interface WireDrawLook {
  color: string;
  width: number;
  opacity?: number;
  fill?: 'soft' | 'solid';
}

/**
 * A finished drawing, whole: what a player's fixed drawing tells the GM, who makes it a scene
 * fact. `pts` flat (x, y pairs, world pixels); a curve's `anchors` with them; a fill's `holes`;
 * a stamp's `icon`.
 */
export interface WireDrawing {
  type: WireDrawType | 'icon';
  pts: readonly number[];
  anchors?: readonly number[];
  holes?: ReadonlyArray<readonly number[]>;
  color: string;
  width: number;
  opacity?: number;
  fill?: 'soft' | 'solid';
  dash?: 'dashed' | 'dotted';
  ends?: 'end' | 'both';
  icon?: string;
}

/** The most flat numbers (x, y pairs, with a fill's holes and a curve's anchors among them) one fixed drawing carries. */
export const DRAW_KEEP_LIMITS = { points: 12_000 } as const;

/**
 * One tool call: a series opens with a start, runs through moves and waypoints, and closes with
 * an end. The same `series` number names one sender's one continuous gesture from start to end; a
 * new start of the same sender and the same kind abandons the series that was still open. A kept
 * measurement outlives its series: told whole (`measure-keep`), removed by its series number.
 * `clear` is the sender's everything going — told when they leave. Coordinates are the tool's own
 * world-space working values, never raw input: no button, no modifier, no keyboard.
 */
export type ToolFamily = 'measure' | 'drag' | 'draw';

export type ToolEvent =
  | { tool: 'measure'; action: 'start'; series: number; shape: WireShape; x: number; y: number }
  | { tool: 'measure'; action: 'move'; series: number; x: number; y: number }
  | { tool: 'measure'; action: 'waypoint'; series: number; x: number; y: number }
  | { tool: 'measure'; action: 'end'; series: number; x: number; y: number }
  | { tool: 'measure'; action: 'keep'; series: number; measure: WireMeasure }
  | { tool: 'measure'; action: 'remove'; series: number; id?: string }
  | { tool: 'drag'; action: 'start'; series: number; token: string; cells: number; snaps: boolean; x: number; y: number }
  | { tool: 'drag'; action: 'move'; series: number; x: number; y: number }
  | { tool: 'drag'; action: 'waypoint'; series: number; x: number; y: number }
  | { tool: 'drag'; action: 'end'; series: number; x: number; y: number }
  | { tool: 'draw'; action: 'start'; series: number; drawType: WireDrawType; look: WireDrawLook; x: number; y: number }
  | { tool: 'draw'; action: 'move'; series: number; x: number; y: number }
  | { tool: 'draw'; action: 'end'; series: number; x: number; y: number }
  | { tool: 'draw'; action: 'keep'; series: number; drawing: WireDrawing }
  | { tool: 'draw'; action: 'keep-text'; series: number; text: Record<string, unknown> }
  | { tool: 'draw'; action: 'update'; series: number; ids: readonly string[]; changes: Record<string, unknown>; places?: Readonly<Record<string, Record<string, unknown>>> }
  | { tool: 'draw'; action: 'remove'; series: number; ids: readonly string[] }
  | { action: 'clear' };

const SHAPES: readonly string[] = ['ruler', 'circle', 'cone', 'square', 'line'];
const DRAW_TYPES: readonly string[] = ['pen', 'line', 'rectangle', 'circle'];
const TOOLS: readonly string[] = ['measure', 'drag', 'draw'];
const ACTIONS: readonly string[] = ['start', 'move', 'waypoint', 'end', 'keep', 'keep-text', 'update', 'remove', 'clear'];
const COLOUR = /^#[0-9a-f]{6}$/i;
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isFields = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const inRange = (number: unknown): boolean => {
  const [min, max] = SCENE_RANGES.coordinate;
  return isFiniteNumber(number) && number >= min && number <= max;
};

const isPoint = (value: unknown): boolean => isFields(value) && inRange(value.x) && inRange(value.y);

/** At most `max` flat numbers (x, y pairs), each within the scene's coordinate range. */
function isWirePoints(value: unknown, max: number): boolean {
  return Array.isArray(value) && value.length <= max && value.length % 2 === 0 && value.every(inRange);
}

/** A series number: a whole number from 1 on. */
const isSeries = (value: unknown): boolean => isFiniteNumber(value) && value >= 1 && value % 1 === 0;

/** One measurement as the events carry it; null for anything malformed. */
function isWireMeasure(value: unknown): boolean {
  if (!isFields(value)) return false;
  if (!SHAPES.includes(value.shape as WireShape)) return false;
  if (!Array.isArray(value.pts) || value.pts.length < 4 || value.pts.length % 2 !== 0
    || value.pts.length > MARK_LIMITS.measurePoints * 2 || !value.pts.every(inRange)) return false;
  if (value.width !== undefined && !(isFiniteNumber(value.width) && value.width > 0)) return false;
  if (value.free !== undefined && value.free !== true) return false;
  if (value.color !== undefined && !(typeof value.color === 'string' && COLOUR.test(value.color))) return false;
  if (value.effect !== undefined && typeof value.effect !== 'string') return false;
  if (value.aura !== undefined) {
    if (!isFields(value.aura) || typeof value.aura.token !== 'string' || value.aura.token.length === 0 || value.aura.token.length > 128) return false;
    if (!isFiniteNumber(value.aura.reach) || value.aura.reach <= 0) return false;
  }
  return true;
}

/** One drawing as the keep carries it; null for anything malformed. */
export function isWireDrawing(value: unknown): boolean {
  if (!isFields(value)) return false;
  if (!DRAW_TYPES.includes(value.type as WireDrawType) && value.type !== 'icon') return false;
  if (!isWirePoints(value.pts, DRAW_KEEP_LIMITS.points)) return false;
  if (!(typeof value.color === 'string' && COLOUR.test(value.color))) return false;
  if (!isFiniteNumber(value.width) || value.width < 0) return false;
  if (value.anchors !== undefined && !isWirePoints(value.anchors, DRAW_KEEP_LIMITS.points)) return false;
  if (value.holes !== undefined) {
    if (!Array.isArray(value.holes) || value.holes.length > 64) return false;
    let total = Array.isArray(value.pts) ? value.pts.length : 0;
    for (const hole of value.holes) {
      if (!isWirePoints(hole, DRAW_KEEP_LIMITS.points)) return false;
      total += hole.length;
      if (total > DRAW_KEEP_LIMITS.points) return false;
    }
  }
  if (value.opacity !== undefined && !(isFiniteNumber(value.opacity) && value.opacity > 0 && value.opacity <= 1)) return false;
  if (value.fill !== undefined && value.fill !== 'soft' && value.fill !== 'solid') return false;
  if (value.dash !== undefined && value.dash !== 'dashed' && value.dash !== 'dotted') return false;
  if (value.ends !== undefined && value.ends !== 'end' && value.ends !== 'both') return false;
  if (value.icon !== undefined && (typeof value.icon !== 'string' || value.icon.length === 0 || value.icon.length > 128)) return false;
  return true;
}

/** One tool call as the message carries it; null for anything malformed. */
export function isToolEvent(value: unknown): boolean {
  if (!isFields(value)) return false;
  if (value.action === 'clear') return true;
  if (!TOOLS.includes(value.tool as ToolFamily) || !ACTIONS.includes(value.action as string)) return false;
  const start = () => isSeries(value.series) && inRange(value.x) && inRange(value.y);
  const grow = () => isSeries(value.series) && inRange(value.x) && inRange(value.y);
  switch (value.tool) {
    case 'measure':
      switch (value.action) {
        case 'start':
          return start() && SHAPES.includes(value.shape as WireShape);
        case 'keep':
          return isSeries(value.series) && isWireMeasure(value.measure);
        case 'remove':
          return isSeries(value.series);
        default:
          return grow();
      }
    case 'drag':
      switch (value.action) {
        case 'start':
          return start() && typeof value.token === 'string' && value.token.length > 0 && value.token.length <= 128
            && isFiniteNumber(value.cells) && value.cells > 0 && typeof value.snaps === 'boolean';
        default:
          return grow();
      }
    case 'draw':
      switch (value.action) {
        case 'start': {
          if (!start() || !DRAW_TYPES.includes(value.drawType as WireDrawType)) return false;
          const look = value.look;
          if (!isFields(look) || !(typeof look.color === 'string' && COLOUR.test(look.color))) return false;
          if (!isFiniteNumber(look.width) || look.width < 0) return false;
          if (look.opacity !== undefined && !(isFiniteNumber(look.opacity) && look.opacity > 0 && look.opacity <= 1)) return false;
          return look.fill === undefined || look.fill === 'soft' || look.fill === 'solid';
        }
        case 'keep':
          return isSeries(value.series) && isWireDrawing(value.drawing);
        case 'keep-text':
          return isSeries(value.series) && isFields(value.text);
        case 'update':
          return isSeries(value.series)
            && Array.isArray(value.ids) && value.ids.length > 0 && value.ids.every((id) => typeof id === 'string')
            && isFields(value.changes);
        case 'remove':
          return isSeries(value.series)
            && Array.isArray(value.ids) && value.ids.length > 0 && value.ids.every((id) => typeof id === 'string');
        default:
          return grow();
      }
    default:
      return false;
  }
}
