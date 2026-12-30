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
  it('shortens the names and the numbers with "…", each of them', () => {
    // Without "overflow" a text of the line keeps its whole width, and what follows it gets none.
    for (const text of ['.info-line .link', '.info-details'])
      expect(stylesOf(text), text).toMatchObject({ overflow: 'hidden', 'text-overflow': 'ellipsis' });
  });

  // "flex" is grow, shrink and basis: the share of the room left over, whether it gives way, and the least it gets.
  const [names, details] = ['.info-line .link', '.info-details'].map((text) =>
    (stylesOf(text)['flex'] ?? '').split(' '),
  );

  it('gives room to the channel first, then to the category, then to the uptime', () => {
    // A thousand times the share of the next one: less than a pixel goes past it before it is whole.
    const channel = Number(stylesOf('.info-line .link:first-child')['flex-grow']);
    expect(channel / Number(names![0]), 'the channel before the category').toBeGreaterThanOrEqual(1000);
    expect(Number(names![0]) / Number(details![0]), 'the category before the uptime').toBeGreaterThanOrEqual(1000);
  });

  it('keeps both names wide enough to be clicked, and room for the number until they are at their least', () => {
    expect(names!.slice(1)).toEqual(['0', '3ch']);
    // Six digits always, seven where the names have enough all the same.
    expect(details!.slice(1).join(' ')).toBe('1 clamp(8.5ch, 100% - 14ch, 10ch)');
  });

  it('gives no text more room than it needs', () => {
    // Else a short name or number keeps its least and takes room from the others, also in a large window.
    for (const text of ['.info-line .link', '.info-details'])
      expect(stylesOf(text), text).toMatchObject({ 'max-width': 'max-content' });
  });

  it("does not cut the focus ring of its links, which is drawn outside of them and of the line's box", () => {
    expect(Object.keys(stylesOf('.info-line')).filter((name) => name.startsWith('overflow'))).toEqual([]);
  });
});
