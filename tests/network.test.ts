import { describe, expect, it } from 'vitest';
import { disabledFeatures } from '@shared/network';

describe('the features switched off at start', () => {
  const reports = ['Reporting', 'NetworkErrorLogging'];

  it('are named when nothing else is switched off', () => {
    expect(disabledFeatures('', reports)).toBe('Reporting,NetworkErrorLogging');
  });

  it('keep what was switched off before, each once', () => {
    expect(disabledFeatures('Translate,Reporting', reports)).toBe('Translate,Reporting,NetworkErrorLogging');
  });
});
