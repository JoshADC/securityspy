// SecuritySpy events card: a list of the motion clips of all cameras, merged by
// time, with a player that steps through them and a live view.
import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { property, query, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';

import { EDITOR_TAG } from './editor';
import {
  KIND_LABELS,
  ORDER_LABELS,
  RANGE_LABELS,
  cameraChoices,
  cameraLabel,
  defaultConfig,
  describe,
  errorText,
  filterSummary,
  followUntil,
  hasFixedHeight,
  isDay,
  isStrip,
  localeOptions,
  motionSensors,
  orderClips,
  pickView,
  rangeFor,
  rangeIsLive,
  recentMotionCamera,
  startIndex,
  stepFromTime,
  stepIndex,
  triggeredCamera,
  validateConfig,
  visibleClips,
  zonedParts,
} from './logic';
import {
  KINDS,
  RANGES,
  type Camera,
  type CameraView,
  type CardConfig,
  type Clip,
  type HomeAssistant,
  type Kind,
  type Layout,
  type LovelaceCard,
  type Order,
  type StartWith,
} from './types';

const TAG = 'securityspy-events-card';
const PATHS = {
  prev: 'M15.41,16.58L10.83,12L15.41,7.41L14,6L8,12L14,18L15.41,16.58Z',
  next: 'M8.59,16.58L13.17,12L8.59,7.41L10,6L16,12L10,18L8.59,16.58Z',
  refresh:
    'M17.65,6.35C16.2,4.9 14.21,4 12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20C15.73,20 18.84,17.45 19.73,14H17.65C16.83,16.33 14.61,18 12,18A6,6 0 0,1 6,12A6,6 0 0,1 12,6C13.66,6 15.14,6.69 16.22,7.78L13,11H20V4L17.65,6.35Z',
  download: 'M5,20H19V18H5M19,9H15V3H9V9H5L12,16L19,9Z',
  order: 'M9,3L5,7H8V14H10V7H13M16,17V10H14V17H11L15,21L19,17H16Z',
  strip:
    'M18,9H16V7H18M18,13H16V11H18M18,17H16V15H18M8,9H6V7H8M8,13H6V11H8M8,17H6V15H8M18,3V5H16V3H8V5H6V3H4V21H6V19H8V21H16V19H18V21H20V3H18Z',
  more: 'M12,16A2,2 0 0,1 14,18A2,2 0 0,1 12,20A2,2 0 0,1 10,18A2,2 0 0,1 12,16M12,10A2,2 0 0,1 14,12A2,2 0 0,1 12,14A2,2 0 0,1 10,12A2,2 0 0,1 12,10M12,4A2,2 0 0,1 14,6A2,2 0 0,1 12,8A2,2 0 0,1 10,6A2,2 0 0,1 12,4Z',
};
const icon = (path: string) => html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d=${path}></path></svg>`;
// Without popovers (Safari before 17), the camera menu opens in the card.
const POPOVER = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;

// Servers close the files of several cameras at about the same time: list the clips once.
export const LIVE_DELAY_MS = 2000;
/** How long to wait for the integration to add its commands, as after a restart of Home Assistant. */
export const RETRY_MS = 10_000;

type Mode = 'none' | 'clip' | 'live';
/** What to open when the next list arrives: a start mode, or the clip that was open. */
type Pending = StartWith | 'current' | null;

const sameList = (a?: readonly string[], b?: readonly string[]) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((value, index) => value === b[index]));

export class SecuritySpyEventsCard extends LitElement {
  @state() private _config?: CardConfig;
  @state() private _clips: Clip[] = [];
  @state() private _visible: Clip[] = [];
  @state() private _range = 'night';
  @state() private _kinds: ReadonlySet<Kind> = new Set(KINDS);
  @state() private _order: Order = 'oldest_first';
  /** Camera entity IDs that the camera menu hides. */
  @state() private _hidden: ReadonlySet<string> = new Set();
  @state() private _currentId: string | null = null;
  /** The start of the current clip: its place, for when a filter takes it out of the list. */
  private _currentStart?: string;
  @state() private _mode: Mode = 'none';
  /** Shown in place of the clip count: loading, or why the list failed. */
  @state() private _message = '';
  @state() private _playError = '';
  @state() private _autoAdvance = true;
  @state() private _download?: { url: string; name: string };
  @state() private _menuOpen = false;
  @state() private _filtersOpen = false;
  @state() private _moreOpen = false;
  @state() private _stripOpen = false;
  /** Set by Home Assistant: "grid" in a sections view, "panel" in a panel view. */
  @property({ attribute: false }) layout?: string;
  @query('video') private _video?: HTMLVideoElement;
  @query('ol') private _list?: HTMLOListElement;

  private _hass?: HomeAssistant;
  private _connected = false;
  private _pending: Pending = null;
  private _liveCard?: LovelaceCard;
  private _liveCamera?: string;
  private _liveView?: CameraView;
  /** Thumbnail path to the promise of its object URL, and the URLs that are in. */
  private _thumbs = new Map<string, Promise<string>>();
  private _thumbUrls = new Map<string, string>();
  private _observer?: IntersectionObserver;
  private _observeAll = false;
  private _reveal = false;
  private _loadToken = 0;
  private _playToken = 0;
  /** A load that shows "Loading…" and then the current clip has not finished. */
  private _loud = false;
  /** The first clip row in view and its offset, kept while a quiet load changes the list. */
  private _anchor?: { key: string; offset: number };
  /** Auto-advance stopped at the end of the list: a clip that comes after it plays. */
  private _waiting = false;
  private _unsubscribe?: Promise<(() => Promise<void>) | undefined>;
  private _subscribeTimer?: ReturnType<typeof setTimeout>;
  private _liveTimer?: ReturnType<typeof setTimeout>;
  private _cameraMemo?: { key: unknown[]; cameras: Camera[] };
  /** The card's height is set from outside, so its parts share it. */
  private _fixed = false;
  private _layout: Layout = 'below';
  private _compact = false;
  /** The popup strip keeps where the user left it; a new list or layout starts again at the current clip. */
  private _keepStrip = false;
  private _motionCamera?: string;
  private _motionMemo?: { key: unknown[]; sensors: Map<string, string> };
  private _motionTimer?: ReturnType<typeof setTimeout>;
  private _motionUntil?: number;
  /** How far this browser's clock is ahead of the times in the states, from the last motion that the card saw start. */
  private _clockAhead = 0;
  /** The states when the card opened: the next states can be newer, after a reconnection. */
  private _openStates?: HomeAssistant['states'];
  private _size?: { width: number; height: number };
  private _resize?: ResizeObserver;

  static getConfigElement(): HTMLElement {
    return document.createElement(EDITOR_TAG);
  }

  static getStubConfig(): Omit<CardConfig, 'type'> {
    return defaultConfig();
  }

  setConfig(config: unknown): void {
    const next = validateConfig(config);
    const old = this._config;
    this._config = next;
    if (!old || old.range !== next.range) this._range = next.range;
    if (!old || old.order !== next.order) this._order = next.order;
    if (!old || !sameList(old.kinds, next.kinds)) this._kinds = new Set(next.kinds);
    if (!old || old.auto_advance !== next.auto_advance) this._autoAdvance = next.auto_advance;
    if (!next.camera_select || !sameList(old?.entities, next.entities)) this._hidden = new Set();
    // The editor calls this at every key press: fetch again only for a change of the list.
    const refetch =
      !old ||
      old.range !== next.range ||
      old.night_start !== next.night_start ||
      old.night_end !== next.night_end ||
      !sameList(old.entities, next.entities);
    const restart =
      !old ||
      old.start_with !== next.start_with ||
      old.live_camera !== next.live_camera ||
      old.camera_view !== next.camera_view;
    const motion =
      !old || old.follow_motion !== next.follow_motion || old.follow_motion_timeout !== next.follow_motion_timeout;
    if (restart) {
      this._closePlayer();
      this._pending = next.start_with;
    }
    this._refilter();
    if (!this._connected) {
      if (this.isConnected && this._hass) this._start();
    } else {
      if (refetch || restart) this._load();
      if (motion) this._openMotion();
    }
  }

  set hass(hass: HomeAssistant) {
    const old = this._hass;
    this._hass = hass;
    if (this._liveCard) this._liveCard.hass = hass;
    // A new hass comes at every state change in Home Assistant: draw again only
    // for what the card shows from it.
    if (
      !old ||
      old.locale !== hass.locale ||
      old.language !== hass.language ||
      old.config?.time_zone !== hass.config?.time_zone ||
      old.entities !== hass.entities
    ) {
      this.requestUpdate('hass', old);
    }
    if (!old && this.isConnected) this._start();
    this._followMotion(old, hass);
  }

  get hass(): HomeAssistant | undefined {
    return this._hass;
  }

  getCardSize(): number {
    return 10;
  }

  getGridOptions() {
    // Below this, a fixed height leaves no room for a player and one row of controls.
    return { columns: 12, min_columns: 6, rows: 'auto', min_rows: this._config?.title ? 5 : 4 };
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (this._hass) this._start();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (!this._connected) return;
    this._connected = false;
    this.removeEventListener('keydown', this._onKey);
    document.removeEventListener('visibilitychange', this._onPageShown);
    clearTimeout(this._motionTimer);
    this._motionTimer = undefined;
    this._motionUntil = undefined;
    this._openStates = undefined;
    this._observer?.disconnect();
    this._observer = undefined;
    this._loadToken++;
    this._loud = false;
    clearTimeout(this._liveTimer);
    this._liveTimer = undefined;
    clearTimeout(this._subscribeTimer);
    this._hass?.connection?.removeEventListener('ready', this._onReady);
    this._unsubscribe?.then((unsubscribe) => unsubscribe?.().catch(() => {}));
    this._unsubscribe = undefined;
    this._resize?.disconnect();
    // After a view switch, open again what was open: the clip, paused, or the live view.
    if (this._pending === null) this._pending = this._mode === 'clip' ? 'current' : this._mode;
    this._closePlayer();
    this._liveCard = undefined;
    this._liveCamera = undefined;
    this._liveView = undefined;
    this._releaseThumbs(new Set());
  }

  private _start(): void {
    if (this._connected || !this._config) return;
    this._connected = true;
    this.addEventListener('keydown', this._onKey);
    document.addEventListener('visibilitychange', this._onPageShown);
    this._openMotion();
    if (typeof ResizeObserver !== 'undefined') {
      this._resize ??= new ResizeObserver(this._onResize);
      this._resize.observe(this);
    }
    this._load();
    this._subscribe();
    this._hass?.connection?.addEventListener('ready', this._onReady);
  }

  private _onResize = (entries: ResizeObserverEntry[]): void => {
    const box = entries[entries.length - 1]?.contentRect;
    if (!box) return;
    this._size = { width: box.width, height: box.height };
    if (this._relayout()) this.requestUpdate();
  };

  /** Choose the layout, and return whether it changed. */
  private _relayout(): boolean {
    const config = this._config;
    if (!config) return false;
    const fixed = hasFixedHeight(this.layout, config);
    const { layout, compact } = pickView(config.list_layout, this._size, fixed, !!config.title);
    const changed = fixed !== this._fixed || layout !== this._layout || compact !== this._compact;
    if (layout !== this._layout) {
      // The current clip can be out of view in the new layout.
      this._reveal = true;
      this._keepStrip = false;
      this._stripOpen = false;
    }
    this._fixed = fixed;
    this._layout = layout;
    this._compact = compact;
    this.toggleAttribute('fixed', fixed);
    this.toggleAttribute('compact', compact);
    this.toggleAttribute('strip', isStrip(layout));
    if (this.getAttribute('list-layout') !== layout) this.setAttribute('list-layout', layout);
    return changed;
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    this._relayout();
  }

  /** Listen for closed clips. After a gap in listening (catchUp), also get the clips that closed in it. */
  private _subscribe(catchUp = false): void {
    const connection = this._hass?.connection;
    if (!connection) return;
    clearTimeout(this._subscribeTimer);
    const subscription = connection
      .subscribeMessage<{ entity_id: string | null }>(
        (event) => this._onClipClosed(event),
        { type: 'securityspy/clips/subscribe' },
        // The connection subscribes again only once, which is lost when Home Assistant
        // is back before the integration. See _onReady.
        { resubscribe: false },
      )
      .then(
        (unsubscribe) => {
          if (catchUp && this._unsubscribe === subscription) this._load({ quiet: true });
          return unsubscribe;
        },
        () => {
          if (this._unsubscribe === subscription) {
            this._subscribeTimer = setTimeout(() => this._subscribe(true), RETRY_MS);
          }
          return undefined;
        },
      );
    this._unsubscribe = subscription;
  }

  // The old subscription went with its connection. Do not end it: its ID can be in use for
  // another one on the new connection.
  private _onReady = (): void => this._subscribe(true);

  private _onClipClosed({ entity_id }: { entity_id: string | null }): void {
    const config = this._config;
    const hass = this._hass;
    if (!config || !hass || !this._connected) return;
    if (config.entities && !(entity_id && config.entities.includes(entity_id))) return;
    if (!rangeIsLive(this._range, Date.now(), hass.config.time_zone, config)) return;
    clearTimeout(this._liveTimer);
    this._liveTimer = setTimeout(() => {
      this._liveTimer = undefined;
      this._load({ quiet: true });
    }, LIVE_DELAY_MS);
  }

  /** A quiet load, for new clips, keeps the list where it is; one that replaces a loud load does its work. */
  private async _load({ quiet = false } = {}): Promise<void> {
    const hass = this._hass;
    const config = this._config;
    if (!hass || !config) return;
    // The live view needs no clips, and must open when a server cannot list them.
    if (this._pending === 'live') this._showLive();
    const token = ++this._loadToken;
    const span = rangeFor(this._range, Date.now(), hass.config.time_zone, config);
    if (!quiet) {
      this._loud = true;
      this._message = 'Loading…';
    }
    try {
      const result = await hass.callWS<{ clips: Clip[] }>({
        type: 'securityspy/clips',
        ...span,
        ...(config.entities ? { entity_ids: config.entities } : {}),
      });
      if (token !== this._loadToken) return;
      const loud = this._loud;
      this._loud = false;
      if (!loud) this._keepScroll();
      this._clips = result.clips;
      this._message = '';
      if (loud) {
        this._reveal = true;
        this._keepStrip = false;
      }
      this._refilter();
      this._applyPending();
      if (!loud) this._playOn();
    } catch (err) {
      if (token !== this._loadToken) return;
      this._loud = false;
      this._message = `Could not list the clips: ${errorText(err)}`;
    }
  }

  /** The list scrolls down, and the filmstrip along. */
  private _along() {
    return isStrip(this._layout)
      ? ({ scroll: 'scrollLeft', start: 'left', end: 'right', size: 'offsetWidth' } as const)
      : ({ scroll: 'scrollTop', start: 'top', end: 'bottom', size: 'offsetHeight' } as const);
  }

  // At the start of the list new clips there come into view; further on the rows in view stay put.
  private _keepScroll(): void {
    const list = this._list;
    const along = this._along();
    if (!list || list[along.scroll] <= 0) return;
    const start = list.getBoundingClientRect()[along.start];
    for (const row of list.querySelectorAll<HTMLElement>('li[data-key]')) {
      const rect = row.getBoundingClientRect();
      if (rect[along.end] > start) {
        this._anchor = { key: row.dataset.key!, offset: rect[along.start] - start };
        return;
      }
    }
  }

  private _playOn(): void {
    if (this._waiting && this._autoAdvance && this._mode === 'clip' && this._hasPlace()) this._step(1);
  }

  private _applyPending(): void {
    const pending = this._pending;
    this._pending = null;
    if (pending === 'live') {
      this._showLive();
      return;
    }
    const index =
      pending === 'current' ? this._index() : pending ? startIndex(pending, this._visible.length, this._order) : -1;
    if (index >= 0) this._play(index, { autoplay: false, reveal: true });
  }

  private _refilter(): void {
    this._visible = orderClips(visibleClips(this._clips, this._kinds, this._hidden), this._order);
    this._releaseThumbs(new Set(this._visible.map((clip) => clip.thumbnail)));
    this._observeAll = true;
  }

  private _cameras(): Camera[] {
    const key = [this._hass?.entities, this._config?.entities, this._clips];
    if (!this._cameraMemo || key.some((value, index) => value !== this._cameraMemo!.key[index])) {
      this._cameraMemo = { key, cameras: cameraChoices(this._hass!, this._config!.entities, this._clips) };
    }
    return this._cameraMemo.cameras;
  }

  private _liveCameraId(): string | undefined {
    const motion = this._config?.follow_motion ? this._motionCamera : undefined;
    return motion ?? this._config?.live_camera ?? this._cameras()[0]?.entity_id;
  }

  /** The motion sensor of each camera of the card, to its camera. */
  private _motionSensors(): Map<string, string> {
    const cameras = this._cameras();
    const key = [this._hass?.entities, cameras];
    if (!this._motionMemo || key.some((value, index) => value !== this._motionMemo!.key[index])) {
      this._motionMemo = {
        key,
        sensors: motionSensors(
          this._hass!,
          cameras.map((camera) => camera.entity_id),
        ),
      };
    }
    return this._motionMemo.sensors;
  }

  // The live view goes to the camera that detected motion last, and back after a time with no
  // motion on it. A clip that plays is not stopped: the Live button opens that camera.
  private _followMotion(old: HomeAssistant | undefined, hass: HomeAssistant): void {
    if (!this._config?.follow_motion || !this._connected || !old || old.states === hass.states) return;
    if (this._openStates) {
      this._openStates = undefined;
      this._seedMotion();
      return;
    }
    const sensors = this._motionSensors();
    const camera = triggeredCamera(old.states, hass.states, sensors, this._hidden);
    if (camera) {
      this._clockAhead = Date.now() - followUntil(hass.states, sensors, camera, 0);
      this._setMotionCamera(camera);
    }
    this._armMotionTimer();
  }

  // A card that opens, or comes back into view, did not see the motion before. While the
  // page is hidden, Home Assistant can close the connection: the states are then old until
  // the next ones come.
  private _openMotion(): void {
    if (!this._config?.follow_motion || !this._hass) {
      clearTimeout(this._motionTimer);
      this._motionTimer = undefined;
      this._motionUntil = undefined;
      this._openStates = undefined;
      this._setMotionCamera(undefined);
      return;
    }
    this._openStates = this._hass.states;
    this._seedMotion();
  }

  private _onPageShown = (): void => {
    if (document.visibilityState === 'visible' && this._connected) this._openMotion();
  };

  private _seedMotion(): void {
    const timeout = this._config!.follow_motion_timeout * 1000;
    const sensors = this._motionSensors();
    const now = Date.now() - this._clockAhead;
    this._setMotionCamera(recentMotionCamera(this._hass!.states, sensors, this._hidden, now, timeout));
    this._armMotionTimer();
  }

  private _armMotionTimer(): void {
    const camera = this._motionCamera;
    const timeout = this._config!.follow_motion_timeout * 1000 + this._clockAhead;
    const until = camera ? followUntil(this._hass!.states, this._motionSensors(), camera, timeout) : undefined;
    if (until === this._motionUntil) return;
    clearTimeout(this._motionTimer);
    this._motionTimer = undefined;
    this._motionUntil = until;
    if (until === undefined) return;
    this._motionTimer = setTimeout(
      () => {
        this._motionTimer = undefined;
        this._motionUntil = undefined;
        this._setMotionCamera(undefined);
      },
      Math.max(0, until - Date.now()),
    );
  }

  private _setMotionCamera(camera: string | undefined): void {
    if (camera === this._motionCamera) return;
    this._motionCamera = camera;
    if (this._mode === 'live' && this._connected) this._showLive();
  }

  private _index(): number {
    return this._visible.findIndex((clip) => clip.media_content_id === this._currentId);
  }

  /** Whether the current clip is in the list, or has a place in it. */
  private _hasPlace(): boolean {
    return this._index() >= 0 || this._currentStart !== undefined;
  }

  /** The index one step from the current clip, or from its place when a filter hides it; -1 past either end. */
  private _stepTo(delta: number): number {
    const index = this._index();
    return index < 0 && this._currentStart !== undefined
      ? stepFromTime(this._visible, this._currentStart, delta, this._order)
      : stepIndex(index, delta, this._visible.length);
  }

  private _step(delta: number): void {
    const index = this._stepTo(delta);
    if (index >= 0) this._play(index, { reveal: true });
  }

  // A clicked row is in view already, so only a step scrolls the list.
  private async _play(index: number, { autoplay = true, reveal = false } = {}): Promise<void> {
    const clip = this._visible[index];
    const hass = this._hass;
    if (!clip || !hass) return;
    const token = ++this._playToken;
    // What the user opens stays: a list that comes later does not open the clip to start with.
    this._pending = null;
    this._currentId = clip.media_content_id;
    this._currentStart = clip.start;
    this._mode = 'clip';
    this._waiting = false;
    this._download = undefined;
    this._playError = '';
    this._reveal = reveal;
    this._video?.pause();
    try {
      const { url } = await hass.callWS<{ url: string }>({
        type: 'media_source/resolve_media',
        media_content_id: clip.media_content_id,
      });
      if (token !== this._playToken) return;
      const src = hass.hassUrl ? hass.hassUrl(url) : url;
      this._download = { url: src, name: clip.file_name };
      await this.updateComplete;
      const video = this._video;
      if (!video || token !== this._playToken) return;
      video.src = src;
      // Without a recent click the browser can refuse to start; the controls stay.
      if (autoplay) await video.play().catch(() => {});
    } catch (err) {
      if (token === this._playToken) this._playError = `Could not play the clip: ${errorText(err)}`;
    }
  }

  private async _showLive(): Promise<void> {
    const camera = this._liveCameraId();
    if (!camera) return;
    // A camera that detected motion shows the stream; the others as the config says.
    const view = this._config!.follow_motion && this._motionCamera ? 'live' : this._config!.camera_view;
    const token = ++this._playToken;
    this._pending = null;
    this._unloadVideo();
    this._mode = 'live';
    this._waiting = false;
    this._download = undefined;
    this._playError = '';
    if (this._liveCard && this._liveCamera === camera && this._liveView === view) return;
    try {
      if (!window.loadCardHelpers) throw new Error('this frontend has no card helpers');
      const helpers = await window.loadCardHelpers();
      if (token !== this._playToken) return;
      // HA's own card, so the stream works as on any camera card. With the
      // "grid" layout and a number of rows it fills a fixed player, with black
      // bars, in place of keeping the camera's aspect ratio (see updated()).
      const card = helpers.createCardElement({
        type: 'picture-entity',
        entity: camera,
        camera_view: view,
        show_name: false,
        show_state: false,
        fit_mode: 'contain',
        grid_options: { rows: 1 },
        tap_action: { action: 'none' },
        hold_action: { action: 'none' },
      });
      card.hass = this._hass;
      card.layout = this._fixed ? 'grid' : undefined;
      this._liveCard = card;
      this._liveCamera = camera;
      this._liveView = view;
      this.requestUpdate();
    } catch (err) {
      if (token === this._playToken) this._playError = `Could not open the live view: ${errorText(err)}`;
    }
  }

  private _closePlayer(): void {
    this._playToken++;
    this._unloadVideo();
    this._mode = 'none';
    this._waiting = false;
    this._download = undefined;
  }

  private _unloadVideo(): void {
    const video = this._video;
    if (!video) return;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  private _setRange(range: string): void {
    this._range = range;
    // In another time span, the buttons go to the ends of the list.
    this._currentStart = undefined;
    this._load();
  }

  private _toggleOrder(): void {
    this._order = this._order === 'oldest_first' ? 'newest_first' : 'oldest_first';
    this._waiting = false;
    this._refilter();
    this._reveal = true;
    this._keepStrip = false;
  }

  private _toggleKind(kind: Kind): void {
    const kinds = new Set(this._kinds);
    if (!kinds.delete(kind)) kinds.add(kind);
    this._kinds = kinds;
    this._refilter();
  }

  private _showCamera(id: string, shown: boolean): void {
    const hidden = new Set(this._hidden);
    if (shown) hidden.delete(id);
    else hidden.add(id);
    this._hidden = hidden;
    this._refilter();
  }

  private _showAllCameras(all: boolean): void {
    this._hidden = new Set(all ? [] : this._cameras().map((camera) => camera.entity_id));
    this._refilter();
  }

  private _onMenuButton(): void {
    // With popovers, the button's popovertarget opens and closes the menu.
    if (!POPOVER) this._menuOpen = !this._menuOpen;
  }

  private _onFiltersButton(): void {
    if (!POPOVER) this._filtersOpen = !this._filtersOpen;
  }

  private _onMoreButton(): void {
    if (!POPOVER) this._moreOpen = !this._moreOpen;
  }

  /** After an action in the menu of the compact row. */
  private _hideMore = (): void => {
    this._moreOpen = false;
    const menu = this.renderRoot.querySelector<HTMLElement>('#more-menu');
    if (POPOVER && menu?.matches(':popover-open')) menu.hidePopover();
  };

  private _toggleStrip = (): void => {
    if (this._stripOpen) {
      this._closeStrip();
      return;
    }
    this._stripOpen = true;
    // The first time, at the current clip; then where the user left it.
    if (!this._keepStrip) this._reveal = true;
    this._keepStrip = true;
    this.updateComplete.then(() => {
      const list = this._list;
      if (!list || !this._stripOpen) return;
      // The current clip, or the first one in view: not one under the day label at the start.
      const { left, right } = list.getBoundingClientRect();
      const start = left + (list.querySelector<HTMLElement>('.day')?.offsetWidth ?? 0);
      const clips = [...list.querySelectorAll<HTMLElement>('.clip')];
      const shown = clips.filter((clip) => {
        const rect = clip.getBoundingClientRect();
        return rect.left >= start - 1 && rect.right <= right + 1;
      });
      const target = shown.find((clip) => clip.getAttribute('aria-current') === 'true') ?? shown[0] ?? clips[0];
      target?.focus({ preventScroll: true });
    });
  };

  private _closeStrip(): void {
    if (!this._stripOpen) return;
    this._stripOpen = false;
    // A hidden strip cannot keep the focus.
    const focused = this.shadowRoot?.activeElement;
    if (focused && this._list?.contains(focused)) {
      this.renderRoot.querySelector<HTMLElement>('.strip-button')?.focus();
    }
  }

  private _pick(index: number): void {
    if (this._layout === 'popup') this._closeStrip();
    this._play(index);
  }

  // A popover is fixed in the top layer, so it goes under its button by hand.
  private _placeMenu(event: Event & { newState?: string }): void {
    const menu = event.currentTarget as HTMLElement;
    const button = this.renderRoot.querySelector(`[popovertarget="${menu.id}"]`);
    if (event.newState !== 'open' || !button) return;
    const rect = button.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    // Under the button, or over it when that has more room for the list.
    if (below >= Math.min(menu.scrollHeight, 240) || below >= above) {
      Object.assign(menu.style, { top: `${rect.bottom + 4}px`, bottom: 'auto', maxHeight: `${below}px` });
    } else {
      const bottom = window.innerHeight - rect.top + 4;
      Object.assign(menu.style, { top: 'auto', bottom: `${bottom}px`, maxHeight: `${above}px` });
    }
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  }

  private _onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this._stripOpen) {
      event.preventDefault();
      this._closeStrip();
      return;
    }
    const origin = event.composedPath()[0] as HTMLElement | undefined;
    // Leave the keys to the fields and to the player's own seek keys.
    if (origin?.tagName === 'INPUT' || origin?.tagName === 'VIDEO') return;
    // With a modifier they are the browser's, as Alt+Left for the page before.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      this._step(event.key === 'ArrowRight' ? 1 : -1);
    }
  };

  private _onEnded = (): void => {
    if (!this._hasPlace()) return;
    const next = this._stepTo(1);
    this._waiting = next < 0;
    if (this._autoAdvance && next >= 0) this._step(1);
  };

  // A mouse wheel moves the filmstrip along; at its ends, the page scrolls.
  private _onWheel = (event: WheelEvent): void => {
    const list = this._list;
    if (!isStrip(this._layout) || !list || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    // deltaMode 1 is lines and 2 pages.
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientWidth : 1;
    const delta = event.deltaY * unit;
    const end = list.scrollWidth - list.clientWidth - 1;
    if ((delta < 0 && list.scrollLeft <= 0) || (delta > 0 && list.scrollLeft >= end)) return;
    event.preventDefault();
    list.scrollLeft += delta;
  };

  private _onVideoError = (): void => {
    const video = this._video;
    if (!video?.getAttribute('src')) return;
    // 2 is MEDIA_ERR_NETWORK: the video broke off, so the browser is not the cause.
    this._playError = video.error?.code === 2 ? 'The connection broke off.' : 'This browser could not play the clip.';
  };

  private _onVisible = (entries: IntersectionObserverEntry[]): void => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const image = entry.target as HTMLImageElement;
      this._observer?.unobserve(image);
      if (image.dataset.src) this._thumb(image.dataset.src);
    }
  };

  private _thumb(path: string): void {
    if (this._thumbs.has(path) || !this._hass) return;
    // The preview needs the user's login, so it cannot be a plain <img src>.
    const promise = this._hass
      .fetchWithAuth(path)
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error(String(response.status)))))
      .then((blob) => URL.createObjectURL(blob));
    this._thumbs.set(path, promise);
    promise.then(
      (url) => {
        if (this._thumbs.get(path) !== promise) return;
        this._thumbUrls.set(path, url);
        this.requestUpdate();
      },
      () => {
        if (this._thumbs.get(path) === promise) this._thumbs.delete(path);
      },
    );
  }

  private _releaseThumbs(keep: ReadonlySet<string>): void {
    for (const [path, promise] of this._thumbs) {
      if (keep.has(path)) continue;
      this._thumbs.delete(path);
      this._thumbUrls.delete(path);
      promise.then(
        (url) => URL.revokeObjectURL(url),
        () => {},
      );
    }
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    const list = this._list;
    if (this._connected && list && !this._observer) {
      this._observer = new IntersectionObserver(this._onVisible, { root: list, rootMargin: '300px' });
      this._observeAll = true;
    }
    if (this._observeAll && this._observer && list) {
      this._observeAll = false;
      this._observer.disconnect();
      for (const image of list.querySelectorAll<HTMLImageElement>('img[data-src]')) {
        if (!this._thumbUrls.has(image.dataset.src!)) this._observer.observe(image);
      }
    }
    if (this._liveCard) this._liveCard.layout = this._fixed ? 'grid' : undefined;
    const anchor = this._anchor;
    this._anchor = undefined;
    const row =
      anchor &&
      list &&
      [...list.querySelectorAll<HTMLElement>('li[data-key]')].find((li) => li.dataset.key === anchor.key);
    if (anchor && list && row) {
      const { scroll, start } = this._along();
      list[scroll] += row.getBoundingClientRect()[start] - list.getBoundingClientRect()[start] - anchor.offset;
    }
    if (this._reveal) {
      this._reveal = false;
      this._revealCurrent();
    }
  }

  // Put the current clip at the start of the list, after the day heading, with
  // the next ones after it: on a phone the list runs past the screen, so "just
  // in view" can be off screen. Scroll the list only; scrollIntoView would also
  // move the dashboard at every auto-advance.
  private _revealCurrent(): void {
    const list = this._list;
    const row = list?.querySelector<HTMLElement>('.clip[aria-current="true"]');
    if (!list || (this._layout === 'popup' && !this._stripOpen && this._keepStrip)) return;
    const { scroll, start, size } = this._along();
    if (!row) {
      list[scroll] = 0;
      return;
    }
    const header = list.querySelector<HTMLElement>('.day')?.[size] ?? 0;
    list[scroll] += row.getBoundingClientRect()[start] - list.getBoundingClientRect()[start] - header;
  }

  protected render() {
    const config = this._config;
    const hass = this._hass;
    if (!config || !hass) return nothing;
    const { language, hour12, timeZone } = localeOptions(
      hass.locale ?? { language: hass.language },
      hass.config.time_zone,
    );
    const time = new Intl.DateTimeFormat(language, {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12,
      timeZone,
    });
    const day = new Intl.DateTimeFormat(language, { weekday: 'short', month: 'short', day: 'numeric', timeZone });
    const when = new Intl.DateTimeFormat(language, {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12,
      timeZone,
    });
    const current = this._index();
    const count = this._visible.length;
    const canLive =
      (config.start_with === 'live' || !!config.live_camera || config.follow_motion) && !!this._liveCameraId();
    const status =
      this._message ||
      this._playError ||
      (count
        ? `${count} clip${count === 1 ? '' : 's'}`
        : this._clips.length
          ? 'No clips match the filters.'
          : 'No clips in this time span.');
    // The compact row has no status line: what needs telling takes the place of the caption.
    const notice = this._compact ? this._message || this._playError || (count ? '' : status) : '';
    const popup = this._layout === 'popup';
    return html`<ha-card>
      ${config.title ? html`<div class="title">${config.title}</div>` : nothing}
      <div class="player" ?hidden=${this._mode === 'none' && this._layout === 'below'}>
        <video
          ?controls=${this._mode === 'clip'}
          .muted=${config.muted}
          playsinline
          preload="metadata"
          ?hidden=${this._mode === 'live'}
          @ended=${this._onEnded}
          @play=${() => (this._waiting = false)}
          @error=${this._onVideoError}
        ></video>
        ${this._mode === 'live' && this._liveCard ? html`<div class="live">${this._liveCard}</div>` : nothing}
      </div>
      <div class="now">
        ${this._caption(when, notice)}
        <button
          class="icon prev"
          aria-label="Previous clip"
          ?disabled=${this._stepTo(-1) < 0}
          @click=${() => this._step(-1)}
        >
          ${icon(PATHS.prev)}
        </button>
        <button class="icon next" aria-label="Next clip" ?disabled=${this._stepTo(1) < 0} @click=${() => this._step(1)}>
          ${icon(PATHS.next)}
        </button>
        ${
          popup
            ? html`<button
                class="icon strip-button"
                aria-label="Clips"
                title="Clips"
                aria-controls="clips"
                aria-expanded=${String(this._stripOpen)}
                @click=${this._toggleStrip}
              >
                ${icon(PATHS.strip)}
              </button>`
            : nothing
        }
        ${
          this._compact
            ? this._moreMenu(hass, config, language, status, canLive)
            : html`${this._downloadLink(false)} ${canLive ? this._liveButton() : nothing} ${this._autoToggle(false)}`
        }
      </div>
      ${
        this._compact
          ? nothing
          : this._fixed
            ? this._foldedFilters(hass, config, language, status)
            : html`${this._rangeBar(hass)}${this._kindBar(config, false)}
                <div class="status" role="status">${status}</div>`
      }
      <ol id="clips" aria-label="Clips" class=${popup && this._stripOpen ? 'open' : ''} @wheel=${this._onWheel}>
        ${this._rows(time, day, current)}
      </ol>
    </ha-card>`;
  }

  private _downloadLink(inMenu: boolean) {
    if (this._mode !== 'clip' || !this._download) return nothing;
    return html`<a
      class=${inMenu ? 'chip download' : 'icon download'}
      href=${this._download.url}
      download=${this._download.name}
      aria-label="Download clip"
      title="Download clip"
      @click=${this._hideMore}
      >${icon(PATHS.download)}${inMenu ? html`<span>Download</span>` : nothing}</a
    >`;
  }

  private _liveButton() {
    return html`<button
      class="chip live-button"
      aria-pressed=${String(this._mode === 'live')}
      @click=${() => {
        this._hideMore();
        this._showLive();
      }}
    >
      Live
    </button>`;
  }

  /** Under 560 px a fixed card has room for "Auto" only; the menu has room for the full label. */
  private _autoToggle(inMenu: boolean) {
    return html`<label class="auto">
      <input
        type="checkbox"
        name="auto_advance"
        aria-label="Auto-advance"
        .checked=${this._autoAdvance}
        @change=${(event: Event) => (this._autoAdvance = (event.target as HTMLInputElement).checked)}
      />
      ${
        inMenu
          ? html`<span>Auto-advance</span>`
          : html`<span class="long">Auto-advance</span><span class="short" aria-hidden="true">Auto</span>`
      }
    </label>`;
  }

  /** The compact row's menu: the actions of the current clip, and the filters. */
  private _moreMenu(
    hass: HomeAssistant,
    config: CardConfig,
    language: string | undefined,
    status: string,
    canLive: boolean,
  ) {
    const line = this._filterLine(config, language, status);
    return html`<button
        class="icon more"
        aria-label="More"
        title="More"
        popovertarget=${POPOVER ? 'more-menu' : nothing}
        aria-expanded=${POPOVER ? nothing : String(this._moreOpen)}
        @click=${this._onMoreButton}
      >
        ${icon(PATHS.more)}
      </button>
      <div
        id="more-menu"
        class=${POPOVER ? 'menu filters-menu more-menu' : 'menu filters-menu more-menu inline'}
        popover=${POPOVER ? 'auto' : nothing}
        ?hidden=${!POPOVER && !this._moreOpen}
        @beforetoggle=${this._placeMenu}
        @toggle=${this._placeMenu}
      >
        <div class="bar actions">
          ${canLive ? this._liveButton() : nothing} ${this._downloadLink(true)} ${this._autoToggle(true)}
          <span class="gap"></span>
          <button class="chip order" title="Reverse the order" @click=${this._toggleOrder}>
            ${icon(PATHS.order)} ${ORDER_LABELS[this._order]}
          </button>
        </div>
        <div class="status" title=${line}>${line}</div>
        ${this._rangeBar(hass)} ${this._kindBar(config, true)}
      </div>`;
  }

  private _rangeBar(hass: HomeAssistant) {
    return html`<div class="bar ranges">
      ${RANGES.map(
        (range) =>
          html`<button
            class="chip range"
            aria-pressed=${String(this._range === range)}
            @click=${() => this._setRange(range)}
          >
            ${RANGE_LABELS[range]}
          </button>`,
      )}
      <input
        type="date"
        name="day"
        aria-label="Day"
        class=${isDay(this._range) ? 'on' : ''}
        max=${zonedParts(Date.now(), hass.config.time_zone).date}
        .value=${isDay(this._range) ? this._range : ''}
        @change=${(event: Event) => {
          const value = (event.target as HTMLInputElement).value;
          if (value) this._setRange(value);
        }}
      />
      <span class="gap"></span>
      <button class="icon refresh" aria-label="Refresh" @click=${() => this._load()}>${icon(PATHS.refresh)}</button>
    </div>`;
  }

  /** In the filters menu the order has its own button, and the cameras are a list of their own. */
  private _kindBar(config: CardConfig, inMenu: boolean) {
    return html`<div class="bar kinds">
        ${KINDS.map(
          (kind) =>
            html`<button
              class="chip kind"
              aria-pressed=${String(this._kinds.has(kind))}
              @click=${() => this._toggleKind(kind)}
            >
              ${KIND_LABELS[kind]}
            </button>`,
        )}
        ${
          inMenu
            ? nothing
            : html`<span class="gap"></span>
                <button class="chip order" title="Reverse the order" @click=${this._toggleOrder}>
                  ${icon(PATHS.order)} ${ORDER_LABELS[this._order]}
                </button>
                ${config.camera_select ? this._cameraMenu() : nothing}`
        }
      </div>
      ${inMenu && config.camera_select ? this._cameraList() : nothing}`;
  }

  // With a fixed height, the filters fold into a menu to leave room for the player and the list.
  private _filterLine(config: CardConfig, language: string | undefined, status: string): string {
    const cameras = config.camera_select ? this._cameras() : [];
    const shown = cameras.filter((camera) => !this._hidden.has(camera.entity_id)).length;
    return `${filterSummary(this._range, language, this._kinds.size, shown, cameras.length)} · ${status}`;
  }

  private _foldedFilters(hass: HomeAssistant, config: CardConfig, language: string | undefined, status: string) {
    const line = this._filterLine(config, language, status);
    return html`<div class="bar folded">
      <button
        class="chip filters"
        popovertarget=${POPOVER ? 'filter-menu' : nothing}
        aria-expanded=${POPOVER ? nothing : String(this._filtersOpen)}
        @click=${this._onFiltersButton}
      >
        Filters ▾
      </button>
      <span class="status" role="status" title=${line}>${line}</span>
      <button
        class="icon order"
        aria-label="Reverse the order"
        title=${`${ORDER_LABELS[this._order]}: reverse the order`}
        @click=${this._toggleOrder}
      >
        ${icon(PATHS.order)}
      </button>
      <div
        id="filter-menu"
        class=${POPOVER ? 'menu filters-menu' : 'menu filters-menu inline'}
        popover=${POPOVER ? 'auto' : nothing}
        ?hidden=${!POPOVER && !this._filtersOpen}
        @beforetoggle=${this._placeMenu}
        @toggle=${this._placeMenu}
      >
        ${this._rangeBar(hass)} ${this._kindBar(config, true)}
      </div>
    </div>`;
  }

  private _caption(when: Intl.DateTimeFormat, notice: string) {
    if (notice) {
      return html`<div class="caption notice" role="status" title=${notice}><span class="meta">${notice}</span></div>`;
    }
    const liveCamera = this._liveCameraId();
    if (this._mode === 'live' && liveCamera) {
      const name = this._hass?.states[liveCamera]?.attributes.friendly_name ?? liveCamera;
      return html`<div class="caption"><span class="cam">${name}</span> <span class="meta">Live</span></div>`;
    }
    const clip = this._clips.find((item) => item.media_content_id === this._currentId);
    if (!clip) return html`<div class="caption"><span class="cam">Select a clip</span></div>`;
    const meta = describe(clip, when.format(new Date(clip.start)));
    // With a fixed height the caption is one line, and can be cut short.
    return html`<div class="caption" title=${`${clip.camera} ${meta}`}>
      <span class="cam">${clip.camera}</span>
      <span class="meta">${meta}</span>
    </div>`;
  }

  private _cameraMenu() {
    const cameras = this._cameras();
    if (cameras.length < 2) return nothing;
    const shown = cameras.filter((camera) => !this._hidden.has(camera.entity_id)).length;
    return html`<button
        class="chip cams"
        popovertarget=${POPOVER ? 'camera-menu' : nothing}
        aria-expanded=${POPOVER ? nothing : String(this._menuOpen)}
        @click=${this._onMenuButton}
      >
        ${cameraLabel(shown, cameras.length)} ▾
      </button>
      <div
        id="camera-menu"
        class=${POPOVER ? 'menu' : 'menu inline'}
        popover=${POPOVER ? 'auto' : nothing}
        ?hidden=${!POPOVER && !this._menuOpen}
        @beforetoggle=${this._placeMenu}
        @toggle=${this._placeMenu}
      >
        ${this._cameraChecks(cameras)}
      </div>`;
  }

  /** The cameras in the filters menu, which cannot hold a second menu. */
  private _cameraList() {
    const cameras = this._cameras();
    if (cameras.length < 2) return nothing;
    return html`<div class="cameras">${this._cameraChecks(cameras)}</div>`;
  }

  private _cameraChecks(cameras: Camera[]) {
    return html`<div class="menu-actions">
        <button class="chip all" @click=${() => this._showAllCameras(true)}>All</button>
        <button class="chip none" @click=${() => this._showAllCameras(false)}>None</button>
      </div>
      ${cameras.map(
        (camera) =>
          html`<label class="camera">
            <input
              type="checkbox"
              name="camera"
              .value=${camera.entity_id}
              .checked=${!this._hidden.has(camera.entity_id)}
              @change=${(event: Event) => this._showCamera(camera.entity_id, (event.target as HTMLInputElement).checked)}
            />
            ${camera.name}
          </label>`,
      )}`;
  }

  private _rows(time: Intl.DateTimeFormat, day: Intl.DateTimeFormat, current: number) {
    const rows: { key: string; label: string; clip?: Clip; index: number }[] = [];
    let lastDay = '';
    this._visible.forEach((clip, index) => {
      const start = new Date(clip.start);
      const label = day.format(start);
      if (label !== lastDay) {
        rows.push({ key: `day ${label}`, label, index: -1 });
        lastDay = label;
      }
      rows.push({ key: clip.media_content_id, label: describe(clip, time.format(start)), clip, index });
    });
    return repeat(
      rows,
      (row) => row.key,
      ({ label, clip, index }) =>
        clip
          ? html`<li data-key=${clip.media_content_id}>
              <button
                class="clip"
                aria-current=${String(index === current)}
                title=${isStrip(this._layout) ? `${clip.camera} · ${label}` : nothing}
                @click=${() => this._pick(index)}
              >
                <img alt="" data-src=${clip.thumbnail} src=${this._thumbUrls.get(clip.thumbnail) ?? nothing} />
                <span class="text"><span class="cam">${clip.camera}</span><span class="meta">${label}</span></span>
              </button>
            </li>`
          : html`<li class="day">${label}</li>`,
    );
  }

  static styles = css`
    :host {
      display: block;
      height: 100%;
    }
    ha-card {
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      container-type: inline-size;
    }
    [hidden] {
      display: none !important;
    }
    .title {
      padding: 12px 16px 0;
      font-size: 1.2em;
    }
    video {
      display: block;
      width: 100%;
      max-height: 55vh;
      aspect-ratio: auto 16 / 9;
      background: #000;
    }
    .live {
      --ha-card-border-width: 0;
      --ha-card-border-radius: 0;
      --ha-card-box-shadow: none;
    }
    .now {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      flex-wrap: wrap;
    }
    .caption {
      flex: 1 1 12em;
      min-width: 0;
    }
    .cam {
      font-weight: 500;
    }
    .meta,
    .status {
      color: var(--secondary-text-color);
    }
    button {
      font: inherit;
      color: inherit;
      cursor: pointer;
    }
    .icon {
      display: inline-flex;
      background: none;
      border: none;
      padding: 6px;
      border-radius: 50%;
      color: inherit;
    }
    .icon:hover {
      background: var(--secondary-background-color);
    }
    .icon:disabled {
      opacity: 0.4;
      cursor: default;
      background: none;
    }
    svg {
      width: 24px;
      height: 24px;
      fill: currentColor;
    }
    .auto {
      display: flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 4px 12px 8px;
      align-items: center;
      border-top: 1px solid var(--divider-color);
    }
    .chip {
      border: 1px solid var(--divider-color);
      background: none;
      border-radius: 16px;
      padding: 4px 12px;
    }
    .chip.order {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .chip svg {
      width: 18px;
      height: 18px;
    }
    .chip[aria-pressed='true'] {
      background: var(--primary-color);
      border-color: var(--primary-color);
      color: var(--text-primary-color, #fff);
    }
    input[type='date'] {
      font: inherit;
      color: inherit;
      background: none;
      border: 1px solid var(--divider-color);
      border-radius: 16px;
      padding: 3px 10px;
    }
    input.on {
      border-color: var(--primary-color);
    }
    .gap {
      flex: 1 1 0;
    }
    .menu {
      position: fixed;
      inset: auto;
      margin: 0;
      padding: 8px;
      min-width: 12em;
      max-width: calc(100vw - 16px);
      max-height: 60vh;
      overflow-y: auto;
      box-sizing: border-box;
      border: 1px solid var(--divider-color);
      border-radius: 8px;
      background: var(--card-background-color, var(--ha-card-background, #fff));
      color: var(--primary-text-color);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
    }
    .menu.inline {
      position: static;
      flex: 1 0 100%;
      box-shadow: none;
    }
    .menu-actions {
      display: flex;
      gap: 6px;
      padding-bottom: 6px;
    }
    .camera {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 2px;
      white-space: nowrap;
    }
    .status {
      padding: 0 16px 8px;
    }
    ol {
      list-style: none;
      margin: 0;
      padding: 0 4px 8px;
      overflow-y: auto;
      flex: 1 1 auto;
      min-height: 0;
      max-height: 60vh;
      /* The card keeps the rows in view itself (_keepScroll), in every browser. */
      overflow-anchor: none;
    }
    .day {
      position: sticky;
      top: 0;
      z-index: 1;
      padding: 6px 8px;
      font-weight: 500;
      background: var(--card-background-color, var(--ha-card-background));
    }
    .clip {
      display: flex;
      gap: 12px;
      align-items: center;
      width: 100%;
      text-align: left;
      background: none;
      border: none;
      border-left: 3px solid transparent;
      padding: 4px 8px;
      border-radius: 4px;
    }
    .clip:hover {
      background: var(--secondary-background-color);
    }
    .clip[aria-current='true'] {
      border-left-color: var(--primary-color);
      background: var(--secondary-background-color);
    }
    .clip img {
      flex: 0 0 clamp(120px, 40%, 220px);
      width: clamp(120px, 40%, 220px);
      aspect-ratio: auto 16 / 9;
      object-fit: contain;
      background: var(--secondary-background-color);
      border-radius: 4px;
    }
    .text {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    /* Room for two columns of a 220 px thumbnail with its text. */
    @container (min-width: 860px) {
      :host([list-layout='below']) ol {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        column-gap: 8px;
        align-content: start;
      }
      :host([list-layout='below']) .day {
        grid-column: 1 / -1;
      }
      :host([list-layout='below']) .clip {
        height: 100%;
      }
      :host([list-layout='below']) .clip img {
        flex-basis: 220px;
        width: 220px;
      }
    }

    /* A fixed height: the parts share it, and the player gives way first, with
       black bars, as Home Assistant's picture cards do. */
    :host([fixed]) ha-card {
      container-type: size;
    }
    :host(:not([list-layout='below'])) .player,
    :host([fixed]) .player {
      min-height: 0;
      background: #000;
    }
    :host([fixed]) video {
      height: 100%;
      max-height: none;
      object-fit: contain;
    }
    :host([fixed]) .live,
    :host([fixed]) .live > * {
      display: block;
      height: 100%;
    }
    :host([fixed][list-layout='below']) .player {
      flex: 0 1 calc(100cqw * 9 / 16);
    }
    :host([fixed][list-layout='below']) ol {
      flex: 1 1 0;
      min-height: 120px;
      max-height: none;
    }
    :host([fixed][list-layout='filmstrip']) .player {
      flex: 1 1 0;
    }
    :host([fixed]) .now {
      flex-wrap: nowrap;
    }
    /* One row; a menu that cannot be a popover goes under it. */
    :host([compact]) .now {
      flex-wrap: wrap;
    }
    :host([fixed]) .caption,
    :host([compact]) .caption {
      flex: 1 1 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .auto .short {
      display: none;
    }
    @container (max-width: 559px) {
      :host([fixed]) .auto .long {
        display: none;
      }
      :host([fixed]) .auto .short {
        display: inline;
      }
    }
    .folded {
      flex-wrap: nowrap;
    }
    .folded .status {
      flex: 1 1 0;
      min-width: 0;
      padding: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chip.filters {
      flex: none;
      white-space: nowrap;
    }
    .filters-menu {
      width: min(28em, calc(100vw - 16px));
    }
    .filters-menu.inline {
      width: auto;
    }
    .filters-menu .bar {
      padding: 0 0 8px;
      border-top: none;
    }
    .cameras {
      border-top: 1px solid var(--divider-color);
      padding-top: 8px;
    }
    .more-menu .status {
      padding: 0 0 8px;
    }
    .chip.download {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      text-decoration: none;
      color: inherit;
    }

    /* The list beside the player. Each part has its own row, as a part can be hidden. */
    :host([list-layout='beside']) ha-card {
      display: grid;
      grid-template-columns: minmax(0, 1fr) clamp(240px, 34%, 380px);
      grid-template-rows: repeat(6, auto);
    }
    :host([fixed][list-layout='beside']) ha-card {
      grid-template-rows: auto minmax(0, 1fr) repeat(4, auto);
    }
    :host([list-layout='beside']) .title {
      grid-area: 1 / 1 / 2 / -1;
    }
    :host([list-layout='beside']) .player {
      grid-area: 2 / 1;
    }
    :host([list-layout='beside']) .now {
      grid-area: 3 / 1;
    }
    :host([list-layout='beside']) ha-card > .ranges,
    :host([list-layout='beside']) ha-card > .folded {
      grid-area: 4 / 1;
    }
    :host([list-layout='beside']) ha-card > .kinds {
      grid-area: 5 / 1;
    }
    :host([list-layout='beside']) ha-card > .status {
      grid-area: 6 / 1;
    }
    :host([list-layout='beside']) ol {
      grid-area: 2 / 2 / -1 / 3;
      max-height: none;
      border-left: 1px solid var(--divider-color);
    }
    /* Without a fixed height the player's column sets the height, and the list scrolls in it. */
    :host([list-layout='beside']:not([fixed])) ol {
      contain: size;
    }
    :host([list-layout='beside']) .clip img {
      flex-basis: clamp(96px, 45%, 160px);
      width: clamp(96px, 45%, 160px);
    }

    /* The filmstrips: one row of clips that scrolls along. */
    :host([strip]) ol {
      display: flex;
      gap: 4px;
      flex: 0 0 auto;
      max-height: none;
      overflow-x: auto;
      overflow-y: hidden;
      /* No left padding: a sticky label stops at the padding edge, and clips would show to its left. */
      padding: 4px 8px 4px 0;
      border-top: 1px solid var(--divider-color);
    }
    :host([strip]) li {
      flex: none;
    }
    :host([strip]) .day {
      position: sticky;
      top: auto;
      left: 0;
      display: flex;
      align-items: center;
      width: 4.5em;
      padding: 0 4px 0 8px;
      border-right: 1px solid var(--divider-color);
      text-align: center;
      font-size: 0.85em;
    }
    :host([strip]) .clip {
      flex-direction: column;
      align-items: stretch;
      gap: 2px;
      width: 128px;
      padding: 4px;
      border-left: none;
      border-bottom: 3px solid transparent;
    }
    :host([strip]) .clip[aria-current='true'] {
      border-bottom-color: var(--primary-color);
    }
    :host([strip]) .clip img {
      flex: none;
      width: 100%;
    }
    :host([strip]) .text {
      font-size: 0.8em;
    }
    :host([strip]) .text > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* The filmstrip on a button opens over the bottom of the player. Each part has its own row. */
    :host([list-layout='popup']) ha-card {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: repeat(6, auto);
    }
    :host([fixed][list-layout='popup']) ha-card {
      grid-template-rows: auto minmax(0, 1fr) repeat(4, auto);
    }
    :host([list-layout='popup']) .title {
      grid-area: 1 / 1;
    }
    :host([list-layout='popup']) .player {
      grid-area: 2 / 1;
    }
    :host([list-layout='popup']) .now {
      grid-area: 3 / 1;
    }
    :host([list-layout='popup']) ha-card > .ranges,
    :host([list-layout='popup']) ha-card > .folded {
      grid-area: 4 / 1;
    }
    :host([list-layout='popup']) ha-card > .kinds {
      grid-area: 5 / 1;
    }
    :host([list-layout='popup']) ha-card > .status {
      grid-area: 6 / 1;
    }
    :host([list-layout='popup']) ol {
      grid-area: 2 / 1;
      align-self: end;
      z-index: 2;
      max-height: 100%;
      box-sizing: border-box;
      border-top: none;
      background: var(--card-background-color, var(--ha-card-background, #fff));
      box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.3);
      /* Hidden, not removed, so that it keeps its scroll position. */
      visibility: hidden;
    }
    :host([list-layout='popup']) ol.open {
      visibility: visible;
    }
  `;
}

if (!customElements.get(TAG)) {
  customElements.define(TAG, SecuritySpyEventsCard);
  window.customCards = window.customCards ?? [];
  window.customCards.push({
    type: TAG,
    name: 'SecuritySpy events (experimental)',
    description: 'Step through and play the motion clips of all SecuritySpy cameras, or watch one live.',
  });
}
