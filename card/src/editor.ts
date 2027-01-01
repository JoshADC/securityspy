// The card's edit tab. Its own element, not a getConfigForm schema: HA's form
// shows a missing key as empty (a missing kinds list as no kinds at all), so a
// card written in YAML with few keys looked wrong there. This shows each
// field's effective value and writes only the fields that change.
import { LitElement, css, html, nothing } from 'lit';
import { property, state } from 'lit/decorators.js';

import {
  CAMERA_VIEW_LABELS,
  KIND_LABELS,
  LIST_LAYOUT_LABELS,
  ORDER_LABELS,
  RANGE_LABELS,
  START_LABELS,
  validateConfig,
} from './logic';
import { CAMERA_VIEWS, KINDS, LIST_LAYOUTS, ORDERS, RANGES, START_MODES, type HomeAssistant } from './types';

export const EDITOR_TAG = 'securityspy-events-card-editor';

interface Field {
  name: string;
  selector: Record<string, unknown>;
}

const CAMERA = { filter: { domain: 'camera', integration: 'securityspy' } };
const options = (values: readonly string[], labels: Record<string, string>) =>
  values.map((value) => ({ value, label: labels[value] }));
const field = (name: string, selector: Record<string, unknown>): Field => ({ name, selector });

/** The fields in order; a nested list is one row. */
export const FIELDS: (Field | Field[])[] = [
  field('title', { text: {} }),
  field('entities', { entity: { ...CAMERA, multiple: true } }),
  field('camera_select', { boolean: {} }),
  field('range', { select: { mode: 'dropdown', options: options(RANGES, RANGE_LABELS) } }),
  [field('night_start', { time: { no_second: true } }), field('night_end', { time: { no_second: true } })],
  field('kinds', { select: { multiple: true, mode: 'list', options: options(KINDS, KIND_LABELS) } }),
  field('order', { select: { mode: 'dropdown', options: options(ORDERS, ORDER_LABELS) } }),
  field('list_layout', { select: { mode: 'dropdown', options: options(LIST_LAYOUTS, LIST_LAYOUT_LABELS) } }),
  field('start_with', { select: { mode: 'dropdown', options: options(START_MODES, START_LABELS) } }),
  field('live_camera', { entity: CAMERA }),
  field('camera_view', { select: { mode: 'dropdown', options: options(CAMERA_VIEWS, CAMERA_VIEW_LABELS) } }),
  field('follow_motion', { boolean: {} }),
  field('follow_motion_timeout', { number: { min: 1, max: 3600, mode: 'box', unit_of_measurement: 's' } }),
  field('auto_advance', { boolean: {} }),
  field('muted', { boolean: {} }),
];

export const LABELS: Record<string, string> = {
  title: 'Title',
  entities: 'Cameras',
  camera_select: 'Let users change the cameras',
  range: 'Time span',
  night_start: 'Night starts',
  night_end: 'Night ends',
  kinds: 'Event types to show',
  order: 'Order of the list',
  list_layout: 'Layout',
  start_with: 'Open the player with',
  live_camera: 'Live view camera',
  camera_view: 'Live view shows',
  follow_motion: 'Live view follows motion',
  follow_motion_timeout: 'Go back after',
  auto_advance: 'Auto-advance',
  muted: 'Play clips without sound',
};

export const HELPERS: Record<string, string> = {
  entities: 'Leave empty for all SecuritySpy cameras.',
  camera_select: 'Shows a camera menu on the card.',
  order: 'Next and auto-advance go down the list. The button on the card reverses it.',
  list_layout:
    'Automatic puts the list under the player. When you set the height of the card, it uses the layout that gives the larger player. On a small card, the filmstrip opens from a button.',
  start_with: 'A clip opens paused: it plays when you start it.',
  live_camera: 'Leave empty for the first camera.',
  camera_view:
    'As the picture entity card. With "Live view follows motion" on, a camera that detected motion shows the live stream.',
  follow_motion: 'While the live view shows, it changes to the last camera that detected motion.',
  follow_motion_timeout:
    'Seconds with no motion before the live view goes back to the live view camera. When the card opens, it shows a camera that detected motion in this time.',
  auto_advance: 'Play the next clip when one ends.',
  muted: 'You can turn the sound on in the player. The live view has no sound.',
};

/** Load HA's ha-selector, a lazy chunk that the edit dialog does not always load first. */
async function loadSelector(): Promise<void> {
  if (customElements.get('ha-selector')) return;
  const helpers = await window.loadCardHelpers?.();
  if (customElements.get('ha-selector') || !helpers) return;
  // The entities card's editor imports it.
  const entities = helpers.createCardElement({ type: 'entities', entities: [] });
  await (entities.constructor as { getConfigElement?: () => Promise<unknown> }).getConfigElement?.();
}

export class SecuritySpyEventsCardEditor extends LitElement {
  @property({ attribute: false }) hass?: HomeAssistant;
  @state() private _config?: Record<string, unknown>;
  @state() private _ready = false;

  /** HA opens a config that this throws for in the YAML editor, with the error. */
  setConfig(config: Record<string, unknown>): void {
    validateConfig(config);
    this._config = config;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (!this._ready) loadSelector().finally(() => (this._ready = true));
  }

  private _changed(name: string, value: unknown): void {
    const config = { ...this._config };
    // Leave a cleared field out of the YAML, so it takes its default.
    const cleared = value === undefined || value === null || value === '';
    if (cleared || (name === 'entities' && Array.isArray(value) && !value.length)) delete config[name];
    else config[name] = value;
    this._config = config;
    this.dispatchEvent(new CustomEvent('config-changed', { detail: { config }, bubbles: true, composed: true }));
  }

  private _field(item: Field, shown: Record<string, unknown>) {
    return html`<ha-selector
      .hass=${this.hass}
      .selector=${item.selector}
      .value=${shown[item.name]}
      .label=${LABELS[item.name]}
      .helper=${HELPERS[item.name]}
      .required=${false}
      data-field=${item.name}
      @value-changed=${(event: CustomEvent) => this._changed(item.name, event.detail.value)}
    ></ha-selector>`;
  }

  protected render() {
    if (!this._config || !this.hass || !this._ready) return nothing;
    const shown = validateConfig(this._config) as unknown as Record<string, unknown>;
    return html`<div class="fields">
      ${FIELDS.map((item) =>
        Array.isArray(item)
          ? html`<div class="row">${item.map((one) => this._field(one, shown))}</div>`
          : this._field(item, shown),
      )}
    </div>`;
  }

  static styles = css`
    .fields {
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
  `;
}

if (!customElements.get(EDITOR_TAG)) customElements.define(EDITOR_TAG, SecuritySpyEventsCardEditor);
