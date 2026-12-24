import { describe, expect, it } from 'vitest';
import { disabledFeatures, hasHeader, withoutHeader } from '@shared/network';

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
  it('are found by their header, however it is spelled', () => {
    expect(hasHeader({ ETag: ['x'], 'Set-Cookie': ['a=1'] }, 'set-cookie')).toBe(true);
    expect(hasHeader({ 'SET-COOKIE': ['a=1'] }, 'set-cookie')).toBe(true);
    expect(hasHeader({ 'X-Set-Cookie': ['a=1'] }, 'set-cookie')).toBe(false);
  });

  it('leave with their header, however it is spelled, and nothing else does', () => {
    const headers = { Cookie: 'a=1', cookie: 'b=2', COOKIE: 'c=3', 'X-Cookie': 'kept', Accept: '*/*' };
    expect(withoutHeader(headers, 'cookie')).toEqual({ 'X-Cookie': 'kept', Accept: '*/*' });
    expect(withoutHeader({ 'Set-Cookie': ['a=1', 'b=2'], 'set-cookie': ['c=3'], ETag: ['x'] }, 'set-cookie')).toEqual({
      ETag: ['x'],
    });
    expect(withoutHeader({ Accept: '*/*' }, 'cookie')).toEqual({ Accept: '*/*' });
  });
});
