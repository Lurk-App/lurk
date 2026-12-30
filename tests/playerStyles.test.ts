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

  it('keeps room for the number of viewers, and some for the names', () => {
    expect(stylesOf('.info-details')).toMatchObject({ flex: '1', 'min-width': 'min(9ch, 100% - 12ch)' });
  });
});
