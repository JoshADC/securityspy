import { describe as group, expect, it } from 'vitest';

import {
  COMPACT_WIDTH,
  CONTROLS_HEIGHT,
  MIN_LIST_HEIGHT,
  MIN_PLAYER_HEIGHT,
  TITLE_HEIGHT,
  addDays,
  cameraChoices,
  cameraLabel,
  clipKinds,
  defaultConfig,
  describe,
  errorText,
  filterSummary,
  formatDuration,
  hasFixedHeight,
  isDay,
  localeOptions,
  followUntil,
  motionSensors,
  orderClips,
  pickLayout,
  pickView,
  playerSize,
  rangeFor,
  sideListWidth,
  rangeIsLive,
  startIndex,
  stepIndex,
  recentMotionCamera,
  triggeredCamera,
  validateConfig,
  visibleClips,
  zonedParts,
} from '../src/logic';
import { KINDS, LIST_LAYOUTS, type Clip, type HomeAssistant, type Kind, type Layout } from '../src/types';

const LA = 'America/Los_Angeles';
const NIGHT = validateConfig({ type: 'x' });

group('validateConfig', () => {
  it('fills the defaults', () => {
    expect(NIGHT).toEqual({
      type: 'x',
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
    });
  });

  // Each message names the option, as HA shows it in the YAML editor.
  it.each([
    [{ range: 'week' }, 'range'],
    [{ night_start: '6pm' }, 'night_start'],
    [{ night_start: 'x18:00' }, 'night_start'],
    [{ night_start: '18:00x' }, 'night_start'],
    [{ night_start: ['18:00'] }, 'night_start'],
    [{ night_end: '24:00' }, 'night_end'],
    [{ night_end: '08:00:60' }, 'night_end'],
    [{ night_start: '08:00' }, 'different'],
    [{ night_start: '08:00:00' }, 'different'],
    [{ entities: 'camera.x' }, 'entities'],
    [{ entities: ['light.x'] }, 'entities'],
    [{ camera_select: 'yes' }, 'camera_select'],
    [{ kinds: 'human' }, 'kinds'],
    [{ kinds: ['person'] }, 'kinds'],
    [{ start_with: 'first' }, 'start_with'],
    [{ order: 'newest' }, 'order'],
    [{ order: ['newest_first'] }, 'order'],
    [{ list_layout: 'side' }, 'list_layout'],
    [{ list_layout: ['auto'] }, 'list_layout'],
    [{ live_camera: 'light.x' }, 'live_camera'],
    [{ live_camera: ['camera.x'] }, 'live_camera'],
    [{ camera_view: 'stream' }, 'camera_view'],
    [{ camera_view: ['auto'] }, 'camera_view'],
    [{ auto_advance: 'yes' }, 'auto_advance'],
    [{ muted: 'true' }, 'muted'],
    [{ follow_motion: 1 }, 'follow_motion'],
    [{ follow_motion_timeout: 0 }, 'follow_motion_timeout'],
    [{ follow_motion_timeout: -5 }, 'follow_motion_timeout'],
    [{ follow_motion_timeout: '120' }, 'follow_motion_timeout'],
    [{ follow_motion_timeout: Number.NaN }, 'follow_motion_timeout'],
    [{ follow_motion_timeout: Infinity }, 'follow_motion_timeout'],
    [{ title: 5 }, 'title'],
  ])('refuses %j', (bad, key) => {
    expect(() => validateConfig(bad)).toThrow(key);
  });

  it('refuses what is not an object', () => {
    for (const bad of [null, undefined, 'x', 3, []]) expect(() => validateConfig(bad)).toThrow('Invalid configuration');
  });

  it("reads HH:MM and the editor's HH:MM:SS", () => {
    const config = validateConfig({ night_start: '19:30', night_end: '06:15:30' });
    expect([config.night_start, config.night_end]).toEqual(['19:30:00', '06:15:30']);
  });

  it('takes a field that the editor cleared as its default', () => {
    const config = validateConfig({ title: '', range: undefined, night_start: null, entities: [], live_camera: '' });
    expect(config).toStrictEqual(defaultConfig());
  });

  it('keeps the cameras, and the kinds in their own order without repeats', () => {
    const config = validateConfig({ entities: ['camera.b', 'camera.a'], kinds: ['motion', 'human', 'motion'] });
    expect(config.entities).toEqual(['camera.b', 'camera.a']);
    expect(config.kinds).toEqual(['human', 'motion']);
    expect(validateConfig({ kinds: [] }).kinds).toEqual([]);
  });
});

group('times', () => {
  it("gives the date in the home time zone, not UTC's", () => {
    // 06:30 UTC is still the evening before in Los Angeles.
    const ms = Date.parse('2026-06-21T06:30:00Z');
    expect(zonedParts(ms, LA)).toEqual({ date: '2026-06-20', time: '23:30' });
    expect(zonedParts(ms, 'UTC')).toEqual({ date: '2026-06-21', time: '06:30' });
  });

  it('adds days across months and years', () => {
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('takes last night as the night that ends today, in home time', () => {
    const range = (iso: string) => rangeFor('night', Date.parse(iso), LA, NIGHT);
    const expected = { start: '2026-06-20T18:00:00', end: '2026-06-21T08:00:00' };
    // During the night, after it, and late in the evening (still last night).
    expect(range('2026-06-21T10:00:00Z')).toEqual(expected); // 03:00 local
    expect(range('2026-06-21T19:00:00Z')).toEqual(expected); // 12:00 local
    expect(range('2026-06-22T06:30:00Z')).toEqual(expected); // 23:30 local, UTC is the 22nd
    const early = validateConfig({ night_start: '00:00', night_end: '06:00' });
    expect(rangeFor('night', Date.parse('2026-06-21T19:00:00Z'), LA, early)).toEqual({
      start: '2026-06-21T00:00:00',
      end: '2026-06-21T06:00:00',
    });
  });

  it('takes only a whole date as a day', () => {
    expect(isDay('2026-06-20')).toBe(true);
    for (const range of ['night', '12h', 'x2026-06-20', '2026-06-201', '2026-6-20'])
      expect(isDay(range), range).toBe(false);
  });

  it('ends hour ranges an hour ahead, for a browser whose clock is slow, and takes a day as midnight to midnight', () => {
    const now = Date.parse('2026-06-21T12:00:00Z');
    expect(rangeFor('12h', now, LA, NIGHT)).toEqual({
      start: '2026-06-21T00:00:00.000Z',
      end: '2026-06-21T13:00:00.000Z',
    });
    expect(rangeFor('24h', now, LA, NIGHT)).toEqual({
      start: '2026-06-20T12:00:00.000Z',
      end: '2026-06-21T13:00:00.000Z',
    });
    // A day the clocks change on is still the whole day; the server does the zone math.
    expect(rangeFor('2026-03-08', now, LA, NIGHT)).toEqual({
      start: '2026-03-08T00:00:00',
      end: '2026-03-09T00:00:00',
    });
    expect(() => rangeFor('yesterday', now, LA, NIGHT)).toThrow('Unknown range yesterday');
  });

  it("follows the user's profile", () => {
    expect(localeOptions({ language: 'en', time_format: '24', time_zone: 'server' }, LA)).toEqual({
      language: 'en',
      hour12: false,
      timeZone: LA,
    });
    expect(localeOptions({ language: 'en', time_format: '12', time_zone: 'local' }, LA)).toEqual({
      language: 'en',
      hour12: true,
      timeZone: undefined,
    });
    expect(localeOptions({ language: 'de', time_format: 'system', time_zone: 'server' }, LA)).toEqual({
      language: undefined,
      hour12: undefined,
      timeZone: LA,
    });
    expect(localeOptions({ language: 'fr', time_format: 'language' }, LA)).toEqual({
      language: 'fr',
      hour12: undefined,
      timeZone: undefined,
    });
  });
});

group('filters and steps', () => {
  const clips = [
    { id: 1, objects: [] as Kind[], entity_id: 'camera.a' },
    { id: 2, objects: ['human'] as Kind[], entity_id: 'camera.b' },
    { id: 3, objects: ['vehicle', 'animal'] as Kind[], entity_id: 'camera.a' },
    { id: 4, objects: ['human'] as Kind[], entity_id: null },
  ];
  const ids = (kinds: readonly Kind[], hidden: string[] = []) =>
    visibleClips(clips, new Set(kinds), new Set(hidden)).map((clip) => clip.id);

  it('counts a clip with no object as motion only', () => {
    expect(clipKinds({ objects: [] })).toEqual(['motion']);
    expect(ids(KINDS)).toEqual([1, 2, 3, 4]);
    expect(ids(['motion'])).toEqual([1]);
    expect(ids(['animal'])).toEqual([3]);
    expect(ids(['human', 'vehicle'])).toEqual([2, 3, 4]);
    expect(ids([])).toEqual([]);
  });

  it('hides the cameras that are off, but not a clip without a camera entity', () => {
    expect(ids(KINDS, ['camera.a'])).toEqual([2, 4]);
    expect(ids(['human'], ['camera.a', 'camera.b'])).toEqual([4]);
  });

  it('stops at the ends', () => {
    expect(stepIndex(-1, 1, 3)).toBe(0);
    expect(stepIndex(-1, -1, 3)).toBe(2);
    expect(stepIndex(0, 1, 3)).toBe(1);
    expect(stepIndex(2, 1, 3)).toBe(-1);
    expect(stepIndex(0, -1, 3)).toBe(-1);
    expect(stepIndex(-1, 1, 0)).toBe(-1);
  });

  it('opens the newest or the oldest clip of a list that is oldest first', () => {
    expect(startIndex('newest', 5)).toBe(4);
    expect(startIndex('oldest', 5)).toBe(0);
    expect(startIndex('none', 5)).toBe(-1);
    expect(startIndex('live', 5)).toBe(-1);
    expect(startIndex('newest', 0)).toBe(-1);
    expect(startIndex('oldest', 0)).toBe(-1);
  });

  it('opens the newest or the oldest clip of a list that is newest first', () => {
    expect(startIndex('newest', 5, 'newest_first')).toBe(0);
    expect(startIndex('oldest', 5, 'newest_first')).toBe(4);
    expect(startIndex('none', 5, 'newest_first')).toBe(-1);
    expect(startIndex('live', 5, 'newest_first')).toBe(-1);
    expect(startIndex('newest', 0, 'newest_first')).toBe(-1);
  });

  it('reverses the list for newest first, and leaves the clips it was given as they are', () => {
    const clips = ['a', 'b', 'c'];
    expect(orderClips(clips, 'newest_first')).toEqual(['c', 'b', 'a']);
    expect(clips).toEqual(['a', 'b', 'c']);
    expect(orderClips(clips, 'oldest_first')).toEqual(['a', 'b', 'c']);
  });
});

group('rangeIsLive', () => {
  // 2026-06-21 08:10 in Los Angeles.
  const at = (time: string) => Date.parse(`2026-06-21T${time}-07:00`);
  const live = (range: string, time: string, config = NIGHT) => rangeIsLive(range, at(time), LA, config);

  it('always takes new clips for the last 12 or 24 hours, in any time zone', () => {
    for (const zone of [LA, 'UTC', 'Asia/Tokyo']) {
      expect(rangeIsLive('12h', at('08:10:00'), zone, NIGHT), zone).toBe(true);
      expect(rangeIsLive('24h', at('08:10:00'), zone, NIGHT), zone).toBe(true);
    }
  });

  it('takes new clips for the night until 15 minutes after it ends, as a clip can run past the end', () => {
    expect(live('night', '07:00:00')).toBe(true);
    expect(live('night', '08:14:59')).toBe(true);
    expect(live('night', '08:15:00')).toBe(true);
    expect(live('night', '08:16:00')).toBe(false);
    expect(live('night', '23:00:00')).toBe(false);
  });

  it('reads the night in the home time zone, not the browser', () => {
    // 08:10 in Los Angeles is 15:10 UTC: in UTC the night ended 7 hours ago.
    expect(rangeIsLive('night', at('08:10:00'), 'UTC', NIGHT)).toBe(false);
    expect(rangeIsLive('night', at('00:30:00'), 'UTC', NIGHT)).toBe(true);
  });

  it('takes new clips for today only', () => {
    expect(live('2026-06-21', '08:10:00')).toBe(true);
    expect(live('2026-06-20', '08:10:00')).toBe(false);
    expect(live('2026-06-20', '00:14:00')).toBe(true);
  });
});

group('text', () => {
  it('formats durations', () => {
    expect(formatDuration(29)).toBe('0:29');
    expect(formatDuration(186)).toBe('3:06');
    expect(formatDuration(3599)).toBe('59:59');
    expect(formatDuration(3661)).toBe('1:01:01');
  });

  it('describes a clip', () => {
    expect(describe({ duration: 186, objects: ['human', 'vehicle'], recording: true }, '10:48')).toBe(
      '10:48 · 3:06 · Human · Vehicle · recording',
    );
    expect(describe({ duration: 5, objects: [], recording: false }, '10:48')).toBe('10:48 · 0:05');
  });

  it('labels the camera menu', () => {
    expect(cameraLabel(3, 3)).toBe('Cameras: all');
    expect(cameraLabel(1, 3)).toBe('Cameras: 1 of 3');
    expect(cameraLabel(0, 3)).toBe('Cameras: 0 of 3');
  });

  it('reads an error', () => {
    expect(errorText(new Error('boom'))).toBe('boom');
    expect(errorText({ code: 'request_failed' })).toBe('request_failed');
    expect(errorText('plain')).toBe('plain');
    expect(errorText(null)).toBe('null');
    expect(errorText({})).toBe('[object Object]');
  });
});

group('cameraChoices', () => {
  const hass = {
    states: {
      'camera.yard': { entity_id: 'camera.yard', state: 'idle', attributes: { friendly_name: 'Yard' } },
      'camera.drive': { entity_id: 'camera.drive', state: 'idle', attributes: { friendly_name: 'Driveway' } },
    },
    entities: {
      'camera.yard': { entity_id: 'camera.yard', platform: 'securityspy' },
      'camera.drive': { entity_id: 'camera.drive', platform: 'securityspy' },
      'camera.hallway': { entity_id: 'camera.hallway', platform: 'onvif' },
      'sensor.drive': { entity_id: 'sensor.drive', platform: 'securityspy' },
    },
  } as unknown as HomeAssistant;
  const clip = (entity_id: string | null, camera: string) => ({ entity_id, camera }) as Clip;

  it("lists every SecuritySpy camera by name, and no other integration's", () => {
    expect(cameraChoices(hass, undefined, [])).toEqual([
      { entity_id: 'camera.drive', name: 'Driveway' },
      { entity_id: 'camera.yard', name: 'Yard' },
    ]);
  });

  it('keeps the configured cameras in their order', () => {
    expect(cameraChoices(hass, ['camera.yard', 'camera.gone'], []).map((camera) => camera.name)).toEqual([
      'Yard',
      'camera.gone',
    ]);
  });

  it('falls back to the cameras of the clips', () => {
    const old = { states: {} } as unknown as HomeAssistant;
    const clips = [clip('camera.b', 'Bee'), clip('camera.a', 'Ant'), clip('camera.b', 'Bee'), clip(null, 'X')];
    expect(cameraChoices(old, undefined, clips)).toEqual([
      { entity_id: 'camera.a', name: 'Ant' },
      { entity_id: 'camera.b', name: 'Bee' },
    ]);
  });
});

group('layout', () => {
  it('has a fixed height with a number of rows in a sections view, and in a panel view', () => {
    expect(hasFixedHeight('grid', { grid_options: { rows: 8 } })).toBe(true);
    expect(hasFixedHeight('grid', { grid_options: { rows: 'auto' } })).toBe(false);
    expect(hasFixedHeight('grid', { grid_options: { columns: 12 } })).toBe(false);
    expect(hasFixedHeight('grid', {})).toBe(false);
    expect(hasFixedHeight('panel', {})).toBe(true);
    // A masonry view does not use the sections view's size.
    expect(hasFixedHeight(undefined, { grid_options: { rows: 8 } })).toBe(false);
  });

  const SIZES = [0, 200, 320, 412, 504, 600, 860, 900, 1200, 1600].flatMap((width) =>
    [0, 250, 376, 504, 700, 800, 900, 1400].map((height) => ({ width, height })),
  );

  it('keeps a layout that the config names, at every size', () => {
    for (const choice of LIST_LAYOUTS.filter((layout) => layout !== 'auto')) {
      for (const size of [undefined, ...SIZES]) expect(pickLayout(choice, size, false)).toBe(choice);
    }
  });

  it('keeps the list under the player without a fixed height, or before the card has a size', () => {
    expect(pickLayout('auto', undefined, false)).toBe('below');
    expect(pickLayout('auto', { width: 0, height: 0 }, true)).toBe('below');
    expect(pickLayout('auto', { width: 860, height: 0 }, true)).toBe('below');
    expect(pickLayout('auto', { width: 0, height: 300 }, false)).toBe('below');
  });

  it('keeps the list under the player when exactly its minimum fits', () => {
    // 412 * 9 / 16 = 231.75 for the player, and 100 for the controls.
    expect(pickLayout('auto', { width: 412, height: 100 + 231.75 + MIN_LIST_HEIGHT }, false)).toBe('below');
    expect(pickLayout('auto', { width: 412, height: 100 + 231.75 + MIN_LIST_HEIGHT - 0.25 }, false)).toBe('filmstrip');
  });

  it('takes the filmstrip when both layouts give the same player', () => {
    const size = { width: 1000, height: 596.25 };
    expect(playerSize('beside', size.width, size.height, false).width).toBe(660);
    expect(playerSize('filmstrip', size.width, size.height, false).width).toBe(660);
    expect(pickLayout('auto', size, false)).toBe('filmstrip');
  });

  it('gives the side list the width that the styles give it: 34%, from 240 to 380 pixels', () => {
    expect([400, 1000, 2000].map(sideListWidth)).toEqual([240, 340, 380]);
  });

  it('gives a smaller player under a title, where the height sets its size', () => {
    for (const layout of ['beside', 'filmstrip'] as const) {
      expect(playerSize(layout, 1600, 500, true).width, layout).toBeLessThan(
        playerSize(layout, 1600, 500, false).width,
      );
    }
  });

  it.each([
    [860, 504, 'beside'],
    [1600, 700, 'beside'],
    [412, 504, 'filmstrip'],
    [1200, 900, 'filmstrip'],
    [412, 800, 'below'],
    [860, 900, 'below'],
  ])('chooses for %i x %i: %s', (width, height, layout) => {
    expect(pickLayout('auto', { width, height }, true)).toBe(layout);
  });

  it('keeps the list under a full-width player only when some rows of it fit, else gives the larger player', () => {
    for (const title of [false, true]) {
      for (const size of SIZES.filter(({ width, height }) => width && height)) {
        const layout = pickLayout('auto', size, title);
        const under = size.height - (title ? TITLE_HEIGHT : 0) - CONTROLS_HEIGHT - (size.width * 9) / 16;
        expect(layout === 'below', JSON.stringify(size)).toBe(under >= MIN_LIST_HEIGHT);
        if (layout === 'below') continue;
        const other = layout === 'beside' ? 'filmstrip' : 'beside';
        const [w, h] = [size.width, size.height];
        expect(playerSize(layout, w, h, title).width, JSON.stringify(size)).toBeGreaterThanOrEqual(
          playerSize(other, w, h, title).width,
        );
      }
    }
  });

  it('gives a 16:9 player that fits the card, or none', () => {
    for (const layout of ['below', 'beside', 'filmstrip', 'popup'] as const) {
      for (const compact of [false, true]) {
        for (const { width, height } of SIZES) {
          const player = playerSize(layout, width, height, true, compact);
          expect(player.width).toBeGreaterThanOrEqual(0);
          expect(player.width).toBeLessThanOrEqual(width);
          expect(player.height).toBeLessThanOrEqual(Math.max(0, height));
          expect(player.height).toBeCloseTo((player.width * 9) / 16);
        }
      }
    }
  });

  it('gives the popup filmstrip the most room for the player, and the one-row controls more than the full', () => {
    for (const { width, height } of SIZES) {
      for (const layout of ['below', 'beside', 'filmstrip'] as const) {
        const popup = playerSize('popup', width, height, false).height;
        expect(popup).toBeGreaterThanOrEqual(playerSize(layout, width, height, false).height);
      }
      for (const layout of ['below', 'beside', 'filmstrip', 'popup'] as const) {
        const full = playerSize(layout, width, height, false).height;
        expect(playerSize(layout, width, height, false, true).height).toBeGreaterThanOrEqual(full);
      }
    }
  });
});

group('pickView', () => {
  const SIZES = [0, 180, 300, 359, 360, 436, 600, 880, 1200, 1600].flatMap((width) =>
    [0, 184, 248, 300, 376, 504, 700, 950].map((height) => ({ width, height })),
  );
  const player = (layout: Layout, compact: boolean, { width, height }: { width: number; height: number }) =>
    playerSize(layout, width, height, false, compact).height;

  it('keeps the list under the player without a fixed height, and folds the controls only on a narrow card', () => {
    for (const size of [undefined, ...SIZES]) {
      const narrow = !!size && size.width > 0 && size.width < COMPACT_WIDTH;
      expect(pickView('auto', size, false, false), JSON.stringify(size)).toEqual({ layout: 'below', compact: narrow });
      expect(pickView('popup', size, false, true).layout).toBe('popup');
    }
    expect(pickView('auto', { width: COMPACT_WIDTH - 0.25, height: 0 }, false, false).compact).toBe(true);
    expect(pickView('auto', { width: COMPACT_WIDTH, height: 0 }, false, false).compact).toBe(false);
  });

  it('keeps a layout that the config names, at every size', () => {
    for (const choice of LIST_LAYOUTS.filter((layout) => layout !== 'auto')) {
      for (const size of SIZES) expect(pickView(choice, size, true, false).layout).toBe(choice);
    }
  });

  it('folds the controls on a narrow card, or when that makes a short player taller', () => {
    for (const choice of LIST_LAYOUTS) {
      for (const size of SIZES.filter(({ width, height }) => width && height)) {
        const { layout, compact } = pickView(choice, size, true, false);
        const full = player(layout, false, size);
        const helps = full < MIN_PLAYER_HEIGHT && player(layout, true, size) > full;
        expect(compact, `${choice} ${JSON.stringify(size)}`).toBe(size.width < COMPACT_WIDTH || helps);
      }
    }
  });

  it('opens the filmstrip from a button only when the other layouts leave a short player and it gives a bigger one', () => {
    for (const size of SIZES.filter(({ width, height }) => width && height)) {
      const view = pickView('auto', size, true, false);
      const other = pickLayout('auto', size, false);
      if (view.layout !== 'popup') {
        expect(view.layout, JSON.stringify(size)).toBe(other);
        continue;
      }
      const best = Math.max(player(other, false, size), player(other, true, size));
      expect(best, JSON.stringify(size)).toBeLessThan(MIN_PLAYER_HEIGHT);
      expect(player('popup', view.compact, size), JSON.stringify(size)).toBeGreaterThan(best);
    }
  });

  it.each([
    [880, 504, 'beside', false],
    [436, 504, 'filmstrip', false],
    [436, 376, 'popup', false],
    [436, 248, 'popup', true],
    // The width sets the player's size, so a filmstrip that stays in view costs nothing.
    [300, 504, 'filmstrip', true],
    [300, 300, 'popup', true],
    [880, 950, 'below', false],
    // The compact filmstrip leaves exactly the least player: 377 = 52 + 125 + 200.
    [500, 377, 'filmstrip', true],
    [500, 376.75, 'popup', false],
  ])('chooses for %i x %i: %s, compact %s', (width, height, layout, compact) => {
    expect(pickView('auto', { width, height }, true, false)).toEqual({ layout, compact });
  });

  it('keeps room for some rows of a list under a fixed player', () => {
    // 500 - 100 for the controls - 120 for the list.
    expect(playerSize('below', 1600, 500, false).height).toBe(280);
    expect(pickView('below', { width: 1600, height: 300 }, true, false)).toEqual({ layout: 'below', compact: true });
  });

  it('folds the controls only under the least player height', () => {
    // 300 = 100 for the controls and 200 for the player, which the width does not limit.
    expect(pickView('popup', { width: 1600, height: 300 }, true, false).compact).toBe(false);
    expect(pickView('popup', { width: 1600, height: 299.75 }, true, false).compact).toBe(true);
  });
});

group('follow motion', () => {
  const NOW = Date.parse('2026-12-23T18:00:00Z');
  const TIMEOUT = 120_000;
  const state = (entity_id: string, value: string, device_class?: string, secondsAgo = 0) => ({
    entity_id,
    state: value,
    last_changed: new Date(NOW - secondsAgo * 1000).toISOString(),
    attributes: device_class ? { device_class } : {},
  });
  const entry = (entity_id: string, device_id: string | null, platform = 'securityspy') => ({
    entity_id,
    device_id,
    platform,
  });
  const HASS = {
    states: Object.fromEntries(
      [
        state('binary_sensor.drive_motion', 'off', 'motion'),
        state('binary_sensor.drive_online', 'on', 'connectivity'),
        state('event.drive_object', 'unknown', 'motion'),
        state('binary_sensor.yard_motion', 'off', 'motion'),
        state('binary_sensor.porch_motion', 'off', 'motion'),
        state('binary_sensor.onvif_motion', 'off', 'motion'),
        state('binary_sensor.loose_motion', 'off', 'motion'),
      ].map((item) => [item.entity_id, item]),
    ),
    entities: Object.fromEntries(
      [
        entry('camera.drive', 'd1'),
        entry('binary_sensor.drive_motion', 'd1'),
        entry('binary_sensor.drive_online', 'd1'),
        entry('event.drive_object', 'd1'),
        entry('camera.yard', 'd2'),
        entry('binary_sensor.yard_motion', 'd2'),
        // A camera that the card does not show.
        entry('camera.porch', 'd3'),
        entry('binary_sensor.porch_motion', 'd3'),
        // Another integration on the same device.
        entry('binary_sensor.onvif_motion', 'd1', 'onvif'),
        entry('binary_sensor.loose_motion', null),
        // In the registry, but with no state yet.
        entry('binary_sensor.yard_new', 'd2'),
        entry('camera.nodevice', null),
      ].map((item) => [item.entity_id, item]),
    ),
  } as unknown as HomeAssistant;

  it("finds the motion sensor on each camera's device", () => {
    expect([...motionSensors(HASS, ['camera.drive', 'camera.yard', 'camera.nodevice', 'camera.gone'])]).toEqual([
      ['binary_sensor.drive_motion', 'camera.drive'],
      ['binary_sensor.yard_motion', 'camera.yard'],
    ]);
    expect(motionSensors({ states: {} } as unknown as HomeAssistant, ['camera.drive']).size).toBe(0);
  });

  const SENSORS = new Map([
    ['binary_sensor.drive_motion', 'camera.drive'],
    ['binary_sensor.yard_motion', 'camera.yard'],
  ]);
  const states = (drive?: string, yard?: string) => ({
    ...(drive ? { 'binary_sensor.drive_motion': state('binary_sensor.drive_motion', drive) } : {}),
    ...(yard ? { 'binary_sensor.yard_motion': state('binary_sensor.yard_motion', yard) } : {}),
  });

  it.each([
    ['off', 'on', 'camera.drive'],
    ['on', 'on', undefined],
    ['on', 'off', undefined],
    ['off', 'off', undefined],
    ['unavailable', 'on', undefined],
    ['off', 'unavailable', undefined],
    [undefined, 'on', undefined],
    ['off', undefined, undefined],
  ])('gives the camera of a sensor that goes from %s to %s: %s', (before, after, camera) => {
    expect(triggeredCamera(states(before), states(after), SENSORS, new Set())).toBe(camera);
  });

  it('gives the last camera when two come on, and leaves out the hidden cameras', () => {
    expect(triggeredCamera(states('off', 'off'), states('on', 'on'), SENSORS, new Set())).toBe('camera.yard');
    expect(triggeredCamera(states('off', 'off'), states('on', 'on'), SENSORS, new Set(['camera.yard']))).toBe(
      'camera.drive',
    );
    expect(triggeredCamera(states('off', 'off'), states('on', 'off'), SENSORS, new Set(['camera.drive']))).toBe(
      undefined,
    );
  });

  // [state, seconds since it changed]
  type Timed = [string, number];
  const timed = (drive?: Timed, yard?: Timed) => ({
    ...(drive
      ? { 'binary_sensor.drive_motion': state('binary_sensor.drive_motion', drive[0], 'motion', drive[1]) }
      : {}),
    ...(yard ? { 'binary_sensor.yard_motion': state('binary_sensor.yard_motion', yard[0], 'motion', yard[1]) } : {}),
  });

  it.each([
    [['on', 0], 'camera.drive'],
    [['on', 119.999], 'camera.drive'],
    // A sensor can stay on for hours when no end comes.
    [['on', 120], undefined],
    [['on', 3600], undefined],
    [['off', 0], 'camera.drive'],
    [['off', 119.999], 'camera.drive'],
    [['off', 120], undefined],
    [['off', 3600], undefined],
    [['unavailable', 10], undefined],
    [undefined, undefined],
  ] as [Timed | undefined, string | undefined][])(
    'opens on a camera whose sensor changed less than the timeout ago: %j gives %s',
    (drive, camera) => {
      expect(recentMotionCamera(timed(drive), SENSORS, new Set(), NOW, TIMEOUT)).toBe(camera);
    },
  );

  it('opens on the sensor that changed last, and leaves out the hidden cameras', () => {
    const none = new Set<string>();
    expect(recentMotionCamera(timed(['off', 30], ['on', 60]), SENSORS, none, NOW, TIMEOUT)).toBe('camera.drive');
    expect(recentMotionCamera(timed(['off', 30], ['on', 10]), SENSORS, none, NOW, TIMEOUT)).toBe('camera.yard');
    expect(recentMotionCamera(timed(['off', 30], ['off', 200]), SENSORS, none, NOW, TIMEOUT)).toBe('camera.drive');
    expect(recentMotionCamera(timed(['off', 30], ['on', 10]), SENSORS, new Set(['camera.yard']), NOW, TIMEOUT)).toBe(
      'camera.drive',
    );
  });

  it('leaves out a change that most sensors share, as when Home Assistant starts', () => {
    const many = new Map(Array.from({ length: 6 }, (_, i) => [`binary_sensor.c${i}_motion`, `camera.c${i}`]));
    const pick = (ages: number[]) =>
      recentMotionCamera(
        Object.fromEntries(
          ages.map((age, i) => [
            `binary_sensor.c${i}_motion`,
            state(`binary_sensor.c${i}_motion`, 'off', 'motion', age),
          ]),
        ),
        many,
        new Set(['camera.c5']),
        NOW,
        TIMEOUT,
      );
    // All six in one moment, a hidden camera too: a start.
    expect(pick([30, 30, 30, 30, 30, 30.001])).toBeUndefined();
    // Two cameras in one moment can be one car.
    expect(pick([30, 30.5, 500, 600, 700, 800])).toBe('camera.c0');
    // Three of six in 2 seconds are too many, but not 2 seconds apart.
    expect(pick([30, 31, 31.9, 500, 600, 700])).toBeUndefined();
    expect(pick([30, 32, 32, 500, 600, 700])).toBe('camera.c0');
    // Motion after a start counts.
    expect(pick([10, 60, 60, 60, 60, 60])).toBe('camera.c0');
    // With two cameras, both in one moment is still motion.
    expect(recentMotionCamera(timed(['off', 30], ['off', 30]), SENSORS, new Set(), NOW, TIMEOUT)).toBe('camera.drive');
  });

  it('follows a camera until the timeout after its sensor changed, also while it is on', () => {
    const states = timed(['off', 30], ['off', 90]);
    expect(followUntil(states, SENSORS, 'camera.drive', TIMEOUT)).toBe(NOW - 30_000 + TIMEOUT);
    expect(followUntil(states, SENSORS, 'camera.yard', TIMEOUT)).toBe(NOW - 90_000 + TIMEOUT);
    expect(followUntil(timed(['on', 300]), SENSORS, 'camera.drive', TIMEOUT)).toBe(NOW - 300_000 + TIMEOUT);
    expect(followUntil(timed(['unavailable', 30]), SENSORS, 'camera.drive', TIMEOUT)).toBe(NOW - 30_000 + TIMEOUT);
    // A camera with no sensor, or a sensor with no state, stops now.
    expect(followUntil(timed(['off', 30]), SENSORS, 'camera.yard', TIMEOUT)).toBe(0);
    expect(followUntil(states, SENSORS, 'camera.porch', TIMEOUT)).toBe(0);
  });
});

group('filterSummary', () => {
  it('names the time span, and only the filters that hide something', () => {
    expect(filterSummary('night', 'en', 4, 14, 14)).toBe('Last night');
    expect(filterSummary('24h', 'en', 4, 0, 0)).toBe('Last 24 h');
    expect(filterSummary('2026-06-20', 'en', 2, 5, 14)).toBe('Sat, Jun 20 · Types: 2 of 4 · Cameras: 5 of 14');
    expect(filterSummary('2026-06-20', 'de', 0, 14, 14)).toBe('Sa., 20. Juni · Types: 0 of 4');
  });
});
