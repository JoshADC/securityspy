// The parts of Home Assistant's frontend objects that the card uses.

export interface HassEntity {
  entity_id: string;
  state: string;
  /** ISO time of the last change of state, not of an attribute. */
  last_changed: string;
  attributes: { friendly_name?: string; [key: string]: unknown };
}

export interface EntityRegistryEntry {
  entity_id: string;
  platform?: string;
  device_id?: string | null;
}

export interface FrontendLocale {
  language: string;
  time_format?: string;
  time_zone?: string;
}

export interface HomeAssistant {
  states: Record<string, HassEntity>;
  entities?: Record<string, EntityRegistryEntry>;
  locale?: FrontendLocale;
  language: string;
  config: { time_zone: string };
  callWS<T>(message: Record<string, unknown>): Promise<T>;
  fetchWithAuth(path: string, init?: RequestInit): Promise<Response>;
  hassUrl?(path: string): string;
  connection?: {
    subscribeMessage<T>(
      callback: (message: T) => void,
      message: Record<string, unknown>,
      options?: { resubscribe?: boolean },
    ): Promise<() => Promise<void>>;
    /** "ready" comes after each new connection, not after the first. */
    addEventListener(type: 'ready', callback: () => void): void;
    removeEventListener(type: 'ready', callback: () => void): void;
  };
}

export interface LovelaceCard extends HTMLElement {
  hass?: HomeAssistant;
  layout?: string;
}

export interface CardHelpers {
  createCardElement(config: Record<string, unknown>): LovelaceCard;
}

declare global {
  interface Window {
    loadCardHelpers?: () => Promise<CardHelpers>;
    customCards?: { type: string; name: string; description: string; preview?: boolean }[];
  }
}

export const KINDS = ['human', 'vehicle', 'animal', 'motion'] as const;
/** "motion" is a clip in which SecuritySpy found no human, vehicle or animal. */
export type Kind = (typeof KINDS)[number];

export const RANGES = ['night', '12h', '24h'] as const;
export type Range = (typeof RANGES)[number];

export const START_MODES = ['none', 'newest', 'oldest', 'live'] as const;
export type StartWith = (typeof START_MODES)[number];

/** As the picture entity card: "auto" shows a still image that Home Assistant gets again every 10 seconds. */
export const CAMERA_VIEWS = ['live', 'auto'] as const;
export type CameraView = (typeof CAMERA_VIEWS)[number];

export const ORDERS = ['oldest_first', 'newest_first'] as const;
export type Order = (typeof ORDERS)[number];

/** Where the list goes; "auto" chooses from the card's size. */
export const LIST_LAYOUTS = ['auto', 'below', 'beside', 'filmstrip', 'popup'] as const;
export type ListLayout = (typeof LIST_LAYOUTS)[number];
export type Layout = Exclude<ListLayout, 'auto'>;
/** The layout, and whether the controls fold into one row with a menu. */
export interface View {
  layout: Layout;
  compact: boolean;
}

/** One row of the securityspy/clips websocket command. */
export interface Clip {
  camera: string;
  entity_id: string | null;
  start: string;
  duration: number;
  objects: Kind[];
  recording: boolean;
  media_content_id: string;
  thumbnail: string;
  file_name: string;
}

export interface CardConfig {
  type: string;
  title?: string;
  entities?: string[];
  camera_select: boolean;
  range: Range;
  /** HH:MM:SS. */
  night_start: string;
  night_end: string;
  kinds: Kind[];
  order: Order;
  list_layout: ListLayout;
  start_with: StartWith;
  live_camera?: string;
  /** For a camera that the live view does not follow for motion. */
  camera_view: CameraView;
  follow_motion: boolean;
  /** Seconds. */
  follow_motion_timeout: number;
  auto_advance: boolean;
  muted: boolean;
  /** Written by the sections view's size editor. */
  grid_options?: { rows?: number | string; columns?: number | string };
}

export interface Camera {
  entity_id: string;
  name: string;
}
