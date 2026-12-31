// The page of the window "Lizenzen …": what stands in each of its three parts, in both languages. React is the
// real one and writes HTML; the choice between the parts is a matter for the tour.

import { readFileSync } from 'node:fs';
import i18next from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initReactI18next } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { resources } from '../src/renderer/src/i18n';
import { LicencePart, LicencesApp, parts } from '../src/renderer/src/licences/LicencesApp';

const files = {
  lurk: 'LICENSE',
  components: 'THIRD_PARTY_NOTICES.txt',
  electron: 'node_modules/electron/LICENSE',
};
const buttons = { lurk: 'source', components: null, electron: 'chromium' } as const;

const unescaped = (html: string) =>
  html
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
const inside = (html: string, tag: string) =>
  [...html.matchAll(new RegExp(`<${tag}[ >][^]*?</${tag}>`, 'g'))].map(([element]) =>
    unescaped(element.replace(/^<[^>]*>|<[^>]*>$/g, '')),
  );

describe.each(['de', 'en'] as const)('the page in "%s"', (language) => {
  const text = resources[language].licences;
  const html = async (element: Parameters<typeof renderToStaticMarkup>[0]) => {
    await i18next.use(initReactI18next).init({ resources, lng: language, interpolation: { escapeValue: false } });
    return renderToStaticMarkup(element);
  };

  it.each(parts)('has the text of "%s" word for word, with its note and its button', async (part) => {
    const page = await html(createElement(LicencePart, { part }));
    expect(inside(page, 'pre')).toEqual([readFileSync(files[part], 'utf8')]);
    // English whatever the language, a Tab stop, and named after the part.
    const label = text.textLabel.replace('{{name}}', text[part].name);
    expect(unescaped(page)).toContain(`role="region" tabindex="0" aria-label="${label}" lang="en"`);
    expect(inside(page, 'p')).toEqual([text[part].note]);
    const button = buttons[part];
    expect(inside(page, 'button')).toEqual(button ? [(text[part] as Record<string, string>)[button]] : []);
  });

  it('opens on Lurk, under a head that names the GPL and the missing warranty', async () => {
    const page = await html(createElement(LicencesApp));
    expect(inside(page, 'h1')).toEqual([text.title]);
    expect(inside(page, 'p')).toEqual([text.intro, text.lurk.note]);
    for (const words of ['GPL-3.0-or-later', language === 'de' ? 'keine Gewährleistung' : 'no warranty'])
      expect(text.intro).toContain(words);
    const choices = [...page.matchAll(/role="radio" aria-checked="(\w+)"[^>]*>([^<]*)</g)];
    expect(choices.map(([, checked, name]) => [name, checked])).toEqual(
      parts.map((part) => [text[part].name, String(part === 'lurk')]),
    );
    expect(inside(page, 'pre')).toHaveLength(1);
  });
});
