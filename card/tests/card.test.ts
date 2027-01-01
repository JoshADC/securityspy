import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIVE_DELAY_MS, RETRY_MS } from '../src/securityspy-events-card';
import type { SecuritySpyEventsCard } from '../src/securityspy-events-card';
import type { Clip, HomeAssistant, Kind } from '../src/types';

const LA = 'America/Los_Angeles';

function clip(camera: string, entity_id: string | null, start: string, objects: Kind[] = []): Clip {
  return {
    camera,
    entity_id,
    start,
    duration: 30,
    objects,
    recording: false,
    media_content_id: `media-source://securityspy/FILE|E|${camera}|${start}`,
    thumbnail: `/api/securityspy/preview/${camera}/${start}`,
    file_name: `${start.slice(0, 10)} ${start.slice(11, 19).replaceAll(':', '-')} M ${camera}.m4v`,
  };
}

const CLIPS = [
  clip('Driveway', 'camera.driveway', '2026-06-20T23:50:00-07:00', ['vehicle']),
  clip('Yard', 'camera.yard', '2026-06-21T01:10:00-07:00'),
  clip('Driveway', 'camera.driveway', '2026-06-21T02:00:00-07:00', ['human']),
];
const playUrl = (item: Clip) => `http://ha.test/api/securityspy/file/${encodeURIComponent(item.camera)}?authSig=s`;

type Message = Record<string, unknown>;
type ClipClosed = { entity_id: string | null };

function makeHass(clips: Clip[] = CLIPS) {
  const listeners = new Set<(event: ClipClosed) => void>();
  const ready = new Set<() => void>();
  const unsubscribe = vi.fn(async () => {});
  const camera = (id: string, name: string) => ({ entity_id: id, state: 'idle', attributes: { friendly_name: name } });
  return {
    states: { 'camera.driveway': camera('camera.driveway', 'Driveway'), 'camera.yard': camera('camera.yard', 'Yard') },
    entities: {
      'camera.driveway': { entity_id: 'camera.driveway', platform: 'securityspy' },
      'camera.yard': { entity_id: 'camera.yard', platform: 'securityspy' },
    },
    locale: { language: 'en', time_format: '24', time_zone: 'server' },
    language: 'en',
    config: { time_zone: LA },
    callWS: vi.fn(async (message: Message) => {
      if (message.type === 'securityspy/clips') return { clips };
      if (message.type === 'media_source/resolve_media') {
        const item = clips.find((c) => c.media_content_id === message.media_content_id)!;
        return { url: `/api/securityspy/file/${encodeURIComponent(item.camera)}?authSig=s` };
      }
      throw new Error(`unexpected ${message.type}`);
    }),
    fetchWithAuth: vi.fn<(path: string) => Promise<Response>>(async () => new Response(new Blob(['jpeg']))),
    hassUrl: (path: string) => `http://ha.test${path}`,
    connection: {
      subscribeMessage: vi.fn(async (callback: (event: ClipClosed) => void, message: Message) => {
        if (message.type !== 'securityspy/clips/subscribe') throw new Error(`unexpected ${message.type}`);
        listeners.add(callback);
        return async () => {
          listeners.delete(callback);
          await unsubscribe();
        };
      }),
      addEventListener: (_: 'ready', callback: () => void) => void ready.add(callback),
      removeEventListener: (_: 'ready', callback: () => void) => void ready.delete(callback),
    },
    /** Home Assistant is back after its connection closed: the subscriptions of before are gone. */
    reconnect: () => {
      listeners.clear();
      ready.forEach((callback) => callback());
    },
    /** What the integration sends when a server closes a clip of this camera. */
    closeClip: (entity_id: string | null) => listeners.forEach((callback) => callback({ entity_id })),
    unsubscribe,
  };
}
type FakeHass = ReturnType<typeof makeHass>;

// happy-dom's IntersectionObserver never calls back; this one does on request.
class FakeObserver {
  static last?: FakeObserver;
  targets = new Set<Element>();
  constructor(private callback: IntersectionObserverCallback) {
    FakeObserver.last = this;
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
  showAll() {
    const entries = [...this.targets].map((target) => ({ target, isIntersecting: true }));
    this.callback(entries as unknown as IntersectionObserverEntry[], this as unknown as IntersectionObserver);
  }
}

let urls: Set<string>;
let play: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  let next = 0;
  urls = new Set();
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:${++next}`;
    urls.add(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void urls.delete(url));
  play = vi.fn(async () => {});
  HTMLMediaElement.prototype.play = play as unknown as () => Promise<void>;
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  delete window.loadCardHelpers;
});

async function settle(card: SecuritySpyEventsCard) {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setTimeout(resolve));
    await card.updateComplete;
  }
}

async function mount(config: Record<string, unknown> = {}, hass: FakeHass = makeHass(), layout?: string) {
  const card = document.createElement('securityspy-events-card') as SecuritySpyEventsCard;
  card.layout = layout;
  card.setConfig({ type: 'custom:securityspy-events-card', ...config });
  card.hass = hass as unknown as HomeAssistant;
  document.body.append(card);
  await settle(card);
  const root = card.shadowRoot!;
  const $ = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const $$ = <T extends Element = HTMLElement>(selector: string) => [...root.querySelectorAll<T>(selector)];
  return { card, hass, root, $, $$ };
}

const text = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
// A day heading, or a clip's camera and description, which are lines of their own.
const row = (li: Element) =>
  li.classList.contains('day') ? text(li) : `${text(li.querySelector('.cam'))} | ${text(li.querySelector('.meta'))}`;
const clipCalls = (hass: FakeHass) => hass.callWS.mock.calls.filter(([m]) => m.type === 'securityspy/clips');
const resolveCalls = (hass: FakeHass) =>
  hass.callWS.mock.calls.filter(([m]) => m.type === 'media_source/resolve_media');
const chip = ($$: (s: string) => HTMLElement[], label: string) => $$('.chip').find((b) => text(b) === label)!;

it('lists the clips oldest first under day headings, in the home time zone', async () => {
  const { hass, $, $$ } = await mount();
  expect($$('ol > li').map(row)).toEqual([
    'Sat, Jun 20',
    'Driveway | 23:50:00 · 0:30 · Vehicle',
    'Sun, Jun 21',
    'Yard | 01:10:00 · 0:30',
    'Driveway | 02:00:00 · 0:30 · Human',
  ]);
  expect(text($('.status'))).toBe('3 clips');
  const [[message]] = clipCalls(hass);
  expect(message).toStrictEqual({ type: 'securityspy/clips', start: expect.any(String), end: expect.any(String) });
});

it('asks only for the configured cameras', async () => {
  const { hass } = await mount({ entities: ['camera.yard'] });
  expect(clipCalls(hass)[0][0].entity_ids).toEqual(['camera.yard']);
});

it('opens the newest clip, paused, with a download link', async () => {
  const { $, $$ } = await mount();
  const video = $<HTMLVideoElement>('video')!;
  expect(video.hidden).toBe(false);
  expect(video.getAttribute('src')).toBe(playUrl(CLIPS[2]));
  expect(play).not.toHaveBeenCalled();
  expect(text($('.caption'))).toBe('Driveway Sun 02:00:00 · 0:30 · Human');
  // The whole caption, for when a fixed height cuts it short.
  expect($('.caption')!.getAttribute('title')).toBe('Driveway Sun 02:00:00 · 0:30 · Human');
  expect($$('.clip').map((b) => b.getAttribute('aria-current'))).toEqual(['false', 'false', 'true']);
  const link = $<HTMLAnchorElement>('a.download')!;
  expect(link.getAttribute('href')).toBe(playUrl(CLIPS[2]));
  expect(link.getAttribute('download')).toBe('2026-06-21 02-00-00 M Driveway.m4v');
});

it('plays with sound unless muted, and keeps the sound set in the player for the next clip', async () => {
  expect((await mount()).$<HTMLVideoElement>('video')!.muted).toBe(false);
  const { card, $ } = await mount({ muted: true });
  const video = $<HTMLVideoElement>('video')!;
  expect(video.muted).toBe(true);
  video.muted = false;
  $('.prev')!.click();
  await settle(card);
  expect(video.getAttribute('src')).toBe(playUrl(CLIPS[1]));
  expect(video.muted).toBe(false);
});

it('opens the oldest clip', async () => {
  const { $ } = await mount({ start_with: 'oldest' });
  expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[0]));
  expect(play).not.toHaveBeenCalled();
});

it('can start with the player closed', async () => {
  const { hass, $ } = await mount({ start_with: 'none' });
  expect($('.player')!.hidden).toBe(true);
  expect(resolveCalls(hass)).toEqual([]);
  expect(text($('.caption'))).toBe('Select a clip');
  expect($('a.download')).toBeNull();
  expect($('.live-button')).toBeNull();
});

function fakeHelpers() {
  const createCardElement = vi.fn((config: Record<string, unknown>) =>
    Object.assign(document.createElement('div'), { config, hass: undefined as HomeAssistant | undefined }),
  );
  window.loadCardHelpers = vi.fn(async () => ({ createCardElement }));
  return createCardElement;
}

it('can start with the live view of the first camera, and goes back to it', async () => {
  const create = fakeHelpers();
  const { card, hass, $, $$ } = await mount({ start_with: 'live' });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][0]).toStrictEqual({
    type: 'picture-entity',
    entity: 'camera.driveway',
    camera_view: 'live',
    show_name: false,
    show_state: false,
    fit_mode: 'contain',
    grid_options: { rows: 1 },
    tap_action: { action: 'none' },
    hold_action: { action: 'none' },
  });
  const live = create.mock.results[0].value;
  // It keeps the camera's aspect ratio: the card's height is not fixed.
  expect(live.layout).toBeUndefined();
  expect($('.live')!.firstElementChild).toBe(live);
  expect(live.hass).toBe(hass);
  expect($('video')!.hidden).toBe(true);
  expect(text($('.caption'))).toBe('Driveway Live');
  expect($('.live-button')!.getAttribute('aria-pressed')).toBe('true');

  // A new hass reaches the live card, even when the card itself does not redraw.
  const next = { ...hass };
  card.hass = next as unknown as HomeAssistant;
  expect(live.hass).toBe(next);

  $$('.clip')[1].click();
  await settle(card);
  expect($('.live')).toBeNull();
  expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[1]));
  expect(play).toHaveBeenCalledTimes(1);

  $('.live-button')!.click();
  await settle(card);
  expect($('.live')!.firstElementChild).toBe(live);
  expect($('video')!.hasAttribute('src')).toBe(false);
  expect($('a.download')).toBeNull();
  expect(create).toHaveBeenCalledTimes(1);
});

it('shows the configured live camera', async () => {
  const create = fakeHelpers();
  const { card, $ } = await mount({ live_camera: 'camera.yard' });
  // Not the start mode, so the newest clip opens, and a Live button waits.
  expect(create).not.toHaveBeenCalled();
  expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[2]));
  $('.live-button')!.click();
  await settle(card);
  expect(create.mock.calls[0][0].entity).toBe('camera.yard');
  expect(text($('.caption'))).toBe('Yard Live');
});

it('filters by kind', async () => {
  const { card, $, $$ } = await mount({ kinds: ['human', 'vehicle', 'animal'] });
  expect(chip($$, 'Motion only').getAttribute('aria-pressed')).toBe('false');
  expect($$('.clip .cam').map(text)).toEqual(['Driveway', 'Driveway']);
  chip($$, 'Human').click();
  await settle(card);
  expect($$('.clip').length).toBe(1);
  chip($$, 'Vehicle').click();
  await settle(card);
  expect(text($('.status'))).toBe('No clips match the filters.');
  chip($$, 'Motion only').click();
  await settle(card);
  expect($$('.clip .cam').map(text)).toEqual(['Yard']);
});

it('has a camera menu that hides cameras', async () => {
  const { card, $, $$ } = await mount();
  const button = $('.cams')!;
  expect(text(button)).toBe('Cameras: all ▾');
  // happy-dom has no popovers, so this is the menu that opens in the card.
  expect($('#camera-menu')!.hidden).toBe(true);
  button.click();
  await settle(card);
  expect($('#camera-menu')!.hidden).toBe(false);
  expect($$('.camera').map(text)).toEqual(['Driveway', 'Yard']);

  const yard = $$<HTMLInputElement>('.camera input')[1];
  yard.checked = false;
  yard.dispatchEvent(new Event('change'));
  await settle(card);
  expect($$('.clip .cam').map(text)).toEqual(['Driveway', 'Driveway']);
  expect(text($('.cams'))).toBe('Cameras: 1 of 2 ▾');

  $('.menu .none')!.click();
  await settle(card);
  expect($$('.clip')).toEqual([]);
  $('.menu .all')!.click();
  await settle(card);
  expect($$('.clip').length).toBe(3);
});

it('has no camera menu when users may not change the cameras, or for one camera', async () => {
  expect((await mount({ camera_select: false })).$('.cams')).toBeNull();
  expect((await mount({ entities: ['camera.yard'] })).$('.cams')).toBeNull();
});

it('steps with the buttons, the arrow keys and auto-advance', async () => {
  const { card, $ } = await mount();
  const src = () => $('video')!.getAttribute('src');
  expect($<HTMLButtonElement>('.next')!.disabled).toBe(true);
  $('.prev')!.click();
  await settle(card);
  expect(src()).toBe(playUrl(CLIPS[1]));
  expect(play).toHaveBeenCalledTimes(1);

  card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, composed: true }));
  await settle(card);
  expect(src()).toBe(playUrl(CLIPS[0]));
  expect($<HTMLButtonElement>('.prev')!.disabled).toBe(true);

  // The date field keeps its own arrow keys.
  $('input[type=date]')!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true }),
  );
  await settle(card);
  expect(src()).toBe(playUrl(CLIPS[0]));

  $('video')!.dispatchEvent(new Event('ended'));
  await settle(card);
  expect(src()).toBe(playUrl(CLIPS[1]));

  const advance = $<HTMLInputElement>('input[name=auto_advance]')!;
  advance.checked = false;
  advance.dispatchEvent(new Event('change'));
  $('video')!.dispatchEvent(new Event('ended'));
  await settle(card);
  expect(src()).toBe(playUrl(CLIPS[1]));
});

it('steps from the place in time of a clip that a filter hides', async () => {
  const { card, $, $$ } = await mount();
  $$('.clip')[1].click();
  await settle(card);
  chip($$, 'Motion only').click();
  await settle(card);
  expect($$('.clip').length).toBe(2);
  $('video')!.dispatchEvent(new Event('ended'));
  await settle(card);
  expect($$('.clip').map((b) => b.getAttribute('aria-current'))).toEqual(['false', 'true']);
  // The last clip, hidden: nothing comes after it, and the one before it is the last in the list.
  chip($$, 'Human').click();
  await settle(card);
  expect($<HTMLButtonElement>('.next')!.disabled).toBe(true);
  $('video')!.dispatchEvent(new Event('ended'));
  await settle(card);
  expect(play).toHaveBeenCalledTimes(2);
  $('.prev')!.click();
  await settle(card);
  expect(play).toHaveBeenCalledTimes(3);
  expect($$('.clip')[0].getAttribute('aria-current')).toBe('true');
});

it('tells a video that broke off from one that the browser cannot play', async () => {
  const { card, $, $$ } = await mount();
  $$('.clip')[0].click();
  await settle(card);
  for (const [code, text] of [
    [2, 'The connection broke off.'],
    [4, 'This browser could not play the clip.'],
  ] as const) {
    Object.defineProperty($('video')!, 'error', { configurable: true, value: { code } });
    $('video')!.dispatchEvent(new Event('error'));
    await settle(card);
    expect($('.status')!.textContent).toContain(text);
  }
});

it('does not go into another time span when the clip ends', async () => {
  const clips = [...CLIPS];
  const { card, $, $$ } = await mount({}, makeHass(clips));
  $$('.clip')[0].click();
  await settle(card);
  clips.splice(0, 3, clip('Yard', 'camera.yard', '2026-06-22T01:00:00-07:00'));
  chip($$, 'Last 12 h').click();
  await settle(card);
  $('video')!.dispatchEvent(new Event('ended'));
  await settle(card);
  expect(play).toHaveBeenCalledTimes(1);
  // The buttons go to the ends of the new list.
  $('.next')!.click();
  await settle(card);
  expect(play).toHaveBeenCalledTimes(2);
});

it('leaves the arrow keys with a modifier to the browser', async () => {
  const { card, $ } = await mount();
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
    const event = new KeyboardEvent('keydown', { key: 'ArrowLeft', [modifier]: true, cancelable: true });
    card.dispatchEvent(event);
    expect(event.defaultPrevented, modifier).toBe(false);
  }
  await settle(card);
  expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[2]));
});

it('opens the live view when the clips cannot be listed', async () => {
  const create = fakeHelpers();
  const hass = makeHass();
  hass.callWS.mockRejectedValueOnce({ code: 'request_failed', message: 'a server is off' });
  const { $ } = await mount({ start_with: 'live', live_camera: 'camera.yard' }, hass);
  expect(create.mock.calls.at(-1)?.[0].entity).toBe('camera.yard');
  expect(text($('.caption'))).toBe('Yard Live');
  expect(text($('.status'))).toBe('Could not list the clips: a server is off');
});

it('loads the thumbnails in view and releases them', async () => {
  const { card, hass, $, $$ } = await mount();
  FakeObserver.last!.showAll();
  await settle(card);
  expect(hass.fetchWithAuth.mock.calls.map(([path]) => path)).toEqual(CLIPS.map((c) => c.thumbnail));
  expect($$<HTMLImageElement>('.clip img').map((img) => img.getAttribute('src'))).toEqual([
    'blob:1',
    'blob:2',
    'blob:3',
  ]);
  // Loaded once: nothing is left to observe.
  expect(FakeObserver.last!.targets.size).toBe(0);

  chip($$, 'Motion only').click();
  await settle(card);
  expect([...urls]).toEqual(['blob:1', 'blob:3']);

  card.remove();
  await settle(card);
  expect(urls.size).toBe(0);
  const video = $('video')!;
  expect(video.hasAttribute('src')).toBe(false);
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
});

it('opens the same clip again after a view switch, paused', async () => {
  const { card, hass, $ } = await mount();
  $('.prev')!.click();
  await settle(card);
  card.remove();
  await settle(card);
  expect($('.player')!.hidden).toBe(true);
  play.mockClear();
  document.body.append(card);
  await settle(card);
  expect(clipCalls(hass).length).toBe(2);
  expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[1]));
  expect(play).not.toHaveBeenCalled();
});

it('fetches again only when the list changes, and redraws only for what it shows', async () => {
  const { card, hass, $ } = await mount();
  card.setConfig({ type: 'x', title: 'Night' });
  await settle(card);
  expect(text($('.title'))).toBe('Night');
  expect(clipCalls(hass).length).toBe(1);
  card.setConfig({ type: 'x', title: 'Night', range: '24h' });
  await settle(card);
  expect(clipCalls(hass).length).toBe(2);

  const render = vi.spyOn(card as unknown as { render: () => unknown }, 'render');
  card.hass = { ...hass, states: { ...hass.states } } as unknown as HomeAssistant;
  await settle(card);
  expect(render).not.toHaveBeenCalled();
  card.hass = { ...hass, locale: { ...hass.locale, time_format: '12' } } as unknown as HomeAssistant;
  await settle(card);
  expect(render).toHaveBeenCalled();
  expect(text($('.clip .meta'))).toMatch(/^11:50:00\sPM/);
});

it('keeps only the answer to the newest request', async () => {
  const hass = makeHass();
  let answerSlow: (value: { clips: Clip[] }) => void = () => {};
  const { card, $$ } = await mount({ start_with: 'none' }, hass);
  hass.callWS.mockImplementationOnce(() => new Promise((resolve) => (answerSlow = resolve)));
  chip($$, 'Last 12 h').click();
  chip($$, 'Last 24 h').click();
  await settle(card);
  answerSlow({ clips: [CLIPS[0]] });
  await settle(card);
  expect($$('.clip').length).toBe(3);
});

it('reports errors', async () => {
  const hass = makeHass();
  hass.callWS.mockRejectedValueOnce({ code: 'request_failed', message: 'SecuritySpy could not list its clips' });
  const { card, $, $$ } = await mount({}, hass);
  expect(text($('.status'))).toBe('Could not list the clips: SecuritySpy could not list its clips');
  $('.refresh')!.click();
  await settle(card);
  expect(text($('.status'))).toBe('3 clips');
  hass.callWS.mockRejectedValueOnce(new Error('gone'));
  $$('.clip')[0].click();
  await settle(card);
  expect(text($('.status'))).toBe('Could not play the clip: gone');
});

it('reverses the order with the button, and next follows the list', async () => {
  const { card, $, $$ } = await mount();
  const order = $('.chip.order')!;
  expect(text(order)).toBe('Oldest first');
  order.click();
  await settle(card);
  expect(text(order)).toBe('Newest first');
  expect($$('ol > li').map(row)).toEqual([
    'Sun, Jun 21',
    'Driveway | 02:00:00 · 0:30 · Human',
    'Yard | 01:10:00 · 0:30',
    'Sat, Jun 20',
    'Driveway | 23:50:00 · 0:30 · Vehicle',
  ]);
  // The open clip stays open, at the top now.
  const src = () => $('video')!.getAttribute('src');
  expect(src()).toBe(playUrl(CLIPS[2]));
  expect($$('.clip').map((b) => b.getAttribute('aria-current'))).toEqual(['true', 'false', 'false']);
  expect($<HTMLButtonElement>('.prev')!.disabled).toBe(true);
  $('.next')!.click();
  await settle(card);
  expect(src()).toBe(playUrl(CLIPS[1]));
  card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true }));
  await settle(card);
  expect(src()).toBe(playUrl(CLIPS[0]));
  $('video')!.dispatchEvent(new Event('ended'));
  await settle(card);
  expect(src()).toBe(playUrl(CLIPS[0]));
});

it('opens in the order of the edit tab, at the newest or the oldest clip', async () => {
  const newest = await mount({ order: 'newest_first' });
  expect(text(newest.$('.chip.order'))).toBe('Newest first');
  expect(newest.$('video')!.getAttribute('src')).toBe(playUrl(CLIPS[2]));
  expect(newest.$$('.clip').map((b) => b.getAttribute('aria-current'))).toEqual(['true', 'false', 'false']);
  document.body.replaceChildren();
  const oldest = await mount({ order: 'newest_first', start_with: 'oldest' });
  expect(oldest.$('video')!.getAttribute('src')).toBe(playUrl(CLIPS[0]));
  expect(oldest.$$('.clip').map((b) => b.getAttribute('aria-current'))).toEqual(['false', 'false', 'true']);
});

it('keeps the order of the button while the editor changes other options', async () => {
  const { card, $ } = await mount();
  $('.chip.order')!.click();
  await settle(card);
  card.setConfig({ type: 'custom:securityspy-events-card', title: 'Night' });
  await settle(card);
  expect(text($('.chip.order'))).toBe('Newest first');
  card.setConfig({ type: 'custom:securityspy-events-card', title: 'Night', order: 'newest_first' });
  card.setConfig({ type: 'custom:securityspy-events-card', title: 'Night', order: 'oldest_first' });
  await settle(card);
  expect(text($('.chip.order'))).toBe('Oldest first');
});

// happy-dom has no layout: the filmstrip starts at 100, and each item in it is 130 wide.
function strip(list: HTMLElement) {
  const items = () => [...list.children] as HTMLElement[];
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === list) return { left: 100, right: 500, top: 0, bottom: 120 } as DOMRect;
    const left = 100 + items().indexOf(this.closest('li') as HTMLElement) * 130 - list.scrollLeft;
    return { left, right: left + 130, top: 0, bottom: 120 } as DOMRect;
  });
}

describe('new clips', () => {
  const later = clip('Yard', 'camera.yard', '2026-06-21T02:30:00-07:00', ['animal']);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function wait(card: SecuritySpyEventsCard, ms = LIVE_DELAY_MS) {
    await vi.advanceTimersByTimeAsync(ms);
    await settle(card);
  }

  it('lists the clips again when a server closes one, and leaves the open clip as it is', async () => {
    const clips = [...CLIPS];
    const { card, hass, $, $$ } = await mount({ range: '12h' }, makeHass(clips));
    expect(hass.connection.subscribeMessage).toHaveBeenCalledWith(
      expect.any(Function),
      { type: 'securityspy/clips/subscribe' },
      { resubscribe: false },
    );
    let answer: () => void = () => {};
    hass.callWS.mockImplementationOnce(
      (message) => new Promise((resolve) => (answer = () => resolve({ clips: message && clips }))),
    );
    clips.push(later);
    hass.closeClip('camera.yard');
    await settle(card);
    // It waits for the files of other cameras first.
    expect(clipCalls(hass).length).toBe(1);
    await wait(card);
    expect(clipCalls(hass).length).toBe(2);
    expect(text($('.status'))).toBe('3 clips');
    answer();
    await settle(card);
    expect($$('ol > li').map(row).at(-1)).toBe('Yard | 02:30:00 · 0:30 · Animal');
    expect(text($('.status'))).toBe('4 clips');
    expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[2]));
    expect($$('.clip').map((b) => b.getAttribute('aria-current'))).toEqual(['false', 'false', 'true', 'false']);
    expect(play).not.toHaveBeenCalled();
  });

  it('lists once for the clips that several cameras close together', async () => {
    const { card, hass } = await mount({ range: '24h' });
    hass.closeClip('camera.yard');
    await vi.advanceTimersByTimeAsync(LIVE_DELAY_MS / 2);
    hass.closeClip('camera.driveway');
    hass.closeClip(null);
    await vi.advanceTimersByTimeAsync(LIVE_DELAY_MS - 200);
    expect(clipCalls(hass).length).toBe(1);
    await wait(card, 200);
    expect(clipCalls(hass).length).toBe(2);
    await wait(card);
    expect(clipCalls(hass).length).toBe(2);
  });

  it('takes no notice of the cameras it does not show, or when its time span is over', async () => {
    const some = await mount({ range: '12h', entities: ['camera.yard'] });
    some.hass.closeClip('camera.driveway');
    some.hass.closeClip(null);
    await wait(some.card);
    expect(clipCalls(some.hass).length).toBe(1);
    some.hass.closeClip('camera.yard');
    await wait(some.card);
    expect(clipCalls(some.hass).length).toBe(2);
    document.body.replaceChildren();
    const day = await mount({ range: '12h' });
    const input = day.$<HTMLInputElement>('input[name=day]')!;
    input.value = '2026-06-20';
    input.dispatchEvent(new Event('change'));
    await settle(day.card);
    expect(clipCalls(day.hass).length).toBe(2);
    day.hass.closeClip('camera.yard');
    await wait(day.card);
    expect(clipCalls(day.hass).length).toBe(2);
  });

  it('with auto-advance on, plays a clip that comes after the last one ended', async () => {
    const clips = [...CLIPS];
    const { card, hass, $ } = await mount({ range: '12h' }, makeHass(clips));
    $('video')!.dispatchEvent(new Event('ended'));
    await settle(card);
    expect(play).not.toHaveBeenCalled();
    clips.push(later);
    hass.closeClip('camera.yard');
    await wait(card);
    expect($('video')!.getAttribute('src')).toBe(playUrl(later));
    expect(play).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'auto-advance is off',
      ($: (s: string) => HTMLElement | null) => {
        const advance = $('input[name=auto_advance]') as HTMLInputElement;
        advance.checked = false;
        advance.dispatchEvent(new Event('change'));
      },
    ],
    ['the clip plays again', ($: (s: string) => HTMLElement | null) => $('video')!.dispatchEvent(new Event('play'))],
    ['the list is newest first', ($: (s: string) => HTMLElement | null) => $('.chip.order')!.click()],
  ])('does not play a new clip by itself when %s', async (_, after) => {
    const clips = [...CLIPS];
    const { card, hass, $ } = await mount({ range: '12h' }, makeHass(clips));
    $('video')!.dispatchEvent(new Event('ended'));
    after($);
    await settle(card);
    clips.push(later);
    hass.closeClip('camera.yard');
    await wait(card);
    expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[2]));
    expect(play).not.toHaveBeenCalled();
  });

  it('stops listening when it leaves the page', async () => {
    const { card, hass } = await mount({ range: '12h' });
    hass.closeClip('camera.yard');
    card.remove();
    await wait(card);
    expect(hass.unsubscribe).toHaveBeenCalledTimes(1);
    hass.closeClip('camera.yard');
    await wait(card);
    expect(clipCalls(hass).length).toBe(1);
    // Back on the page, it listens again.
    document.body.append(card);
    await settle(card);
    hass.closeClip('camera.yard');
    await wait(card);
    expect(clipCalls(hass).length).toBe(3);
  });

  it('listens again after a new connection, when the integration is ready, and gets the clips it missed', async () => {
    const clips = [...CLIPS];
    const { card, hass, $$ } = await mount({ range: '12h' }, makeHass(clips));
    // Home Assistant is up before the integration, which adds the command.
    hass.connection.subscribeMessage.mockRejectedValueOnce({ code: 'unknown_command', message: 'Unknown command.' });
    clips.push(later);
    hass.reconnect();
    await settle(card);
    expect($$('.clip').length).toBe(3);
    await wait(card, RETRY_MS);
    expect($$('.clip').length).toBe(4);
    expect(hass.connection.subscribeMessage).toHaveBeenCalledTimes(3);
    // The old subscription went with its connection: its ID can be in use for another one.
    expect(hass.unsubscribe).not.toHaveBeenCalled();
    const calls = clipCalls(hass).length;
    hass.closeClip('camera.yard');
    await wait(card);
    expect(clipCalls(hass).length).toBe(calls + 1);
    card.remove();
    await settle(card);
    expect(hass.unsubscribe).toHaveBeenCalledTimes(1);
    hass.reconnect();
    expect(vi.getTimerCount()).toBe(0);
    expect(hass.connection.subscribeMessage).toHaveBeenCalledTimes(3);
  });

  it('stops trying to listen when it leaves the page', async () => {
    const hass = makeHass();
    hass.connection.subscribeMessage.mockRejectedValue({ code: 'unknown_command', message: 'Unknown command.' });
    const { card } = await mount({ range: '12h' }, hass);
    expect(vi.getTimerCount()).toBe(1);
    card.remove();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not replace a live view that the user opened with the clip to start with', async () => {
    fakeHelpers();
    const hass = makeHass();
    hass.callWS.mockRejectedValueOnce({ code: 'request_failed', message: 'busy' });
    const { card, $ } = await mount({ range: '12h', live_camera: 'camera.yard' }, hass);
    $('.live-button')!.click();
    await settle(card);
    hass.closeClip('camera.yard');
    await wait(card);
    expect(clipCalls(hass).length).toBe(2);
    expect(text($('.caption'))).toBe('Yard Live');
  });

  it('works without the command, on an integration that does not have it', async () => {
    const hass = makeHass();
    hass.connection.subscribeMessage.mockRejectedValueOnce({ code: 'unknown_command', message: 'Unknown command.' });
    const { $$ } = await mount({ range: '12h' }, hass);
    expect($$('.clip').length).toBe(3);
  });

  it('keeps the rows in view where they are when clips come in above them', async () => {
    const clips = [...CLIPS];
    const { card, hass, $ } = await mount({ range: '12h', order: 'newest_first', start_with: 'none' }, makeHass(clips));
    const list = $('ol')!;
    const rows = () => [...list.children] as HTMLElement[];
    // happy-dom has no layout: the list's top is at 100, and each row is 50 high.
    const layout = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === list) return { top: 100, bottom: 400 } as DOMRect;
      const top = 100 + rows().indexOf(this as HTMLElement) * 50 - list.scrollTop;
      return { top, bottom: top + 50 } as DOMRect;
    });
    list.scrollTop = 120;
    // Rows 0 (a day heading) and 1 are above the list's top; row 2 is the first in view.
    const first = rows()[2].dataset.key;
    clips.push(later);
    hass.closeClip('camera.yard');
    await wait(card);
    // One row more above it, so the list scrolls one row down and the row stays where it was.
    expect(rows()[3].dataset.key).toBe(first);
    expect(list.scrollTop).toBe(170);
    layout.mockRestore();
  });

  it('keeps the clips in view in a filmstrip where they are when clips come in before them', async () => {
    const clips = [...CLIPS];
    const { card, hass, $ } = await mount(
      { list_layout: 'filmstrip', range: '12h', order: 'newest_first', start_with: 'none' },
      makeHass(clips),
    );
    const list = $('ol')!;
    const items = () => [...list.children] as HTMLElement[];
    const layout = strip(list);
    list.scrollLeft = 200;
    // Item 0 (a day heading) is before the strip's start; item 1 is the first in view, 70 before it.
    const first = items()[1].dataset.key;
    clips.push(later);
    hass.closeClip('camera.yard');
    await wait(card);
    expect(items()[2].dataset.key).toBe(first);
    expect(list.scrollLeft).toBe(330);
    expect(list.scrollTop).toBe(0);
    layout.mockRestore();
  });

  it('shows new clips at the top of a list that is newest first and scrolled to the top', async () => {
    const clips = [...CLIPS];
    const { card, hass, $, $$ } = await mount(
      { range: '12h', order: 'newest_first', start_with: 'none' },
      makeHass(clips),
    );
    clips.push(later);
    hass.closeClip('camera.yard');
    await wait(card);
    expect($('ol')!.scrollTop).toBe(0);
    expect($$('ol > li').map(row).slice(0, 2)).toEqual(['Sun, Jun 21', 'Yard | 02:30:00 · 0:30 · Animal']);
  });
});

// happy-dom's ResizeObserver never calls back; this one does on request.
class FakeResize {
  static last?: FakeResize;
  constructor(private callback: ResizeObserverCallback) {
    FakeResize.last = this;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  resize(width: number, height: number) {
    const entries = [{ contentRect: { width, height } }] as unknown as ResizeObserverEntry[];
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

describe('layout', () => {
  const FIXED = { grid_options: { rows: 8 } };

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResize);
  });

  it('keeps the list and the rows of filters when the height is not fixed', async () => {
    const cases: [string | undefined, Record<string, unknown>][] = [
      [undefined, FIXED],
      ['grid', {}],
      ['grid', { grid_options: { rows: 'auto' } }],
    ];
    for (const [layout, config] of cases) {
      const { card, $ } = await mount(config, makeHass(), layout);
      const name = `${layout} ${JSON.stringify(config)}`;
      expect(card.hasAttribute('fixed'), name).toBe(false);
      expect(card.getAttribute('list-layout'), name).toBe('below');
      expect($('ha-card > .ranges'), name).not.toBeNull();
      expect($('ha-card > .kinds .chip.order'), name).not.toBeNull();
      expect($('.folded'), name).toBeNull();
      expect(text($('ha-card > .status')), name).toBe('3 clips');
      card.remove();
    }
  });

  it('folds the filters into a menu when Home Assistant fixes the height', async () => {
    const { card, hass, $, $$ } = await mount(FIXED, makeHass(), 'grid');
    expect(card.hasAttribute('fixed')).toBe(true);
    expect($('ha-card > .ranges')).toBeNull();
    expect($('ha-card > .kinds')).toBeNull();
    const status = () => text($('.folded .status'));
    expect(status()).toBe('Last night · 3 clips');
    expect($('.folded .status')!.getAttribute('role')).toBe('status');

    const menu = $('#filter-menu')!;
    // happy-dom has no popovers, so this is the menu that opens in the card.
    expect(menu.hidden).toBe(true);
    $('.chip.filters')!.click();
    await settle(card);
    expect(menu.hidden).toBe(false);
    expect($('.chip.filters')!.getAttribute('aria-expanded')).toBe('true');
    // All that the two rows have, but the order has its own button and the cameras are a list.
    const all = (selector: string) => [...menu.querySelectorAll<HTMLElement>(selector)];
    expect(all('.chip.range').map(text)).toEqual(['Last night', 'Last 12 h', 'Last 24 h']);
    expect(all('input[type=date]').length).toBe(1);
    expect(all('.refresh').length).toBe(1);
    expect(all('.chip.kind').map(text)).toEqual(['Human', 'Vehicle', 'Animal', 'Motion only']);
    expect(all('.order, .cams, #camera-menu')).toEqual([]);
    expect(all('.cameras .camera').map(text)).toEqual(['Driveway', 'Yard']);

    all('.chip.kind')[1].click();
    await settle(card);
    expect(status()).toBe('Last night · Types: 3 of 4 · 2 clips');
    const yard = all('.camera input')[1] as HTMLInputElement;
    yard.checked = false;
    yard.dispatchEvent(new Event('change'));
    await settle(card);
    expect(status()).toBe('Last night · Types: 3 of 4 · Cameras: 1 of 2 · 1 clip');
    expect($$('.clip .cam').map(text)).toEqual(['Driveway']);

    all('.chip.range')[1].click();
    await settle(card);
    expect(hass.callWS.mock.calls.filter(([message]) => message.type === 'securityspy/clips').length).toBe(2);
    expect(status()).toBe('Last 12 h · Types: 3 of 4 · Cameras: 1 of 2 · 1 clip');
  });

  it('reverses the order with the button of the folded row', async () => {
    const { card, $, $$ } = await mount(FIXED, makeHass(), 'grid');
    const order = $('.folded .order')!;
    expect(order.getAttribute('title')).toBe('Oldest first: reverse the order');
    order.click();
    await settle(card);
    expect($$('.clip .meta').map(text)[0]).toMatch(/^02:00:00/);
    expect(order.getAttribute('title')).toBe('Newest first: reverse the order');
  });

  it('follows Home Assistant when the rows or the view change', async () => {
    const { card } = await mount();
    const config = (more: Record<string, unknown> = {}) =>
      card.setConfig({ type: 'custom:securityspy-events-card', ...more });
    card.layout = 'grid';
    config(FIXED);
    await settle(card);
    expect(card.hasAttribute('fixed')).toBe(true);
    config({ grid_options: { rows: 'auto' } });
    await settle(card);
    expect(card.hasAttribute('fixed')).toBe(false);
    card.layout = 'panel';
    await settle(card);
    expect(card.hasAttribute('fixed')).toBe(true);
  });

  it('chooses the side list or the filmstrip from the size of a fixed card', async () => {
    const { card } = await mount(FIXED, makeHass(), 'grid');
    const resize = FakeResize.last!;
    // Before it has a size.
    expect(card.getAttribute('list-layout')).toBe('below');
    const sizes = [
      [860, 504, 'beside', false],
      [412, 504, 'filmstrip', false],
      [412, 900, 'below', false],
      [436, 248, 'popup', true],
      [300, 504, 'filmstrip', true],
    ] as const;
    for (const [width, height, layout, compact] of sizes) {
      resize.resize(width, height);
      await settle(card);
      expect(card.getAttribute('list-layout'), `${width} x ${height}`).toBe(layout);
      expect(card.hasAttribute('compact'), `${width} x ${height}`).toBe(compact);
      expect(card.hasAttribute('strip'), `${width} x ${height}`).toBe(layout === 'filmstrip' || layout === 'popup');
    }
    resize.resize(412, 504);
    // Without a fixed height the size does not matter.
    card.setConfig({ type: 'custom:securityspy-events-card' });
    await settle(card);
    expect(card.getAttribute('list-layout')).toBe('below');
    // A layout from the edit tab stays.
    card.setConfig({ type: 'custom:securityspy-events-card', ...FIXED, list_layout: 'beside' });
    await settle(card);
    expect(card.getAttribute('list-layout')).toBe('beside');
  });

  it('asks for enough rows for a player and one row of controls', async () => {
    const { card } = await mount();
    expect(card.getGridOptions()).toStrictEqual({ columns: 12, min_columns: 6, rows: 'auto', min_rows: 4 });
    card.setConfig({ type: 'custom:securityspy-events-card', title: 'Clips' });
    expect(card.getGridOptions().min_rows).toBe(5);
  });

  it('keeps a black player beside the list and above the filmstrip, with nothing open', async () => {
    for (const list_layout of ['beside', 'filmstrip']) {
      const { card, $, $$ } = await mount({ list_layout, start_with: 'none' });
      expect($('.player')!.hidden, list_layout).toBe(false);
      expect($('video')!.hidden, list_layout).toBe(false);
      expect($('video')!.hasAttribute('controls'), list_layout).toBe(false);
      $$('.clip')[0].click();
      await settle(card);
      expect($('video')!.hasAttribute('controls'), list_layout).toBe(true);
      card.remove();
    }
  });

  it('lets the live view fill a fixed player', async () => {
    const create = fakeHelpers();
    const { card } = await mount({ ...FIXED, start_with: 'live' }, makeHass(), 'grid');
    const live = create.mock.results[0].value;
    expect(live.layout).toBe('grid');
    card.setConfig({ type: 'custom:securityspy-events-card', start_with: 'live' });
    await settle(card);
    expect(live.layout).toBeUndefined();
  });

  it('names the whole clip on each item of the filmstrips, where the text is short', async () => {
    for (const list_layout of ['filmstrip', 'popup']) {
      const { card, $$ } = await mount({ list_layout });
      expect($$('.clip')[0].getAttribute('title'), list_layout).toBe('Driveway · 23:50:00 · 0:30 · Vehicle');
      card.remove();
    }
    const below = await mount();
    expect(below.$$('.clip')[0].hasAttribute('title')).toBe(false);
  });

  it('shows the current clip at the start of the filmstrip', async () => {
    const { card, $ } = await mount({ list_layout: 'filmstrip', start_with: 'oldest' });
    const list = $('ol')!;
    const layout = strip(list);
    $('.next')!.click();
    await settle(card);
    // Items: a day heading, the first clip, a day heading, the next clip: that is item 3.
    expect(list.scrollLeft).toBe(390);
    expect(list.scrollTop).toBe(0);
    layout.mockRestore();
  });

  it.each(['filmstrip', 'popup'])(
    'moves the %s along with a mouse wheel, and leaves the page to it at the ends',
    async (list_layout) => {
      const { $ } = await mount({ list_layout });
      const list = $('ol')!;
      Object.defineProperties(list, { scrollWidth: { value: 1000 }, clientWidth: { value: 400 } });
      const wheel = (init: WheelEventInit) => {
        const event = new WheelEvent('wheel', { cancelable: true, bubbles: true, ...init });
        list.dispatchEvent(event);
        return event.defaultPrevented;
      };
      expect(wheel({ deltaY: 100 })).toBe(true);
      expect(list.scrollLeft).toBe(100);
      // Three lines of 16 pixels.
      expect(wheel({ deltaY: 3, deltaMode: 1 })).toBe(true);
      expect(list.scrollLeft).toBe(148);
      // A sideways scroll is the browser's own.
      expect(wheel({ deltaX: 50, deltaY: 10 })).toBe(false);
      list.scrollLeft = 600;
      expect(wheel({ deltaY: 100 })).toBe(false);
      list.scrollLeft = 0;
      expect(wheel({ deltaY: -100 })).toBe(false);
      expect(list.scrollLeft).toBe(0);

      const below = await mount();
      const rows = below.$('ol')!;
      Object.defineProperties(rows, { scrollWidth: { value: 1000 }, clientWidth: { value: 400 } });
      const event = new WheelEvent('wheel', { cancelable: true, deltaY: 100 });
      rows.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    },
  );
});

describe('compact row', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResize);
  });

  async function narrow(config: Record<string, unknown> = {}, hass = makeHass()) {
    const mounted = await mount(config, hass);
    FakeResize.last!.resize(300, 0);
    await settle(mounted.card);
    return mounted;
  }

  it('puts all but the caption and the steps in a menu on a narrow card', async () => {
    const { card, $, $$ } = await narrow({ live_camera: 'camera.yard' });
    expect(card.hasAttribute('compact')).toBe(true);
    expect($$('.now > *').map((element) => element.className)).toEqual([
      'caption',
      'icon prev',
      'icon next',
      'icon more',
      'menu filters-menu more-menu inline',
    ]);
    expect($('ha-card > .ranges')).toBeNull();
    expect($('ha-card > .kinds')).toBeNull();
    expect($('ha-card > .status')).toBeNull();
    expect($('.folded')).toBeNull();

    const menu = $('#more-menu')!;
    const all = (selector: string) => [...menu.querySelectorAll<HTMLElement>(selector)];
    // happy-dom has no popovers, so this is the menu that opens in the card.
    expect(menu.hidden).toBe(true);
    $('.more')!.click();
    await settle(card);
    expect(menu.hidden).toBe(false);
    expect($('.more')!.getAttribute('aria-expanded')).toBe('true');
    expect(all('.live-button').map(text)).toEqual(['Live']);
    expect(all('.auto').map(text)).toEqual(['Auto-advance']);
    expect(all('.chip.order').map(text)).toEqual(['Oldest first']);
    expect(all('.chip.range').map(text)).toEqual(['Last night', 'Last 12 h', 'Last 24 h']);
    expect(all('.chip.kind').length).toBe(4);
    expect(all('.cameras .camera').map(text)).toEqual(['Driveway', 'Yard']);
    expect(text(menu.querySelector('.status'))).toBe('Last night · 3 clips');
    const link = menu.querySelector<HTMLAnchorElement>('a.chip.download')!;
    expect(link.getAttribute('href')).toBe(playUrl(CLIPS[2]));

    link.dispatchEvent(new MouseEvent('click', { cancelable: true }));
    await settle(card);
    expect(menu.hidden).toBe(true);

    $('.more')!.click();
    await settle(card);
    all('.live-button')[0].click();
    await settle(card);
    expect(menu.hidden).toBe(true);
    expect($('video')!.hidden).toBe(true);
  });

  it('works the order and auto-advance from the menu', async () => {
    const { card, $, $$ } = await narrow({ start_with: 'oldest' });
    const menu = $('#more-menu')!;
    menu.querySelector<HTMLElement>('.chip.order')!.click();
    await settle(card);
    expect($$('.clip .meta').map(text)[0]).toMatch(/^02:00:00/);
    const advance = menu.querySelector<HTMLInputElement>('input[name=auto_advance]')!;
    advance.checked = false;
    advance.dispatchEvent(new Event('change'));
    const src = $('video')!.getAttribute('src');
    $('video')!.dispatchEvent(new Event('ended'));
    await settle(card);
    expect($('video')!.getAttribute('src')).toBe(src);
  });

  it('puts what the status line tells in place of the caption', async () => {
    const empty = await narrow({}, makeHass([]));
    expect(text(empty.$('.caption'))).toBe('No clips in this time span.');
    expect(empty.$('.caption')!.getAttribute('role')).toBe('status');
    const { $ } = await narrow();
    expect(text($('.caption'))).toBe('Driveway Sun 02:00:00 · 0:30 · Human');
    expect($('.caption')!.hasAttribute('role')).toBe(false);
  });

  it('keeps the full row on a card of 360 pixels', async () => {
    const { card, $ } = await mount();
    FakeResize.last!.resize(360, 0);
    await settle(card);
    expect(card.hasAttribute('compact')).toBe(false);
    expect($('.more')).toBeNull();
    expect($('.now .auto')).not.toBeNull();
  });
});

describe('filmstrip on a button', () => {
  const POPUP = { list_layout: 'popup' };
  const open = (list: HTMLElement) => list.classList.contains('open');

  it('opens over the player from its button, and closes when a clip is picked', async () => {
    const { card, root, $, $$ } = await mount(POPUP);
    const button = $('.strip-button')!;
    const list = $('ol')!;
    expect(card.hasAttribute('strip')).toBe(true);
    expect($('.player')!.hidden).toBe(false);
    expect(open(list)).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-controls')).toBe(list.id);

    button.click();
    await settle(card);
    expect(open(list)).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(root.activeElement).toBe($$('.clip')[2]);

    $$('.clip')[1].click();
    await settle(card);
    expect(open(list)).toBe(false);
    expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[1]));
    expect(root.activeElement).toBe(button);

    button.click();
    await settle(card);
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    await settle(card);
    expect(open(list)).toBe(false);
    button.click();
    await settle(card);
    button.click();
    await settle(card);
    expect(open(list)).toBe(false);
  });

  it('opens where the user left it, until the list or its order changes', async () => {
    const { card, $, $$ } = await mount({ ...POPUP, start_with: 'oldest' });
    const list = $('ol')!;
    const layout = strip(list);
    // Never opened: it follows the current clip, to open at it.
    $('.next')!.click();
    await settle(card);
    expect(list.scrollLeft).toBe(390);
    // As after a reveal in a hidden view, where the strip had no size.
    list.scrollLeft = 0;
    $('.strip-button')!.click();
    await settle(card);
    expect(list.scrollLeft).toBe(390);

    list.scrollLeft = 100;
    $$('.clip')[2].click();
    await settle(card);
    $('.prev')!.click();
    await settle(card);
    $('video')!.dispatchEvent(new Event('ended'));
    await settle(card);
    expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[2]));
    expect(list.scrollLeft).toBe(100);
    $('.strip-button')!.click();
    await settle(card);
    expect(list.scrollLeft).toBe(100);

    // Newest first, the current clip is item 1.
    $('.strip-button')!.click();
    await settle(card);
    $('ha-card > .kinds .chip.order')!.click();
    await settle(card);
    expect(list.scrollLeft).toBe(130);
    layout.mockRestore();
  });

  it('puts the focus on the current clip when in view, else on the first clip in view past the day label', async () => {
    const { card, root, $, $$ } = await mount({ ...POPUP, start_with: 'oldest' });
    const list = $('ol')!;
    const layout = strip(list);
    for (const day of $$('.day')) Object.defineProperty(day, 'offsetWidth', { value: 60 });
    $('.strip-button')!.click();
    await settle(card);
    // The current clip, item 1, just after the day label.
    expect(list.scrollLeft).toBe(70);
    expect(root.activeElement).toBe($$('.clip')[0]);
    // The current clip is half under the day label, and the last clip runs past the end.
    list.scrollLeft = 125;
    $('.strip-button')!.click();
    await settle(card);
    $('.strip-button')!.click();
    await settle(card);
    expect(root.activeElement).toBe($$('.clip')[1]);
    // Now the current clip runs past the end.
    $('.strip-button')!.click();
    await settle(card);
    $('.next')!.click();
    await settle(card);
    list.scrollLeft = 50;
    $('.strip-button')!.click();
    await settle(card);
    expect(root.activeElement).toBe($$('.clip')[0]);
    layout.mockRestore();
  });

  it('closes when the layout changes', async () => {
    const { card, $ } = await mount(POPUP);
    $('.strip-button')!.click();
    await settle(card);
    card.setConfig({ type: 'custom:securityspy-events-card', list_layout: 'filmstrip' });
    await settle(card);
    expect($('.strip-button')).toBeNull();
    card.setConfig({ type: 'custom:securityspy-events-card', ...POPUP });
    await settle(card);
    expect(open($('ol')!)).toBe(false);
  });
});

describe('follow motion', () => {
  const sensor = (id: string, value: string, secondsAgo = 0) => ({
    entity_id: id,
    state: value,
    last_changed: new Date(Date.now() - secondsAgo * 1000).toISOString(),
    attributes: { device_class: 'motion' },
  });

  // Each sensor is off, from the given number of seconds ago.
  function motionHass({ driveway = 3600, yard = 3600 } = {}) {
    const hass = makeHass();
    Object.assign(hass.entities, {
      'camera.driveway': { entity_id: 'camera.driveway', platform: 'securityspy', device_id: 'd1' },
      'camera.yard': { entity_id: 'camera.yard', platform: 'securityspy', device_id: 'd2' },
      'binary_sensor.driveway_motion': {
        entity_id: 'binary_sensor.driveway_motion',
        platform: 'securityspy',
        device_id: 'd1',
      },
      'binary_sensor.yard_motion': { entity_id: 'binary_sensor.yard_motion', platform: 'securityspy', device_id: 'd2' },
    });
    Object.assign(hass.states, {
      'binary_sensor.driveway_motion': sensor('binary_sensor.driveway_motion', 'off', driveway),
      'binary_sensor.yard_motion': sensor('binary_sensor.yard_motion', 'off', yard),
    });
    return hass;
  }
  // Home Assistant gives the card a new hass object, with new states, at each change.
  function motion(
    card: SecuritySpyEventsCard,
    hass: FakeHass,
    camera: string,
    value: string,
    secondsAgo = 0,
  ): FakeHass {
    const id = `binary_sensor.${camera}_motion`;
    const next = { ...hass, states: { ...hass.states, [id]: sensor(id, value, secondsAgo) } };
    card.hass = next as unknown as HomeAssistant;
    return next;
  }
  const lastLive = (create: ReturnType<typeof fakeHelpers>) => create.mock.calls.at(-1)![0].entity;

  it('changes the live view to the camera that detects motion', async () => {
    const create = fakeHelpers();
    const hass = motionHass();
    const { card, $ } = await mount({ start_with: 'live', follow_motion: true }, hass);
    expect(lastLive(create)).toBe('camera.driveway');
    let next = motion(card, hass, 'yard', 'on');
    await settle(card);
    expect(lastLive(create)).toBe('camera.yard');
    expect(text($('.caption'))).toBe('Yard Live');
    // It stays on the last camera after the motion ends.
    next = motion(card, next, 'yard', 'off');
    await settle(card);
    expect(create).toHaveBeenCalledTimes(2);
    motion(card, next, 'driveway', 'on');
    await settle(card);
    expect(lastLive(create)).toBe('camera.driveway');
  });

  it('does not stop a clip, and opens the last camera from the Live button', async () => {
    const create = fakeHelpers();
    const hass = motionHass();
    const { card, $ } = await mount({ follow_motion: true }, hass);
    expect($('.live-button')).not.toBeNull();
    motion(card, hass, 'yard', 'on');
    await settle(card);
    expect(create).not.toHaveBeenCalled();
    expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[2]));
    $('.live-button')!.click();
    await settle(card);
    expect(lastLive(create)).toBe('camera.yard');
  });

  it('leaves out the cameras that the filter hides, and does nothing when it is off', async () => {
    const create = fakeHelpers();
    const hass = motionHass();
    const { card, $$ } = await mount({ start_with: 'live', follow_motion: true }, hass);
    const yard = $$<HTMLInputElement>('#camera-menu input')[1];
    yard.checked = false;
    yard.dispatchEvent(new Event('change'));
    motion(card, hass, 'yard', 'on');
    await settle(card);
    expect(create).toHaveBeenCalledTimes(1);

    const off = await mount({ start_with: 'live' }, motionHass());
    const calls = create.mock.calls.length;
    motion(off.card, off.hass, 'yard', 'on');
    await settle(off.card);
    expect(create.mock.calls.length).toBe(calls);
  });

  describe('with a timeout', () => {
    const LIVE = { start_with: 'live', follow_motion: true, follow_motion_timeout: 60 };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-12-23T18:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
      delete (document as { visibilityState?: string }).visibilityState;
    });

    async function wait(card: SecuritySpyEventsCard, seconds: number) {
      await vi.advanceTimersByTimeAsync(seconds * 1000);
      await settle(card);
    }

    function showPage(state: 'visible' | 'hidden') {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    }

    it('opens on a camera that detected motion in the timeout, also after a view switch', async () => {
      const create = fakeHelpers();
      await mount(LIVE, motionHass({ yard: 30 }));
      expect(lastLive(create)).toBe('camera.yard');
      // A sensor that stayed on for an hour, as no end came, does not count.
      const stuck = motionHass();
      Object.assign(stuck.states, { 'binary_sensor.yard_motion': sensor('binary_sensor.yard_motion', 'on', 3600) });
      await mount(LIVE, stuck);
      expect(lastLive(create)).toBe('camera.driveway');

      const { card, hass } = await mount(LIVE, motionHass({ yard: 60 }));
      expect(lastLive(create)).toBe('camera.driveway');
      // Out of the page, the card gets no states: it takes the motion from the states when it comes back.
      card.remove();
      motion(card, hass, 'yard', 'off', 5);
      document.body.append(card);
      await settle(card);
      expect(lastLive(create)).toBe('camera.yard');
    });

    it('goes back to the live view camera when the camera has no motion for the timeout', async () => {
      const create = fakeHelpers();
      const { card, hass, $ } = await mount(LIVE, motionHass());
      let next = motion(card, hass, 'yard', 'on');
      await settle(card);
      expect(lastLive(create)).toBe('camera.yard');
      await wait(card, 50);
      // The end of the motion starts the time again.
      next = motion(card, next, 'yard', 'off');
      await wait(card, 59);
      expect(lastLive(create)).toBe('camera.yard');
      expect(create).toHaveBeenCalledTimes(2);
      await wait(card, 1);
      expect(lastLive(create)).toBe('camera.driveway');
      expect(text($('.caption'))).toBe('Driveway Live');
      // A sensor that stays on, as no end comes, also lets go after the timeout.
      next = motion(card, next, 'yard', 'on');
      await wait(card, 59);
      expect(lastLive(create)).toBe('camera.yard');
      await wait(card, 1);
      expect(lastLive(create)).toBe('camera.driveway');
      expect(create).toHaveBeenCalledTimes(5);
      // Motion on another camera that ended before does not bring it back.
      motion(card, next, 'driveway', 'off', 10);
      await settle(card);
      expect(create).toHaveBeenCalledTimes(5);
    });

    it.each([180, -180])('follows for the timeout on a browser whose clock is %i s off', async (off) => {
      const create = fakeHelpers();
      const { card, hass } = await mount(LIVE, motionHass());
      // The first new states after the card opens are taken in full: use them up.
      let next = motion(card, hass, 'driveway', 'off', 3600);
      // The states have the times of Home Assistant.
      next = motion(card, next, 'yard', 'on', off);
      await wait(card, 30);
      expect(lastLive(create)).toBe('camera.yard');
      motion(card, next, 'yard', 'off', off);
      await wait(card, 59);
      expect(lastLive(create)).toBe('camera.yard');
      await wait(card, 1);
      expect(lastLive(create)).toBe('camera.driveway');
    });

    // The entity and camera_view of the newest live card.
    const lastView = (create: ReturnType<typeof fakeHelpers>) => {
      const config = create.mock.calls.at(-1)![0];
      return [config.entity, config.camera_view];
    };

    it('shows a camera with no motion as camera_view says, and one with motion as a stream', async () => {
      const create = fakeHelpers();
      const { card, hass } = await mount({ ...LIVE, camera_view: 'auto' }, motionHass());
      expect(lastView(create)).toEqual(['camera.driveway', 'auto']);
      const next = motion(card, hass, 'yard', 'on');
      await settle(card);
      expect(lastView(create)).toEqual(['camera.yard', 'live']);
      await wait(card, 60);
      expect(lastView(create)).toEqual(['camera.driveway', 'auto']);
      // Motion on the live view camera itself changes its image to the stream.
      motion(card, next, 'driveway', 'on');
      await settle(card);
      expect(lastView(create)).toEqual(['camera.driveway', 'live']);
      await wait(card, 60);
      expect(lastView(create)).toEqual(['camera.driveway', 'auto']);
      expect(create).toHaveBeenCalledTimes(5);
    });

    it('takes camera_view without follow_motion, and from the edit tab', async () => {
      const create = fakeHelpers();
      const { card, hass } = await mount({ start_with: 'live' }, motionHass());
      expect(lastView(create)).toEqual(['camera.driveway', 'live']);
      card.setConfig({ type: 'custom:securityspy-events-card', start_with: 'live', camera_view: 'auto' });
      await settle(card);
      expect(lastView(create)).toEqual(['camera.driveway', 'auto']);
      motion(card, hass, 'yard', 'on');
      await settle(card);
      expect(lastView(create)).toEqual(['camera.driveway', 'auto']);
      expect(create).toHaveBeenCalledTimes(2);
    });

    it('goes back without stopping a clip', async () => {
      const create = fakeHelpers();
      const { card, hass, $ } = await mount({ ...LIVE, start_with: 'newest' }, motionHass());
      motion(card, motion(card, hass, 'yard', 'on'), 'yard', 'off');
      await wait(card, 60);
      expect(create).not.toHaveBeenCalled();
      expect($('video')!.getAttribute('src')).toBe(playUrl(CLIPS[2]));
      $('.live-button')!.click();
      await settle(card);
      expect(lastLive(create)).toBe('camera.driveway');
    });

    it('takes the motion from the new states when the page shows again', async () => {
      const create = fakeHelpers();
      const { card, hass } = await mount(LIVE, motionHass());
      // The first new states after the card opens are taken in full: use them up.
      const next = motion(card, hass, 'driveway', 'off', 3600);
      await settle(card);
      showPage('hidden');
      await wait(card, 300);
      // Home Assistant closed the connection while the page was hidden: the states are old
      // until the new ones come.
      showPage('visible');
      await settle(card);
      expect(lastLive(create)).toBe('camera.driveway');
      motion(card, next, 'yard', 'off', 10);
      await settle(card);
      expect(lastLive(create)).toBe('camera.yard');
    });

    it('stops following when the option goes off, and leaves no timer when the card goes', async () => {
      const create = fakeHelpers();
      const { card, hass } = await mount(LIVE, motionHass());
      motion(card, motion(card, hass, 'yard', 'on'), 'yard', 'off');
      await settle(card);
      expect(lastLive(create)).toBe('camera.yard');
      card.setConfig({ type: 'custom:securityspy-events-card', ...LIVE, follow_motion: false });
      await settle(card);
      expect(lastLive(create)).toBe('camera.driveway');

      const other = await mount(LIVE, motionHass());
      motion(other.card, motion(other.card, other.hass, 'yard', 'on'), 'yard', 'off');
      await settle(other.card);
      card.remove();
      other.card.remove();
      expect(vi.getTimerCount()).toBe(0);
      // A card out of the page that still gets states starts no timer.
      motion(other.card, motion(other.card, other.hass, 'yard', 'on'), 'yard', 'off');
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
