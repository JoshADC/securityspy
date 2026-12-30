import { afterEach, expect, it, vi } from 'vitest';

import { EDITOR_TAG, FIELDS, HELPERS, LABELS, type SecuritySpyEventsCardEditor } from '../src/editor';
import { defaultConfig, validateConfig } from '../src/logic';
import '../src/securityspy-events-card';
import { KINDS, LIST_LAYOUTS, ORDERS, RANGES, START_MODES, type HomeAssistant } from '../src/types';

// Stands in for HA's ha-selector: keeps what the editor gives it. Defined before
// any test, so each test passes alone (Stryker runs them so); loading it is in
// editor-load.test.ts.
class FakeSelector extends HTMLElement {
  hass?: unknown;
  selector?: Record<string, unknown>;
  value?: unknown;
  label?: string;
  helper?: string;
  required?: boolean;
}

customElements.define('ha-selector', FakeSelector);

const HASS = { states: {}, language: 'en', config: { time_zone: 'UTC' } } as unknown as HomeAssistant;
const fields = FIELDS.flat();
const byName = Object.fromEntries(fields.map((field) => [field.name, field]));

afterEach(() => {
  document.body.replaceChildren();
  delete window.loadCardHelpers;
});

async function mount(
  config: Record<string, unknown>,
  parent: Node = document.body,
  hass: HomeAssistant | undefined = HASS,
) {
  const editor = document.createElement(EDITOR_TAG) as SecuritySpyEventsCardEditor;
  editor.hass = hass;
  editor.setConfig(config);
  parent.appendChild(editor);
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve));
    await editor.updateComplete;
  }
  const selectors = [...editor.shadowRoot!.querySelectorAll<FakeSelector>('ha-selector')];
  const shown = Object.fromEntries(selectors.map((s) => [s.dataset.field!, s]));
  const changes: Record<string, unknown>[] = [];
  editor.addEventListener('config-changed', (event) => changes.push((event as CustomEvent).detail.config));
  const change = async (name: string, value: unknown) => {
    shown[name].dispatchEvent(new CustomEvent('value-changed', { detail: { value } }));
    await editor.updateComplete;
  };
  return { editor, selectors, shown, changes, change };
}

it('is the editor of the card', () => {
  const card = customElements.get('securityspy-events-card') as unknown as { getConfigElement(): HTMLElement };
  expect(card.getConfigElement().localName).toBe(EDITOR_TAG);
});

it('has a labeled field for every option of the card', async () => {
  const options = [...Object.keys(defaultConfig()), 'title', 'entities', 'live_camera'].sort();
  expect(fields.map((field) => field.name).sort()).toEqual(options);
  const { selectors } = await mount({ type: 'x' });
  for (const selector of selectors) {
    expect(selector.label, selector.dataset.field).toBe(LABELS[selector.dataset.field!]);
    expect(selector.required).toBe(false);
    expect(selector.hass).toBe(HASS);
  }
});

it("shows a card with few keys at the card's own defaults", async () => {
  const { shown } = await mount({ type: 'x', title: 'Night' });
  const values = Object.fromEntries(Object.entries(shown).map(([name, s]) => [name, s.value]));
  expect(values).toStrictEqual({
    title: 'Night',
    entities: undefined,
    camera_select: true,
    range: 'night',
    night_start: '18:00:00',
    night_end: '08:00:00',
    kinds: [...KINDS],
    order: 'oldest_first',
    list_layout: 'auto',
    start_with: 'newest',
    live_camera: undefined,
    camera_view: 'live',
    follow_motion: false,
    follow_motion_timeout: 120,
    auto_advance: true,
    muted: false,
  });
});

it('writes only the field that changed', async () => {
  const { change, changes } = await mount({ type: 'x', title: 'Night', extra: 1 });
  await change('kinds', ['human']);
  expect(changes.at(-1)).toStrictEqual({ type: 'x', title: 'Night', extra: 1, kinds: ['human'] });
  await change('night_start', '19:30:00');
  expect(changes.at(-1)).toStrictEqual({
    type: 'x',
    title: 'Night',
    extra: 1,
    kinds: ['human'],
    night_start: '19:30:00',
  });
});

// toStrictEqual: toEqual would pass a key left in with the value undefined.
it.each([
  ['title', ''],
  ['title', undefined],
  ['live_camera', null],
  ['live_camera', ''],
  ['entities', []],
  ['entities', undefined],
])('leaves %s out when it is cleared to %j, so it takes its default', async (name, value) => {
  const { change, changes } = await mount({
    type: 'x',
    title: 'Night',
    entities: ['camera.a'],
    live_camera: 'camera.a',
  });
  await change(name, value);
  const expected: Record<string, unknown> = {
    type: 'x',
    title: 'Night',
    entities: ['camera.a'],
    live_camera: 'camera.a',
  };
  delete expected[name];
  expect(changes.at(-1)).toStrictEqual(expected);
});

it('shows the default of a field that was cleared', async () => {
  const { change, shown } = await mount({ type: 'x', entities: ['camera.a'], range: '12h' });
  await change('entities', []);
  await change('range', undefined);
  expect(shown.entities.value).toBeUndefined();
  expect(shown.range.value).toBe('night');
});

it('keeps an empty list of event types, which shows no events', async () => {
  const { change, changes } = await mount({ type: 'x' });
  await change('kinds', []);
  expect(changes.at(-1)).toStrictEqual({ type: 'x', kinds: [] });
});

it('sends its changes out of the shadow root of the dialog', async () => {
  const dialog = document.createElement('div');
  document.body.append(dialog);
  const root = dialog.attachShadow({ mode: 'open' });
  const seen: unknown[] = [];
  document.body.addEventListener('config-changed', (event) => seen.push((event as CustomEvent).detail.config));
  const { change } = await mount({ type: 'x' }, root);
  await change('title', 'Night');
  expect(seen).toStrictEqual([{ type: 'x', title: 'Night' }]);
});

it('draws nothing until it has hass', async () => {
  const editor = document.createElement(EDITOR_TAG) as SecuritySpyEventsCardEditor;
  editor.setConfig({ type: 'x' });
  document.body.append(editor);
  await new Promise((resolve) => setTimeout(resolve));
  await editor.updateComplete;
  expect(editor.shadowRoot!.querySelectorAll('ha-selector').length).toBe(0);
  editor.hass = HASS;
  await editor.updateComplete;
  expect(editor.shadowRoot!.querySelectorAll('ha-selector').length).toBe(fields.length);
});

it('sends a config it cannot show to the YAML editor', () => {
  const editor = document.createElement(EDITOR_TAG) as SecuritySpyEventsCardEditor;
  expect(() => editor.setConfig({ type: 'x', range: 'week' })).toThrow('range');
  expect(() => editor.setConfig({ type: 'x', ...defaultConfig() })).not.toThrow();
});

it('offers exactly the values the card takes', () => {
  const values = (name: string) =>
    (byName[name].selector as { select: { options: { value: string }[] } }).select.options.map(
      (option) => option.value,
    );
  expect(values('range')).toEqual([...RANGES]);
  expect(values('kinds')).toEqual([...KINDS]);
  expect(values('order')).toEqual([...ORDERS]);
  expect(values('list_layout')).toEqual([...LIST_LAYOUTS]);
  expect(values('start_with')).toEqual([...START_MODES]);
  for (const name of ['range', 'kinds', 'order', 'list_layout', 'start_with']) {
    for (const value of values(name)) {
      const config = { [name]: name === 'kinds' ? [value] : value };
      expect(() => validateConfig(config), `${name}: ${value}`).not.toThrow();
    }
  }
});

it('picks only SecuritySpy cameras', () => {
  for (const name of ['entities', 'live_camera']) {
    const selector = byName[name].selector as { entity: { filter: unknown; multiple?: boolean } };
    expect(selector.entity.filter, name).toEqual({ domain: 'camera', integration: 'securityspy' });
    expect(selector.entity.multiple ?? false, name).toBe(name === 'entities');
  }
});

it('puts the night times on one row', async () => {
  const { editor } = await mount({ type: 'x' });
  const row = editor.shadowRoot!.querySelector('.row')!;
  expect([...row.children].map((s) => (s as HTMLElement).dataset.field)).toEqual(['night_start', 'night_end']);
});

it('has the selector that writes the type each option takes', () => {
  const kind = (name: string) => Object.keys(byName[name].selector)[0];
  expect(Object.fromEntries(fields.map((field) => [field.name, kind(field.name)]))).toEqual({
    title: 'text',
    entities: 'entity',
    camera_select: 'boolean',
    range: 'select',
    night_start: 'time',
    night_end: 'time',
    kinds: 'select',
    order: 'select',
    list_layout: 'select',
    start_with: 'select',
    live_camera: 'entity',
    camera_view: 'select',
    follow_motion: 'boolean',
    follow_motion_timeout: 'number',
    auto_advance: 'boolean',
    muted: 'boolean',
  });
  // A single select would write one kind as a string, which the card refuses.
  expect(byName.kinds.selector).toMatchObject({ select: { multiple: true, mode: 'list' } });
  for (const name of ['range', 'order', 'list_layout', 'start_with', 'camera_view']) {
    const select = (byName[name].selector as { select: { multiple?: boolean; mode?: string } }).select;
    expect(select.multiple, name).toBeUndefined();
    expect(select.mode, name).toBe('dropdown');
  }
  for (const name of ['night_start', 'night_end']) expect(byName[name].selector).toEqual({ time: { no_second: true } });
  // The card refuses 0, so the box starts at 1.
  expect(byName.follow_motion_timeout.selector).toMatchObject({ number: { min: 1, mode: 'box' } });
});

it('labels each field, each in its own words', () => {
  const labels = fields.map((field) => LABELS[field.name]);
  expect(labels.every((label) => label.length > 2)).toBe(true);
  expect(new Set(labels).size).toBe(labels.length);
  expect(Object.keys(HELPERS).sort()).toEqual([
    'auto_advance',
    'camera_select',
    'camera_view',
    'entities',
    'follow_motion',
    'follow_motion_timeout',
    'list_layout',
    'live_camera',
    'muted',
    'order',
    'start_with',
  ]);
  for (const [name, helper] of Object.entries(HELPERS)) {
    expect(byName[name], name).toBeDefined();
    expect(helper.length, name).toBeGreaterThan(10);
  }
});

it('does not load the card helpers when ha-selector is there', async () => {
  const loadCardHelpers = vi.fn();
  window.loadCardHelpers = loadCardHelpers;
  const { selectors } = await mount({ type: 'x' });
  expect(loadCardHelpers).not.toHaveBeenCalled();
  expect(selectors.length).toBe(fields.length);
});
