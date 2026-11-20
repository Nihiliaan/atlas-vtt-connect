/**
 * The transient marks' messages: measurements (`measure`) and drag rulers (`drag-ruler`). Their
 * types, limits and checks. Both ride unsequenced (`session.send`, like `laser`), so a page that
 * does not know them ignores them without a hole in its `seq` run, and nothing is stored.
 */
import { SCENE_RANGES } from '../scene/sceneLimits';
import type { ScenePoint } from '../scene/sceneTypes';

export const MEASURE_LIMITS = {
  /** The most numbers (x, y pairs) one measurement carries: a ruler's start, corners and end. */
  points: 64,
  /** The most kept measurements one message carries (a player's; the GM keeps more of its own and sends none of them here). */
  kept: 20,
  /** A sender's own beat, whole sends a second (`RemoteMarksLink`'s throttle). */
  senderPerSecond: 10,
  /** A sender's messages relayed per second, twice the sender's beat. */
  perSecond: 20,
  /** The longest `span` a measurement message states, in ms (a live end held still is sent whole, not timed). */
  maxSpanMs: 2000,
  /** The most places one drag ruler carries: its start, waypoints and landing. */
  dragPoints: 64,
} as const;

const SHAPES = ['ruler', 'circle', 'cone', 'square', 'line'] as const;
export type WireShape = (typeof SHAPES)[number];

/**
 * One measurement in full: `pts` flat (x, y pairs, world pixels) — a ruler's start, corners and
 * end, two points at least; an area's origin and the end it was dragged to, two exactly. `width`
 * is a line's, in world pixels; a line that tells none is one cell wide. `free` is set on an area
 * that walls do not stop; any other is cut by the walls its reader knows of. `color`, `effect`
 * and `aura` are what only the GM's kept measurements have: the relay takes none of them from a
 * player, and a reader that does not know one does not look at it.
 */
export interface WireMeasure {
  shape: WireShape;
  pts: readonly number[];
  width?: number;
  free?: true;
  color?: string;
  effect?: string;
  aura?: { token: string; reach: number };
}

/** A sender's measurements, whole each time: the one being drawn and the kept ones. */
export interface WireMeasures {
  live: WireMeasure | null;
  kept: readonly WireMeasure[];
}

/** A drag ruler: where the drag began, each waypoint and the place it would land on, in world pixels. */
export interface WireDrag {
  /** Which drag it is (its token): a drag keeps its drawing while its key stays. */
  key: string;
  path: ReadonlyArray<ScenePoint>;
  /** The token's size as Atlas stores it (1 is one cell). */
  cells: number;
  /** Whether the token snaps to the grid. */
  snaps: boolean;
}

const COLOUR = /^#[0-9a-f]{6}$/i;
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isFields = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** At most `MEASURE_LIMITS.points` numbers, each within the scene's coordinate range. */
export function isWirePoints(value: unknown, max: number): value is number[] {
  const [min, maxRange] = SCENE_RANGES.coordinate;
  const inRange = (number: unknown): boolean => isFiniteNumber(number) && number >= min && number <= maxRange;
  return Array.isArray(value) && value.length <= max && value.length % 2 === 0 && value.every(inRange);
}

/** One measurement as the message carries it; null for anything malformed. */
export function isWireMeasure(value: unknown): value is WireMeasure {
  if (!isFields(value)) return false;
  if (!SHAPES.includes(value.shape as WireShape) || !isWirePoints(value.pts, MEASURE_LIMITS.points)) return false;
  const { shape, width, free, color, effect, aura } = value;
  if (width !== undefined && !(isFiniteNumber(width) && width > 0)) return false;
  if (free !== undefined && free !== true) return false;
  if (color !== undefined && !(typeof color === 'string' && COLOUR.test(color))) return false;
  if (effect !== undefined && typeof effect !== 'string') return false;
  if (aura !== undefined) {
    if (!isFields(aura) || typeof aura.token !== 'string' || aura.token.length === 0 || aura.token.length > 128) return false;
    if (!isFiniteNumber(aura.reach) || aura.reach <= 0) return false;
  }
  void shape;
  return true;
}

/** A sender's measurements as the message carries them; false for anything malformed. */
export function isWireMeasures(live: unknown, kept: unknown): boolean {
  if (live !== null && !isWireMeasure(live)) return false;
  return Array.isArray(kept) && kept.length <= MEASURE_LIMITS.kept && kept.every(isWireMeasure);
}

/** A drag ruler as the message carries it; null for anything malformed. */
export function isWireDrag(value: unknown): value is WireDrag {
  if (!isFields(value)) return false;
  if (typeof value.key !== 'string' || value.key.length === 0 || value.key.length > 128) return false;
  const [min, max] = SCENE_RANGES.coordinate;
  const inRange = (number: unknown): boolean => isFiniteNumber(number) && number >= min && number <= max;
  if (!Array.isArray(value.path) || value.path.length > MEASURE_LIMITS.dragPoints
    || !value.path.every((point) => isFields(point) && inRange(point.x) && inRange(point.y))) return false;
  return isFiniteNumber(value.cells) && value.cells > 0 && typeof value.snaps === 'boolean';
}
