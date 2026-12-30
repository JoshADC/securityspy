// The card's logic without the DOM, so that it can be tested on its own.
import {
  CAMERA_VIEWS,
  KINDS,
  LIST_LAYOUTS,
  ORDERS,
  RANGES,
  START_MODES,
  type Camera,
  type CameraView,
  type CardConfig,
  type Clip,
  type FrontendLocale,
  type HomeAssistant,
  type Kind,
  type Layout,
  type ListLayout,
  type Order,
  type StartWith,
  type View,
} from './types';

export const KIND_LABELS: Record<Kind, string> = {
  human: 'Human',
  vehicle: 'Vehicle',
  animal: 'Animal',
  motion: 'Motion only',
};
export const RANGE_LABELS: Record<string, string> = { night: 'Last night', '12h': 'Last 12 h', '24h': 'Last 24 h' };
export const START_LABELS: Record<StartWith, string> = {
  none: 'Nothing: the player stays closed',
  newest: 'The newest clip',
  oldest: 'The oldest clip',
  live: 'The live view',
};
export const CAMERA_VIEW_LABELS: Record<CameraView, string> = {
  live: 'Live stream',
  auto: 'Still image, new every 10 seconds',
};
export const ORDER_LABELS: Record<Order, string> = { oldest_first: 'Oldest first', newest_first: 'Newest first' };
export const LIST_LAYOUT_LABELS: Record<ListLayout, string> = {
  auto: 'Automatic',
  below: 'List under the player',
  beside: 'List beside the player',
  filmstrip: 'Filmstrip under the player',
  popup: 'Filmstrip on a button',
};

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function defaultConfig(): Omit<CardConfig, 'type'> {
  return {
    camera_select: true,
    range: 'night',
    night_start: '18:00:00',
    night_end: '08:00:00',
    kinds: [...KINDS],
    order: 'oldest_first',
    list_layout: 'auto',
    start_with: 'newest',
    camera_view: 'live',
    follow_motion: false,
    follow_motion_timeout: 120,
    auto_advance: true,
    muted: false,
  };
}

const isCamera = (value: unknown): value is string => typeof value === 'string' && value.startsWith('camera.');

/**
 * Return the card config with defaults, or throw an Error that HA shows.
 * The editor writes a cleared field as undefined or "", so those are the default too.
 */
export function validateConfig(config: unknown): CardConfig {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid configuration');
  const given = Object.entries(config).filter(([, value]) => value !== undefined && value !== null && value !== '');
  const result = { ...defaultConfig(), ...Object.fromEntries(given) } as CardConfig;
  if (result.title !== undefined && typeof result.title !== 'string') throw new Error('title must be text');
  if (result.entities !== undefined) {
    if (!Array.isArray(result.entities) || !result.entities.every(isCamera)) {
      throw new Error('entities must be a list of camera entity IDs');
    }
    // An empty list is what the editor leaves after the last camera is removed.
    if (!result.entities.length) delete result.entities;
  }
  if (typeof result.camera_select !== 'boolean') throw new Error('camera_select must be true or false');
  if (!(RANGES as readonly string[]).includes(result.range)) {
    throw new Error(`range must be one of: ${RANGES.join(', ')}`);
  }
  for (const key of ['night_start', 'night_end'] as const) {
    const value = result[key];
    if (typeof value !== 'string' || !CLOCK.test(value)) throw new Error(`${key} must be a time like 18:00`);
    // The editor writes HH:MM:SS, and YAML is often HH:MM.
    if (value.length === 5) result[key] = `${value}:00`;
  }
  if (result.night_start === result.night_end) throw new Error('night_start and night_end must be different');
  if (!Array.isArray(result.kinds) || !result.kinds.every((kind) => (KINDS as readonly string[]).includes(kind))) {
    throw new Error(`kinds must be a list of: ${KINDS.join(', ')}`);
  }
  result.kinds = KINDS.filter((kind) => result.kinds.includes(kind));
  if (!(ORDERS as readonly string[]).includes(result.order)) {
    throw new Error(`order must be one of: ${ORDERS.join(', ')}`);
  }
  if (!(LIST_LAYOUTS as readonly string[]).includes(result.list_layout)) {
    throw new Error(`list_layout must be one of: ${LIST_LAYOUTS.join(', ')}`);
  }
  if (!(START_MODES as readonly string[]).includes(result.start_with)) {
    throw new Error(`start_with must be one of: ${START_MODES.join(', ')}`);
  }
  if (result.live_camera !== undefined && !isCamera(result.live_camera)) {
    throw new Error('live_camera must be a camera entity ID');
  }
  if (!(CAMERA_VIEWS as readonly string[]).includes(result.camera_view)) {
    throw new Error(`camera_view must be one of: ${CAMERA_VIEWS.join(', ')}`);
  }
  if (typeof result.auto_advance !== 'boolean') throw new Error('auto_advance must be true or false');
  if (typeof result.muted !== 'boolean') throw new Error('muted must be true or false');
  if (typeof result.follow_motion !== 'boolean') throw new Error('follow_motion must be true or false');
  const timeout = result.follow_motion_timeout;
  if (typeof timeout !== 'number' || !(timeout > 0) || timeout === Infinity) {
    throw new Error('follow_motion_timeout must be a number of seconds above 0');
  }
  return result;
}

/** Return the date (YYYY-MM-DD) and clock time (HH:MM) of an instant in a time zone. */
export function zonedParts(ms: number, timeZone: string): { date: string; time: string } {
  const parts: Record<string, string> = {};
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  for (const part of format.formatToParts(new Date(ms))) parts[part.type] = part.value;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** Add days to a date written YYYY-MM-DD. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Browsers' clocks can be wrong; an end in the future costs nothing, as no clips are there. */
export const CLOCK_SLACK_MS = 3600e3;

/**
 * Return the span to list for a range: "night", "12h", "24h" or a date.
 * A time without an offset is Home Assistant's local time: the server reads it
 * in its own time zone, so the night's hours do not depend on the browser's.
 */
export function rangeFor(
  range: string,
  nowMs: number,
  timeZone: string,
  config: Pick<CardConfig, 'night_start' | 'night_end'>,
): { start: string; end: string } {
  if (range === '12h' || range === '24h') {
    const hours = Number.parseInt(range, 10);
    return {
      start: new Date(nowMs - hours * 3600e3).toISOString(),
      end: new Date(nowMs + CLOCK_SLACK_MS).toISOString(),
    };
  }
  if (range === 'night') {
    // The night that ends today; it starts the day before if it crosses midnight.
    const today = zonedParts(nowMs, timeZone).date;
    const first = config.night_start > config.night_end ? addDays(today, -1) : today;
    return { start: `${first}T${config.night_start}`, end: `${today}T${config.night_end}` };
  }
  if (DAY.test(range)) return { start: `${range}T00:00:00`, end: `${addDays(range, 1)}T00:00:00` };
  throw new Error(`Unknown range ${range}`);
}

export const isDay = (range: string): boolean => DAY.test(range);

/** Return the kinds a clip counts as. */
export function clipKinds(clip: Pick<Clip, 'objects'>): Kind[] {
  return clip.objects.length ? clip.objects : ['motion'];
}

/**
 * Return the clips that have at least one of the kinds that are on, from cameras that are not hidden.
 * A clip without a camera entity cannot be hidden, as the camera menu does not list it.
 */
export function visibleClips<T extends Pick<Clip, 'objects' | 'entity_id'>>(
  clips: T[],
  kinds: ReadonlySet<Kind>,
  hidden: ReadonlySet<string> = new Set(),
): T[] {
  return clips.filter(
    (clip) => !(clip.entity_id && hidden.has(clip.entity_id)) && clipKinds(clip).some((kind) => kinds.has(kind)),
  );
}

/** Return the index one step from index, or -1 past either end. From none (-1), go to an end. */
export function stepIndex(index: number, delta: number, length: number): number {
  if (!length) return -1;
  if (index < 0) return delta > 0 ? 0 : length - 1;
  const next = index + delta;
  return next >= 0 && next < length ? next : -1;
}

/** Return the index one step from the place in time of a clip that is not in the list, or -1 past either end. */
export function stepFromTime(clips: Pick<Clip, 'start'>[], start: string, delta: number, order: Order): number {
  const time = Date.parse(start);
  const after = clips.findIndex((clip) =>
    order === 'oldest_first' ? Date.parse(clip.start) > time : Date.parse(clip.start) < time,
  );
  if (delta > 0) return after;
  return (after < 0 ? clips.length : after) - 1;
}

/** Put clips, which come oldest first, in the order of the list. */
export function orderClips<T>(clips: T[], order: Order): T[] {
  return order === 'newest_first' ? [...clips].reverse() : clips;
}

/** Return the index of the clip to open first in a list in this order, or -1 for none. */
export function startIndex(mode: StartWith, length: number, order: Order = 'oldest_first'): number {
  if (!length || (mode !== 'newest' && mode !== 'oldest')) return -1;
  return (mode === 'newest') === (order === 'oldest_first') ? length - 1 : 0;
}

/** How long before it closes a clip can start: SecuritySpy's longest motion clips. */
export const LIVE_SLACK_MS = 15 * 60 * 1000;

/** Whether a clip that closes now can be in the range: it ends now, or just before. */
export function rangeIsLive(
  range: string,
  nowMs: number,
  timeZone: string,
  config: Pick<CardConfig, 'night_start' | 'night_end'>,
): boolean {
  // These end now, in UTC, which does not compare as text with a wall-clock time.
  if (range === '12h' || range === '24h') return true;
  // Both are wall-clock times in the home time zone, so they compare as text.
  const { end } = rangeFor(range, nowMs, timeZone, config);
  const { date, time } = zonedParts(nowMs - LIVE_SLACK_MS, timeZone);
  return end > `${date}T${time}`;
}

/** Format a duration in seconds as m:ss or h:mm:ss. */
export function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = String(seconds % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
}

/** Return the parts of a clip's description: time, duration, objects, and if it is still recording. */
export function describe(clip: Pick<Clip, 'duration' | 'objects' | 'recording'>, when: string): string {
  const parts = [when, formatDuration(clip.duration), ...clip.objects.map((kind) => KIND_LABELS[kind])];
  if (clip.recording) parts.push('recording');
  return parts.join(' · ');
}

/**
 * Return Intl options that follow the user's Home Assistant profile.
 * Not custom-card-helpers' formatters: they ignore the profile's time zone
 * setting, and the clips' times are the server's.
 */
export function localeOptions(
  locale: FrontendLocale,
  serverTimeZone: string,
): { language?: string; hour12?: boolean; timeZone?: string } {
  const language = locale.time_format === 'system' ? undefined : locale.language;
  const hour12 = locale.time_format === '12' ? true : locale.time_format === '24' ? false : undefined;
  const timeZone = locale.time_zone === 'server' ? serverTimeZone : undefined;
  return { language, hour12, timeZone };
}

/**
 * Return the cameras the card can show: the configured ones in their order, or
 * else every SecuritySpy camera by name. Without an entity registry (a very old
 * frontend), the cameras of the clips.
 */
export function cameraChoices(hass: HomeAssistant, entities: string[] | undefined, clips: Clip[]): Camera[] {
  const name = (id: string, fallback = id) => hass.states[id]?.attributes.friendly_name ?? fallback;
  if (entities) return entities.map((id) => ({ entity_id: id, name: name(id) }));
  const ids = hass.entities
    ? Object.values(hass.entities)
        .filter((entry) => entry.platform === 'securityspy' && entry.entity_id.startsWith('camera.'))
        .map((entry) => [entry.entity_id, entry.entity_id])
    : [...new Map(clips.filter((clip) => clip.entity_id).map((clip) => [clip.entity_id as string, clip.camera]))];
  return ids
    .map(([id, fallback]) => ({ entity_id: id, name: name(id, fallback) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function cameraLabel(shown: number, total: number): string {
  return shown === total ? 'Cameras: all' : `Cameras: ${shown} of ${total}`;
}

/** The filters in one line, for a card that folds them into a menu: only what is not "all". */
export function filterSummary(
  range: string,
  language: string | undefined,
  kinds: number,
  shown: number,
  total: number,
): string {
  const parts = [
    RANGE_LABELS[range] ??
      new Intl.DateTimeFormat(language, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
        new Date(`${range}T12:00:00Z`),
      ),
  ];
  if (kinds < KINDS.length) parts.push(`Types: ${kinds} of ${KINDS.length}`);
  if (shown < total) parts.push(cameraLabel(shown, total));
  return parts.join(' · ');
}

/**
 * Whether Home Assistant gives the card a height that its content cannot change:
 * in a sections view with a number of rows (Home Assistant's own cards use the
 * same test), or in a panel view.
 */
export function hasFixedHeight(layout: string | undefined, config: Pick<CardConfig, 'grid_options'>): boolean {
  return layout === 'panel' || (layout === 'grid' && typeof config.grid_options?.rows === 'number');
}

// Approximate sizes in pixels of the card's parts, from its styles, for the choice of a layout.
export const TITLE_HEIGHT = 40;
/** The row of the current clip and the row of folded filters. */
export const CONTROLS_HEIGHT = 100;
/** The row of the current clip alone, with the rest in its menu. */
export const COMPACT_HEIGHT = 52;
export const STRIP_HEIGHT = 125;
/** The least height of the list under a fixed player. */
export const BELOW_LIST_HEIGHT = 120;
/** Room for about two rows of the list under the player. */
export const MIN_LIST_HEIGHT = 240;
/** Under this, the controls fold into one row: the full row leaves the caption less than about 70 px. */
export const COMPACT_WIDTH = 360;
/** Under this, the controls fold into one row, and "auto" can open the filmstrip from a button. */
export const MIN_PLAYER_HEIGHT = 200;
export const sideListWidth = (width: number) => Math.min(380, Math.max(240, 0.34 * width));
export const isStrip = (layout: Layout) => layout === 'filmstrip' || layout === 'popup';

/** The size of a 16:9 video that fits in the room a layout leaves for the player. */
export function playerSize(
  layout: Layout,
  width: number,
  height: number,
  title: boolean,
  compact = false,
): { width: number; height: number } {
  const room = height - (title ? TITLE_HEIGHT : 0) - (compact ? COMPACT_HEIGHT : CONTROLS_HEIGHT);
  const [w, h] =
    layout === 'beside'
      ? [width - sideListWidth(width), room]
      : [width, room - (layout === 'filmstrip' ? STRIP_HEIGHT : layout === 'below' ? BELOW_LIST_HEIGHT : 0)];
  const fit = Math.max(0, Math.min(w, (h * 16) / 9));
  return { width: fit, height: (fit * 9) / 16 };
}

/**
 * Return the layout of the list. "auto" keeps the list under the player unless
 * the card has a fixed height (size) too small for a full-width player and some
 * rows of the list: then it is the layout that gives the bigger player.
 */
export function pickLayout(
  choice: ListLayout,
  size: { width: number; height: number } | undefined,
  title: boolean,
): Layout {
  if (choice !== 'auto') return choice;
  if (!size || size.width <= 0 || size.height <= 0) return 'below';
  const { width, height } = size;
  const room = height - (title ? TITLE_HEIGHT : 0) - CONTROLS_HEIGHT;
  if (room - (width * 9) / 16 >= MIN_LIST_HEIGHT) return 'below';
  // On a tie, the filmstrip: it keeps the player at the full width of the card.
  return playerSize('beside', width, height, title).width > playerSize('filmstrip', width, height, title).width
    ? 'beside'
    : 'filmstrip';
}

/**
 * Return the layout and whether the controls fold into one row. They fold on a
 * narrow card, and in a fixed height when the full controls leave the player
 * short and one row gives it more room. When even that leaves the player
 * short, "auto" opens the filmstrip from a button if that gives a bigger player.
 */
export function pickView(
  choice: ListLayout,
  size: { width: number; height: number } | undefined,
  fixed: boolean,
  title: boolean,
): View {
  const narrow = !!size && size.width > 0 && size.width < COMPACT_WIDTH;
  if (!fixed || !size) {
    return { layout: choice === 'auto' ? 'below' : choice, compact: narrow };
  }
  const { width, height } = size;
  const player = ({ layout, compact }: View) => playerSize(layout, width, height, title, compact).height;
  const fold = (layout: Layout): View => {
    const full = player({ layout, compact: false });
    return { layout, compact: narrow || (full < MIN_PLAYER_HEIGHT && player({ layout, compact: true }) > full) };
  };
  const view = fold(pickLayout(choice, size, title));
  if (choice !== 'auto' || player(view) >= MIN_PLAYER_HEIGHT) return view;
  const popup = fold('popup');
  return player(popup) > player(view) ? popup : view;
}

/** The motion sensor of each camera, for the cameras given: SecuritySpy puts both on the camera's device. */
export function motionSensors(hass: HomeAssistant, cameras: readonly string[]): Map<string, string> {
  const entries = hass.entities ?? {};
  const byDevice = new Map<string, string>();
  for (const camera of cameras) {
    const device = entries[camera]?.device_id;
    if (device) byDevice.set(device, camera);
  }
  const sensors = new Map<string, string>();
  for (const entry of Object.values(entries)) {
    const camera = entry.device_id ? byDevice.get(entry.device_id) : undefined;
    if (
      camera &&
      entry.platform === 'securityspy' &&
      entry.entity_id.startsWith('binary_sensor.') &&
      hass.states[entry.entity_id]?.attributes.device_class === 'motion'
    ) {
      sensors.set(entry.entity_id, camera);
    }
  }
  return sensors;
}

/** The camera whose motion sensor came on between two sets of states, or the last of them; hidden cameras are left out. */
export function triggeredCamera(
  before: HomeAssistant['states'],
  after: HomeAssistant['states'],
  sensors: ReadonlyMap<string, string>,
  hidden: ReadonlySet<string>,
): string | undefined {
  let found: string | undefined;
  for (const [sensor, camera] of sensors) {
    // From "unavailable" to "on" is a reconnection to the server, not a new motion.
    if (before[sensor]?.state === 'off' && after[sensor]?.state === 'on' && !hidden.has(camera)) found = camera;
  }
  return found;
}

/**
 * The camera to show when the card opens, as the card did not see the motion before: of the
 * sensors that changed less than `timeout` ms ago, the one that changed last.
 */
export function recentMotionCamera(
  states: HomeAssistant['states'],
  sensors: ReadonlyMap<string, string>,
  hidden: ReadonlySet<string>,
  now: number,
  timeout: number,
): string | undefined {
  const times: number[] = [];
  for (const sensor of sensors.keys()) {
    const state = states[sensor];
    if (state) times.push(Date.parse(state.last_changed));
  }
  // When Home Assistant starts, or the integration connects again, all the sensors change in
  // the same moment: that is not motion.
  const crowd = Math.max(3, sensors.size / 2);
  const together = (time: number) => times.filter((other) => Math.abs(other - time) < 2000).length >= crowd;
  let found: string | undefined;
  let newest = -Infinity;
  for (const [sensor, camera] of sensors) {
    const state = states[sensor];
    if (!state || hidden.has(camera)) continue;
    // The start of a motion that goes on, or the end of one: near enough to put them in order.
    // A sensor that is on does not count for longer: some stay on for hours (see followUntil).
    const changed = Date.parse(state.last_changed);
    const recent = (state.state === 'on' || state.state === 'off') && now - changed < timeout && !together(changed);
    if (recent && changed > newest) {
      newest = changed;
      found = camera;
    }
  }
  return found;
}

/**
 * When the live view stops following a camera: `timeout` ms after its sensor last changed, so
 * after the motion ended. The time also runs while the sensor is on: when SecuritySpy sends
 * no end of a motion, the sensor stays on for hours.
 */
export function followUntil(
  states: HomeAssistant['states'],
  sensors: ReadonlyMap<string, string>,
  camera: string,
  timeout: number,
): number {
  for (const [sensor, owner] of sensors) {
    if (owner !== camera) continue;
    const state = states[sensor];
    return state ? Date.parse(state.last_changed) + timeout : 0;
  }
  return 0;
}

export function errorText(err: unknown): string {
  if (err && typeof err === 'object') {
    const { message, code } = err as { message?: unknown; code?: unknown };
    if (message) return String(message);
    if (code) return String(code);
  }
  return String(err);
}
