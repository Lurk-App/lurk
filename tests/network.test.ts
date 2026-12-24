import { describe, expect, it } from 'vitest';
import { cookieAddress, disabledFeatures, withoutHeader } from '@shared/network';

describe('the features switched off at start', () => {
  const reports = ['Reporting', 'NetworkErrorLogging'];

  it('are named when nothing else is switched off', () => {
    expect(disabledFeatures('', reports)).toBe('Reporting,NetworkErrorLogging');
  });

  it('keep what was switched off before, each once', () => {
    expect(disabledFeatures('Translate,Reporting', reports)).toBe('Translate,Reporting,NetworkErrorLogging');
  });
});

describe('cookies', () => {
  it('leave with their header, however it is spelled, and nothing else does', () => {
    const headers = { Cookie: 'a=1', cookie: 'b=2', COOKIE: 'c=3', 'X-Cookie': 'kept', Accept: '*/*' };
    expect(withoutHeader(headers, 'cookie')).toEqual({ 'X-Cookie': 'kept', Accept: '*/*' });
    expect(withoutHeader({ 'Set-Cookie': ['a=1', 'b=2'], 'set-cookie': ['c=3'], ETag: ['x'] }, 'set-cookie')).toEqual({
      ETag: ['x'],
    });
    expect(withoutHeader({ Accept: '*/*' }, 'cookie')).toEqual({ Accept: '*/*' });
  });

  it('are removed by the address they belong to', () => {
    expect(cookieAddress({ secure: true, domain: '.twitch.tv', path: '/gql' })).toBe('https://twitch.tv/gql');
    expect(cookieAddress({ secure: false, domain: 'www.twitch.tv', path: '/' })).toBe('http://www.twitch.tv/');
  });
});
