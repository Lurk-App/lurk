// How tiles and rows open pages: a component outside the window's provider must not fail silently. And
// what the window is called meanwhile.

import { createInstance } from 'i18next';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenRouteContext, useOpenRoute } from '../src/renderer/src/components/navigation';
import { resources } from '../src/renderer/src/i18n';
import { initialNavigation, navigate, type NavigationAction, type Route } from '../src/renderer/src/shell/router';
import { windowTitle } from '../src/renderer/src/shell/windowTitle';

function Row() {
  useOpenRoute()({ kind: 'channel', login: 'lurk' });
  return null;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('OpenRouteContext', () => {
  it('throws in development when a component outside the provider opens something', () => {
    vi.stubEnv('DEV', true);
    expect(() => renderToString(createElement(Row))).toThrow(/OpenRouteContext is missing/);
  });

  it('logs in a build instead of failing the window', () => {
    vi.stubEnv('DEV', false);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderToString(createElement(Row))).not.toThrow();
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/OpenRouteContext is missing/));
  });

  it('opens through the provider', () => {
    const opened: unknown[] = [];
    renderToString(
      createElement(OpenRouteContext.Provider, { value: (route) => opened.push(route) }, createElement(Row)),
    );
    expect(opened).toEqual([{ kind: 'channel', login: 'lurk' }]);
  });
});

describe('windowTitle', async () => {
  const i18n = createInstance();
  await i18n.init({ resources, lng: 'de' });
  const t = i18n.getFixedT('de', 'shell');
  const titleAfter = (...actions: NavigationAction[]) =>
    windowTitle(actions.reduce(navigate, initialNavigation), new Map([['gronkh', 'Gronkh']]), t);
  const open = (route: Route): NavigationAction => ({ type: 'open', route });
  const game = { id: '1', name: 'Just Chatting', displayName: 'Nur Chatten' };

  it('names the section, the search, the category and the channel in front', () => {
    expect(titleAfter()).toBe('Abos');
    expect(titleAfter({ type: 'select', section: 'browse' })).toBe('Entdecken');
    expect(titleAfter({ type: 'select', section: 'categories' })).toBe('Kategorien');
    expect(titleAfter({ type: 'select', section: 'history' })).toBe('Verlauf');
    expect(titleAfter({ type: 'search', query: 'minecraft' })).toBe('minecraft');
    expect(titleAfter({ type: 'search', query: '' })).toBe('Suche');
    expect(titleAfter(open({ kind: 'category', game }))).toBe('Nur Chatten');
    expect(titleAfter(open({ kind: 'clip', slug: 'abc' }))).toBe('Clip');
    expect(titleAfter(open({ kind: 'category', game }), { type: 'back' })).toBe('Abos');
  });

  it('names a channel as its page does, before that as it was opened', () => {
    expect(titleAfter(open({ kind: 'channel', login: 'gronkh' }))).toBe('Gronkh');
    expect(titleAfter(open({ kind: 'channel', login: 'papaplatte', displayName: 'Papaplatte' }))).toBe('Papaplatte');
    expect(titleAfter(open({ kind: 'channel', login: 'papaplatte' }))).toBe('papaplatte');
  });

  it('leaves the window to the player', () => {
    const play = open({ kind: 'play', target: { kind: 'live', login: 'gronkh' } });
    expect(titleAfter(play)).toBeNull();
    expect(titleAfter(play, open({ kind: 'channel', login: 'gronkh' }))).toBe('Gronkh');
    expect(titleAfter(play, open({ kind: 'channel', login: 'gronkh' }), { type: 'back' })).toBeNull();
    expect(titleAfter(play, { type: 'back' })).toBe('Abos');
  });
});
