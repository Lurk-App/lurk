import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFailure } from '@shared/loadFailure';
import { gqlQuery } from '../src/main/twitch';

// The main process's Twitch requests, with Electron's fetch stubbed: what Twitch's GraphQL
// interface answers, and what it does not.
const fetch = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>());
vi.mock('electron', () => ({ net: { fetch }, app: { getPath: () => '' } }));

/** An answer whose body breaks off while it arrives (a timeout, a dropped connection). */
function brokenOff(error: Error): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"data":'));
      controller.error(error);
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** What the query failed with, as the page reads it (null: no failure, the page says "unanswered"). */
async function failureOf(answer: Response | Error) {
  if (answer instanceof Error) fetch.mockRejectedValueOnce(answer);
  else fetch.mockResolvedValueOnce(answer);
  const error = await gqlQuery('query { tour }', {}).then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error, 'the query to fail').not.toBeNull();
  return readFailure(error);
}

describe('a GraphQL query (the macOS app’s TwitchError)', () => {
  beforeEach(() => fetch.mockReset());

  it('hands back the data', async () => {
    fetch.mockResolvedValueOnce(Response.json({ data: { user: { id: '1' } } }));
    await expect(gqlQuery('query { user { id } }', {})).resolves.toEqual({ user: { id: '1' } });
  });

  it('names Twitch’s status, its message, and an answer it cannot read', async () => {
    expect(await failureOf(new Response('', { status: 502 }))).toEqual({ kind: 'http', code: 502 });
    expect(await failureOf(Response.json({ errors: [{ message: 'service timeout' }] }))).toEqual({
      kind: 'graphQL',
      message: 'service timeout',
    });
    expect(await failureOf(new Response('<html>', { status: 200 }))).toEqual({ kind: 'invalidResponse' });
    expect(await failureOf(Response.json({ data: null }))).toEqual({ kind: 'invalidResponse' });
  });

  it('carries no failure when no answer came: no connection, or the body broke off while it arrived', async () => {
    expect(await failureOf(new TypeError('fetch failed'))).toBeNull();
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    expect(await failureOf(brokenOff(timeout))).toBeNull();
    expect(await failureOf(brokenOff(new Error('net::ERR_CONNECTION_RESET')))).toBeNull();
  });
});
