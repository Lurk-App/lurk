// What GitHub's public log says of a failing step of the tour (tour/publicLog.ts): the messages are as Playwright
// 1.65.2 makes them, "Geheimname" stands for whatever a page, Twitch or a person said.

import type { FullConfig, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { describe, expect, it, vi } from 'vitest';
import PublicLog, { publicError, publicTextType, type TourCode } from '../tour/publicLog';

const tour: TourCode = {
  files: ['live.ts', 'player.spec.ts'],
  code: `
    let name = '';
    await expect(title, 'the title of the stream').not.toHaveText(name);
    await expect(tile(name), "the channel's tile").toBeVisible();
    expect(await time(), publicText(\`past \${seconds} s\`)).toBe(2);
    throw new Error('Twitch listed no live stream');
    await tile(name).click();
    await page.evaluate(() => {});
  `,
};
const said = (message: string, ...vouched: string[]) => publicError({ message }, vouched, tour).said;
const check = (name: string, receiver = 'locator') => `expect(${receiver}).${name}(expected) failed\n\n`;
const details = `Locator: getByText('Geheimname')\nExpected: "Geheimname"\nReceived: "Geheimname zwei"\nTimeout:  700ms\n`;
const leftOut = 'a message that is left out here';

describe('what the public log says of an error', () => {
  it('names the check, its time limit and the message in quotes', () => {
    expect(said(`Error: the title of the stream\n\n${check('not.toHaveText')}${details}`)).toEqual([
      'the title of the stream',
      'expect(…).not.toHaveText(…), time limit 700 ms',
    ]);
    expect(said(`Error: the channel's tile\n\n${check('toBeVisible')}${details}Error: element(s) not found`)).toEqual([
      "the channel's tile",
      'expect(…).toBeVisible(…), element(s) not found, time limit 700 ms',
    ]);
    expect(said(`Error: ${check('toBeVisible')}${details}`)).toEqual(['expect(…).toBeVisible(…), time limit 700 ms']);
  });

  it('reads the check through the colours of a terminal', () => {
    const coloured = `\u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).\u001b[22mtoBe\u001b[2m(\u001b[22m`;
    expect(
      said(`Error: ${coloured}\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m\n\nReceived: "Geheimname"`),
    ).toEqual(['expect(…).toBe(…)']);
  });

  it('leaves out a message built from values, unless the tour vouched for it, whole', () => {
    const failure = (message: string) => `Error: ${message}\n\n${check('toBe', 'received')}Received: "Geheimname"`;
    expect(said(failure('the tile of Geheimname'))).toEqual([leftOut, 'expect(…).toBe(…)']);
    expect(said(failure('past 2 s\nThe stage: a clip'), 'past 2 s\nThe stage: a clip')).toEqual([
      'past 2 s\nThe stage: a clip',
      'expect(…).toBe(…)',
    ]);
    expect(said(failure('after Tab 11'), 'after Tab 1', 'after Tab 11')[0]).toBe('after Tab 11');
    expect(said(failure('after Tab of Geheimname'), 'after Tab')[0]).toBe(leftOut);
  });

  it('says of a thrown error only what stands in the code', () => {
    expect(said('Error: Twitch listed no live stream')).toEqual(['Twitch listed no live stream']);
    expect(said('Error: Nothing was found for Geheimname')).toEqual([leftOut]);
    expect(said('Geheimname: Twitch listed no live stream')).toEqual([leftOut]);
    // Something thrown that is no error has a value and no message.
    expect(publicError({ value: "'Geheimname'" }, [], tour)).toEqual({ said: [leftOut], places: [] });
  });

  it('names a call that failed, without its locator, its address or its page', () => {
    const log = `\nCall log:\n  - waiting for getByText('Geheimname')\n`;
    expect(said(`TimeoutError: locator.click: Timeout 700ms exceeded.${log}`)).toEqual(['click(…), time limit 700 ms']);
    expect(said(`Error: locator.click: Target page, context or browser has been closed${log}`)).toEqual([
      'click(…), has been closed',
    ]);
    expect(said('Error: page.evaluate: TypeError: Geheimname')).toEqual(['evaluate(…), TypeError']);
    expect(said('Error: page.Geheimname: Geheimname')).toEqual([leftOut]);
  });

  it('prints whole what Playwright says of time limits and of a worker that ended, and no more', () => {
    for (const own of [
      'Test timeout of 60000ms exceeded.',
      'Test timeout of 60000ms exceeded while running "beforeEach" hook.',
      '"beforeAll" hook timeout of 60000ms exceeded.',
      'Worker teardown timeout of 60000ms exceeded.',
      'worker process exited unexpectedly (code=null, signal=SIGKILL)',
    ])
      expect(said(`${own}\n\nFailed worker ran 1 test:\nGeheimname`)).toEqual([own]);
    expect(said('Test timeout of 60000ms exceeded while setting up "Geheimname".')).toEqual([
      leftOut,
      'time limit 60000 ms',
    ]);
  });

  it('is not taken in by a text that looks like a check, a call or a place', () => {
    const lookalike =
      'expect(received).toGeheimname(expected)\n\nlocator.Geheimname: Timeout Geheimnamems\n    at x (/x/tour/Geheimname.ts:1:2)';
    expect(publicError({ message: `Error: ${lookalike}`, stack: `Error: ${lookalike}` }, [], tour)).toEqual({
      said: [leftOut],
      places: [],
    });
  });

  it('names the places in the tour, on every system, and no other file or function', () => {
    const stack = [
      'Error: Geheimname',
      '    at eval (eval at evaluate (:370:30), <anonymous>:2:11)',
      '    at Object.Geheimname (/home/Geheimname/lurk/tour/live.ts:12:5)',
      '    at /home/Geheimname/lurk/node_modules/x/index.js:1:1',
      '    at D:\\a\\Geheimname\\tour\\player.spec.ts:240:7',
      '    at D:\\a\\Geheimname\\tour\\player.spec.ts:240:7',
    ].join('\n');
    expect(publicError({ stack }, [], tour).places).toEqual(['tour/live.ts:12', 'tour/player.spec.ts:240']);
    const location = { file: '/home/Geheimname/lurk/tour/live.ts', line: 3, column: 1 };
    expect(publicError({ location }, [], tour).places).toEqual(['tour/live.ts:3']);
  });
});

describe('the public log', () => {
  it('writes the step, the place and the vouched message, and nothing else a run hands to it', () => {
    let log = '';
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      log += String(chunk);
      return true;
    });
    const test = {
      location: { file: '/lurk/tour/player.spec.ts', line: 7, column: 1 },
      titlePath: () => ['', '', 'player.spec.ts', 'the picture, at last'],
      expectedStatus: 'passed',
      outcome: () => 'unexpected',
      results: [{}],
    } as unknown as TestCase;
    const message = `Error: past 2 s\nThe stage: a clip\n\n${check('toBe', 'received')}Received: "Geheimname"`;
    const result = {
      status: 'failed',
      retry: 1,
      duration: 1_500,
      errors: [
        { message, stack: `${message}\n    at Geheimname (/lurk/tour/live.ts:12:5)`, snippet: 'Geheimname' },
        { message: 'Error: Geheimname' },
      ],
      annotations: [
        { type: publicTextType, description: 'past 2 s\nThe stage: a clip' },
        { type: 'Geheimname', description: 'Geheimname' },
      ],
      steps: [{ title: 'Geheimname', category: 'test.step', error: { message } }],
      attachments: [{ name: 'Geheimname', contentType: 'text/plain', body: Buffer.from('Geheimname') }],
      stdout: ['Geheimname'],
    } as unknown as TestResult;
    try {
      const reporter = new PublicLog();
      reporter.onBegin({} as FullConfig, { allTests: () => [test] } as unknown as Suite);
      reporter.onStdOut();
      reporter.onTestEnd(test, result);
      reporter.onError({ message: 'Error: Geheimname' });
      reporter.onEnd({ status: 'failed', startTime: new Date(), duration: 60_000 });
    } finally {
      write.mockRestore();
    }
    expect(log).not.toContain('Geheimname');
    expect(log).toContain('FAILED (failed) tour/player.spec.ts:7 › the picture, at last (1.5 s, retry 1)');
    expect(log).toContain(
      '\n::error file=tour/live.ts,line=12,title=tour/player.spec.ts%3A7 › the picture%2C at last::' +
        'past 2 s%0AThe stage: a clip%0Aexpect(…).toBe(…)%0Atour/live.ts:12\n',
    );
    expect(log).toContain(`\n::error title=Outside a step::${leftOut}\n`);
    expect(log).toContain('1 failed, 0 flaky, 0 skipped, 0 did not run,\n0 passed, errors outside a step: 1 (1.0 min)');
    expect(log).toContain('Output of the tests is left out here too (1 times)');
  });
});
