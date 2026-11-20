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
}

/** The look a drawing under way is drawn with. */
export interface WireDrawLook {
  color: string;
  width: number;
  opacity?: number;
  fill?: 'soft' | 'solid';
}

/**
 * One tool call: a series opens with a start, runs through moves and waypoints, and closes with
 * an end. The same `series` number names one sender's one continuous gesture from start to end; a
 * new start of the same sender and the same kind abandons the series that was still open. A kept
 * measurement outlives its series: told whole (`measure-keep`), removed by its series number.
 * `clear` is the sender's everything going — told when they leave. Coordinates are the tool's own
 * world-space working values, never raw input: no button, no modifier, no keyboard.
 */
export type ToolEvent =
  | { k: 'measure-start'; series: number; shape: WireShape; x: number; y: number }
  | { k: 'measure-move'; series: number; x: number; y: number }
  | { k: 'measure-waypoint'; series: number; x: number; y: number }
  | { k: 'measure-end'; series: number; x: number; y: number }
  | { k: 'measure-keep'; series: number; measure: WireMeasure }
  | { k: 'measure-remove'; series: number }
  | { k: 'drag-start'; series: number; token: string; cells: number; snaps: boolean; x: number; y: number }
  | { k: 'drag-move'; series: number; x: number; y: number }
  | { k: 'drag-waypoint'; series: number; x: number; y: number }
  | { k: 'drag-end'; series: number; x: number; y: number }
  | { k: 'draw-start'; series: number; type: WireDrawType; look: WireDrawLook; x: number; y: number }
  | { k: 'draw-move'; series: number; x: number; y: number }
  | { k: 'draw-end'; series: number; x: number; y: number }
  | { k: 'clear' };

const SHAPES: readonly string[] = ['ruler', 'circle', 'cone', 'square', 'line'];
const DRAW_TYPES: readonly string[] = ['pen', 'line', 'rectangle', 'circle'];
const KINDS: readonly string[] = [
  'measure-start', 'measure-move', 'measure-waypoint', 'measure-end', 'measure-keep', 'measure-remove',
  'drag-start', 'drag-move', 'drag-waypoint', 'drag-end',
  'draw-start', 'draw-move', 'draw-end', 'clear',
];
const COLOUR = /^#[0-9a-f]{6}$/i;
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isFields = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const inRange = (number: unknown): boolean => {
  const [min, max] = SCENE_RANGES.coordinate;
  return isFiniteNumber(number) && number >= min && number <= max;
};

const isPoint = (value: unknown): boolean => isFields(value) && inRange(value.x) && inRange(value.y);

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

/** One tool call as the message carries it; null for anything malformed. */
export function isToolEvent(value: unknown): boolean {
  if (!isFields(value) || !KINDS.includes(value.k as string)) return false;
  switch (value.k) {
    case 'measure-start':
      return isSeries(value.series) && SHAPES.includes(value.shape as WireShape) && inRange(value.x) && inRange(value.y);
    case 'drag-start':
      return isSeries(value.series) && typeof value.token === 'string' && value.token.length > 0 && value.token.length <= 128
        && isFiniteNumber(value.cells) && value.cells > 0 && typeof value.snaps === 'boolean' && inRange(value.x) && inRange(value.y);
    case 'draw-start': {
      if (!isSeries(value.series) || !DRAW_TYPES.includes(value.type as WireDrawType) || !inRange(value.x) || !inRange(value.y)) return false;
      const look = value.look;
      if (!isFields(look) || !(typeof look.color === 'string' && COLOUR.test(look.color))) return false;
      if (!isFiniteNumber(look.width) || look.width < 0) return false;
      if (look.opacity !== undefined && !(isFiniteNumber(look.opacity) && look.opacity > 0 && look.opacity <= 1)) return false;
      return look.fill === undefined || look.fill === 'soft' || look.fill === 'solid';
    }
    case 'measure-keep':
      return isSeries(value.series) && isWireMeasure(value.measure);
    case 'measure-remove':
      return isSeries(value.series);
    case 'measure-move':
    case 'measure-waypoint':
    case 'measure-end':
    case 'drag-move':
    case 'drag-waypoint':
    case 'drag-end':
    case 'draw-move':
    case 'draw-end':
      return isSeries(value.series) && inRange(value.x) && inRange(value.y);
    case 'clear':
      return true;
    default:
      return false;
  }
}
