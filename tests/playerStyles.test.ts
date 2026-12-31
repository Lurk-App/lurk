// Rules in player.css that only show in a small window beside long names. Nothing here lays out a page: the tour
// measures what they do (player.spec.ts), and this names the rule when one of them goes.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const file = path.join(import.meta.dirname, '../src/renderer/src/player/player.css');
const css = readFileSync(file, 'utf8').replace(/\/\*.*?\*\//gs, '');

/** All that player.css sets for exactly this selector. */
function stylesOf(selector: string): Record<string, string> {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) =>
    selectors!.split(',').some((one) => one.trim() === selector),
  );
  const lines = rules.flatMap(([, , body]) => body!.split(';')).filter((line) => line.includes(':'));
  return Object.fromEntries(lines.map((line) => line.split(':').map((part) => part.trim())));
}

describe('the line of the info strip, where it is too short', () => {
  const [names, details, number, rest] = ['.info-line .link', '.info-details', '.info-number', '.info-rest'].map(
    stylesOf,
  );

  it('shortens the names, the number and what follows it with "…"', () => {
    for (const text of [names, number, rest])
      expect(text).toMatchObject({ overflow: 'hidden', 'text-overflow': 'ellipsis' });
  });

  it('gives room to the channel first, then to the category, then to what follows the number', () => {
    // A thousand times the share of the next one: less than a pixel goes past it before it is whole.
    const [category, uptime] = [names, details].map((styles) => Number(styles!['flex']?.split(' ')[0]));
    const channel = Number(stylesOf('.info-line .link:first-child')['flex-grow']);
    expect(channel / category!, 'the channel before the category').toBeGreaterThanOrEqual(1000);
    expect(category! / uptime!, 'the category before the uptime').toBeGreaterThanOrEqual(1000);
  });

  it('keeps both names wide enough to be clicked, and no wider than their text', () => {
    expect(names!['flex']).toMatch(/ 0 3ch$/);
    expect(names).toMatchObject({ 'max-width': 'max-content' });
  });

  it('gives the number the room of its own text, cuts it only where that is not left, and never without a "…"', () => {
    expect(details!['flex']).toMatch(/ 1 auto$/);
    // Else it stops giving way, and the line runs under the button beside a wide sidebar.
    expect(details).toMatchObject({ 'min-width': '0' });
    expect(number).toMatchObject({ flex: 'none', 'max-width': '100%' });
    expect(stylesOf('.info-number::before')).toMatchObject({ content: "''", display: 'inline-block' });
    // Room for a "…" and no more: what follows the number would take any other from the names.
    expect(rest).toMatchObject({ flex: '1', width: '1em' });
  });

  it('has all the room up to the button, as its own width leaves out what follows the number', () => {
    expect(stylesOf('.info-text')).toMatchObject({ flex: '1' });
  });

  it("does not cut the focus ring of its links, which is drawn outside of them and of the line's box", () => {
    expect(Object.keys(stylesOf('.info-line')).filter((name) => name.startsWith('overflow'))).toEqual([]);
  });
});
