// The tour's log with CI set (playwright.config.ts). GitHub's log is public and the tour plays real channels, but
// Playwright's own reporters print what a page said: expected and received values, locators, call logs, titles of
// inner steps, attachments, the tests' output. A reporter in front of them could clean the errors, not the output,
// and only what Playwright prints today. So this one takes their place, and takes nothing over from a failure: it
// looks in it for words that are public anyway – the tour's own code, fixed words of Playwright's – and writes those.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
} from '@playwright/test/reporter';

/** The annotation that vouches for a message built from values (publicText in live.ts). */
export const publicTextType = 'public text';

/**
 * The hosts a server of the tour's own (server.ts) was asked for, for a message that goes into the public log. Only for
 * steps that lead every host to this computer and give Lurk no real channel: elsewhere a host can be anyone's. The
 * hosts alone, as an address, a header or a body can hold a name.
 */
export function hostsOf(asked: readonly { host: string }[]): string {
  const hosts = asked.map(({ host }) => (/^[a-z\d.-]+$/.test(host) ? host : 'no host name'));
  return [...new Set(hosts)].join(', ') || 'none';
}

/** The tour's files, and all their code. */
export type TourCode = { files: string[]; code: string };

/** Playwright's own errors without a check or a call; only numbers and fixed words vary in them. */
const ownErrors = [
  /^Test timeout of \d+ms exceeded( while running "(before|after)(All|Each)" hook)?\.$/,
  /^"(before|after)(All|Each)" hook timeout of \d+ms exceeded\.$/,
  /^Worker teardown timeout of \d+ms exceeded\.$/,
  /^worker process exited unexpectedly \(code=(-?\d+|null), signal=(SIG[A-Z]+|null)\)$/,
];

/**
 * What tells two failures of the same check or call apart. A click that never found its element shows none of
 * the lines about the element; Lurk's bridge hands on what Twitch answers ("service error").
 */
const causes = [
  'element(s) not found',
  'strict mode violation',
  'locator resolved to',
  'element is not visible',
  'element is not enabled',
  'element is not stable',
  'element is outside of the viewport',
  'intercepts pointer events',
  'element was detached from the DOM',
  'has been closed',
  'Page crashed',
  'Target crashed',
  'service error',
  'service timeout',
  'TypeError',
  'NotAllowedError',
  'ENOENT',
  'EBUSY',
  'EPERM',
];

/** What the log says of an error, and the places in the tour it came through, the innermost first. */
export function publicError(error: TestError, vouched: string[], tour: TourCode): { said: string[]; places: string[] } {
  return { said: wordsOf(error, vouched, tour), places: placesOf(error, tour) };
}

/**
 * The time limits as Playwright writes them, each at the start of its line: "Timeout: 700ms", "locator.click:
 * Timeout 700ms exceeded", "- Timeout 700ms exceeded while …", "Test timeout of 700ms exceeded".
 */
const timeLimit = /^(?:- |\w+\.\w+: |Test )?timeout(?::| of)? +(\d+)ms(?:$| exceeded)/im;

function wordsOf(error: TestError, vouched: string[], { code }: TourCode): string[] {
  const whole = stripVTControlCharacters(error.message ?? '');
  const text = whole.replace(/^\w*Error: /, '');
  // Playwright puts a check's own message first, then an empty line, then the check.
  const first = text.split('\n\n')[0]!;
  if (ownErrors.some((own) => own.test(first))) return [first];
  const inQuotes = first !== '' && (code.includes(`'${first}'`) || code.includes(`"${first}"`));
  const message = vouched.find((own) => `${text}\n`.startsWith(`${own}\n`)) ?? (inQuotes ? first : null);
  const said: string[] = [];
  const [check, not = '', matcher] = /^expect\(\w*\)(?:\.resolves|\.rejects)?(\.not)?\.(\w+)\(/m.exec(text) ?? [];
  const [call, method] = /^\w+\.(\w+): /.exec(text) ?? [];
  if (matcher && code.includes(`.${matcher}(`)) said.push(`expect(…)${not}.${matcher}(…)`);
  if (method && code.includes(`.${method}(`)) said.push(`${method}(…)`);
  // Without a message of its own the text starts with the check or the call.
  const without = said.length > 0 && text.startsWith(call ?? check!);
  // An error of the tour's own may stand for one of Playwright's (clickUnnamed in live.ts).
  const all = `${whole}\n${error.cause?.message ?? ''}`;
  said.push(...causes.filter((cause) => all.includes(cause)));
  const limit = timeLimit.exec(text)?.[1];
  if (limit) said.push(`time limit ${limit} ms`);
  const kind = said.length > 0 ? [said.join(', ')] : [];
  return without ? kind : [message ?? 'a message that is left out here', ...kind];
}

function placesOf({ stack = '', location }: TestError, { files }: TourCode): string[] {
  const at = location ? `\n    at ${location.file}:${location.line}:${location.column}` : '';
  const frames = stripVTControlCharacters(stack + at).matchAll(/^ +at .*[\\/]tour[\\/]([\w.-]+):(\d+):\d+\)?$/gm);
  const places = [...frames]
    .filter(([, file]) => files.includes(file!))
    .map(([, file, line]) => `tour/${file}:${line}`);
  return [...new Set(places)];
}

const print = (line: string) => process.stdout.write(`${line}\n`);
const place = (test: TestCase) => `tour/${path.basename(test.location.file)}:${test.location.line}`;
/** Its titles are read from the files before anything runs. */
const nameOf = (test: TestCase) => [place(test), ...test.titlePath().slice(3)].join(' › ');
const failed = (test: TestCase, result: TestResult) =>
  result.status !== 'skipped' && result.status !== test.expectedStatus;

/** A mark on the run's page and, with a place, in the pull request's files. */
function annotate(title: string, message: string, at = ''): void {
  const data = (text: string) => text.replace(/%/g, '%25').replace(/\n/g, '%0A');
  const property = (text: string) => data(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
  const [file, line] = at.split(':');
  print(`::error ${file && `file=${file},line=${line},`}title=${property(title)}::${data(message)}`);
}

export default class PublicLog implements Reporter {
  private readonly tour: TourCode;
  private tests: TestCase[] = [];
  private outside = 0;
  private outputs = 0;

  constructor() {
    const files = readdirSync(import.meta.dirname).filter((file) => /\.m?ts$/.test(file));
    const code = files.map((file) => readFileSync(path.join(import.meta.dirname, file), 'utf8')).join('\n');
    this.tour = { files, code };
  }

  onBegin(_config: FullConfig, suite: Suite): void {
    this.tests = suite.allTests();
    print(
      `Running ${this.tests.length} steps. This log is public, so what a page said is left out here. The details of`,
    );
    print('a failure lie in the run\'s artifact "tour-<system>": all of them in test-results/tour.json, and for most');
    print('failures the page as text in the folder of the step.\n');
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const mark = failed(test, result) ? `FAILED (${result.status})` : result.status === 'skipped' ? '-' : 'ok';
    const retry = result.retry > 0 ? `, retry ${result.retry}` : '';
    print(`  ${mark} ${nameOf(test)} (${(result.duration / 1000).toFixed(1)} s${retry})`);
    if (!failed(test, result)) return;
    const vouched = result.annotations
      .filter((annotation) => annotation.type === publicTextType)
      .map((annotation) => annotation.description ?? '');
    for (const error of result.errors) this.tell(nameOf(test), error, vouched, place(test));
    // A step cut off with the run, or one that passed although it was expected to fail.
    if (result.errors.length === 0) annotate(nameOf(test), `It ended as "${result.status}"`, place(test));
  }

  onError(error: TestError): void {
    this.outside += 1;
    print('  FAILED outside a step');
    this.tell('Outside a step', error);
  }

  onStdOut(): void {
    this.outputs += 1;
  }

  onStdErr(): void {
    this.outputs += 1;
  }

  onEnd(result: FullResult): void {
    const ended = (outcome: ReturnType<TestCase['outcome']>) =>
      this.tests.filter((test) => test.results.length > 0 && test.outcome() === outcome);
    const skipped = ended('skipped').filter((test) => test.expectedStatus === 'skipped');
    const [passed, flaky, unexpected] = [ended('expected'), ended('flaky'), ended('unexpected')];
    const missed = this.tests.length - passed.length - flaky.length - unexpected.length - skipped.length;
    print(`\n${unexpected.length} failed, ${flaky.length} flaky, ${skipped.length} skipped, ${missed} did not run,`);
    print(
      `${passed.length} passed, errors outside a step: ${this.outside} (${(result.duration / 60_000).toFixed(1)} min)`,
    );
    for (const test of [...unexpected, ...flaky]) print(`  ${nameOf(test)}`);
    if (this.outputs > 0)
      print(`Output of the tests is left out here too (${this.outputs} times); it is in tour.json.`);
  }

  private tell(title: string, error: TestError, vouched: string[] = [], otherwise?: string): void {
    const { said, places } = publicError(error, vouched, this.tour);
    for (const line of said.join('\n').split('\n')) print(`      ${line}`);
    if (places.length > 0) print(`      at ${places.join(', ')}`);
    annotate(title, [...said, ...places].join('\n'), places[0] ?? otherwise);
  }
}
