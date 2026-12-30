// What GitHub's public log says of a failing step of the tour (tour/publicLog.ts): the messages are as Playwright
// 1.65.2 makes them, "Geheimname" stands for whatever a page, Twitch or a person said.

import type { FullConfig, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { describe, expect, it, vi } from 'vitest';
import PublicLog, { hostsOf, publicError, publicTextType, type TourCode } from '../tour/publicLog';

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

  it('names the hosts nobody expected, and nothing else of what the server of the tour was asked for', () => {
    const request = (host: string) => ({
      host,
      path: '/Geheimname.txt',
      query: new URLSearchParams('of=Geheimname'),
      headers: { cookie: 'Geheimname' },
      body: 'Geheimname',
    });
    const asked = ['a-1.lurk.invalid', 'b.lurk.invalid', 'a-1.lurk.invalid', '', 'Geheimname/x: y'].map(request);
    const message = `asked for besides: ${hostsOf(asked)}`;
    const failure = `Error: ${message}\n\n${check('toBe', 'received')}+   "/Geheimname.txt",`;
    expect(said(failure, message)).toEqual([
      'asked for besides: a-1.lurk.invalid, b.lurk.invalid, no host name',
      'expect(…).toBe(…)',
    ]);
    expect(said(failure)).toEqual([leftOut, 'expect(…).toBe(…)']);
    expect(hostsOf([])).toBe('none');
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
    expect(said("Error: page.evaluate: Error: Error invoking remote method 'x': LoadError: service error")).toEqual([
      'evaluate(…), service error',
    ]);
    // In the tour's own code the kind of the error stands first.
    expect(said("TypeError: Cannot read properties of undefined (reading 'Geheimname')")).toEqual([
      leftOut,
      'TypeError',
    ]);
    expect(said('Error: page.Geheimname: Geheimname')).toEqual([leftOut]);
  });

  it('tells a click on nothing from one on something covered, disabled or on the move', () => {
    const click = (...lines: string[]) =>
      ['locator.click: Timeout 700ms exceeded.', 'Call log:', "  - waiting for getByText('Geheimname')", ...lines].join(
        '\n',
      );
    const found = "    - locator resolved to <button title='Geheimname'>Geheimname</button>";
    const covered = click(found, '    - <div>Geheimname</div> from <main>…</main> subtree intercepts pointer events');
    expect(said(`TimeoutError: ${click()}`)).toEqual(['click(…), time limit 700 ms']);
    expect(said(`TimeoutError: ${covered}`)).toEqual([
      'click(…), locator resolved to, intercepts pointer events, time limit 700 ms',
    ]);
    for (const state of ['visible', 'enabled', 'stable'])
      expect(said(`TimeoutError: ${click(found, `    - element is not ${state}`)}`)).toEqual([
        `click(…), locator resolved to, element is not ${state}, time limit 700 ms`,
      ]);
    // An error of the tour's own that stands for one of these.
    const own = { message: 'Error: the tile could not be clicked', cause: { message: `TimeoutError: ${covered}` } };
    expect(publicError(own, ['the tile could not be clicked'], tour).said).toEqual([
      'the tile could not be clicked',
      'locator resolved to, intercepts pointer events',
    ]);
  });

  it('takes a time limit only from Playwright, not from what a page said', () => {
    const waited = `${check('toBe', 'received')}Received: 1\n\nCall Log:\n- Timeout 700ms exceeded while waiting on the predicate`;
    expect(said(`Error: ${waited}`)).toEqual(['expect(…).toBe(…), time limit 700 ms']);
    expect(said(`Error: ${check('toBe', 'received')}Received: "Geheimname, Timeout: 9ms"`)).toEqual([
      'expect(…).toBe(…)',
    ]);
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
    expect(said('Worker teardown timeout of 60000ms exceeded. Geheimname')).toEqual([leftOut]);
    expect(said('worker process exited unexpectedly (code=1, signal=null) Geheimname')).toEqual([leftOut]);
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
      '\u001b[90m    at /home/Geheimname/lurk/tour/live.ts:15:5\u001b[39m',
    ].join('\n');
    expect(publicError({ stack }, [], tour).places).toEqual([
      'tour/live.ts:12',
      'tour/player.spec.ts:240',
      'tour/live.ts:15',
    ]);
    const location = { file: '/home/Geheimname/lurk/tour/live.ts', line: 3, column: 1 };
    expect(publicError({ location }, [], tour).places).toEqual(['tour/live.ts:3']);
  });
});

describe('the public log', () => {
  /** What the reporter writes while `run` tells it of a run with these steps. */
  function logOf(tests: TestCase[], run: (reporter: PublicLog) => void): string {
    let log = '';
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      log += String(chunk);
      return true;
    });
    try {
      const reporter = new PublicLog();
      reporter.onBegin({} as FullConfig, { allTests: () => tests } as unknown as Suite);
      run(reporter);
      reporter.onEnd({ status: 'failed', startTime: new Date(), duration: 60_000 });
    } finally {
      write.mockRestore();
    }
    return log;
  }

  it('writes the step, the place and the vouched message, and nothing else a run hands to it', () => {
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
    const log = logOf([test], (reporter) => {
      reporter.onStdOut();
      reporter.onTestEnd(test, result);
      reporter.onError({ message: 'Error: Geheimname' });
    });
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

  it('says how a step without an error ended, and how many did not run', () => {
    const step = (title: string, results: unknown[]) =>
      ({
        location: { file: '/lurk/tour/player.spec.ts', line: 7, column: 1 },
        titlePath: () => ['', '', 'player.spec.ts', title],
        expectedStatus: 'passed',
        outcome: () => (results.length > 0 ? 'unexpected' : 'skipped'),
        results,
      }) as unknown as TestCase;
    const cutOff = step('the volume at 50 %', [{}]);
    const log = logOf([cutOff, step('the picture', [])], (reporter) => {
      reporter.onTestEnd(cutOff, {
        status: 'interrupted',
        retry: 0,
        duration: 1_500,
        errors: [],
        annotations: [],
      } as unknown as TestResult);
    });
    expect(log).toContain(
      '\n::error file=tour/player.spec.ts,line=7,title=tour/player.spec.ts%3A7 › the volume at 50 %25::' +
        'It ended as "interrupted"\n',
    );
    expect(log).toContain('1 failed, 0 flaky, 0 skipped, 1 did not run,');
  });
});
