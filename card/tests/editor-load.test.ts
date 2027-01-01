import { expect, it, vi } from 'vitest';

import { EDITOR_TAG, FIELDS, type SecuritySpyEventsCardEditor } from '../src/editor';
import type { HomeAssistant } from '../src/types';

// A file of its own: here ha-selector is not defined until the editor loads it.
it('loads ha-selector before it draws, through the entities card editor', async () => {
  const getConfigElement = vi.fn(async () => customElements.define('ha-selector', class extends HTMLElement {}));
  class Entities extends HTMLElement {
    static getConfigElement = getConfigElement;
  }
  customElements.define('fake-entities-card', Entities);
  const createCardElement = vi.fn(() => new Entities());
  window.loadCardHelpers = async () => ({ createCardElement });

  const editor = document.createElement(EDITOR_TAG) as SecuritySpyEventsCardEditor;
  editor.hass = { states: {}, language: 'en', config: { time_zone: 'UTC' } } as unknown as HomeAssistant;
  editor.setConfig({ type: 'x' });
  document.body.append(editor);
  // Nothing is drawn before the selector is defined.
  expect(editor.shadowRoot!.querySelectorAll('ha-selector').length).toBe(0);
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve));
    await editor.updateComplete;
  }
  expect(createCardElement).toHaveBeenCalledWith({ type: 'entities', entities: [] });
  expect(getConfigElement).toHaveBeenCalledTimes(1);
  expect(editor.shadowRoot!.querySelectorAll('ha-selector').length).toBe(FIELDS.flat().length);
});
