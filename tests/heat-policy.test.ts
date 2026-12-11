import { describe, expect, test } from 'vitest';
import { DEFAULT_POLICY, decideMute, decay, heatFor, lowestTier } from '../src/services/heat-policy.js';

const P = DEFAULT_POLICY;

describe('heat weights', () => {
  test('each tier is worth its configured amount', () => {
    expect(heatFor('softword', P)).toBe(5);
    expect(heatFor('badword', P)).toBe(10);
    expect(heatFor('banword', P)).toBe(20);
  });
});

describe('the hysteresis band', () => {
  test('mutes on crossing up, not at the threshold', () => {
    expect(decideMute(51, false, P)).toBe('mute');
    expect(decideMute(50, false, P)).toBe('hold');
  });
  test('holds everywhere inside the band', () => {
    expect(decideMute(30, true, P)).toBe('hold');
    expect(decideMute(11, true, P)).toBe('hold');
  });
  test('unmutes only at or below the lower threshold', () => {
    expect(decideMute(10, true, P)).toBe('unmute');
    expect(decideMute(0, true, P)).toBe('unmute');
  });
  test('never re-mutes a member already muted', () => {
    expect(decideMute(90, true, P)).toBe('hold');
  });
});

describe('decay', () => {
  test('loses its rate per hour', () => {
    expect(decay(50, 3_600_000, P)).toBe(45);
  });
  test('never goes negative, and an idle member is at zero', () => {
    expect(decay(3, 36_000_000, P)).toBe(0);
    expect(decay(0, 3_600_000, P)).toBe(0);
  });
});

describe('tier resolution', () => {
  test('the mildest tier a message breaks is the one it is judged by', () => {
    expect(lowestTier(['banword', 'softword'])).toBe('softword');
    expect(lowestTier([])).toBeNull();
  });
});
