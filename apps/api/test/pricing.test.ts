import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PricingRules } from '@app/shared';
import { computeFare, istHour, touchesNight } from '../src/lib/pricing.ts';

const rules: PricingRules = {
  baseFarePaise: 35_000,
  baseMinutes: 120,
  extraBlockMinutes: 30,
  extraBlockPaise: 7_500,
  nightSurchargePaise: 20_000,
  nightStartHour: 22,
  nightEndHour: 6,
  commissionBps: 2_000,
};

// 10:00 IST = 04:30 UTC
const morningIst = new Date('2026-12-01T04:30:00Z');

test('istHour converts UTC to India time', () => {
  assert.equal(istHour(new Date('2026-12-01T04:30:00Z')), 10);
  assert.equal(istHour(new Date('2026-12-01T18:29:00Z')), 23);
  assert.equal(istHour(new Date('2026-12-01T18:30:00Z')), 0);
});

test('a trip within the base time costs the base fare', () => {
  const fare = computeFare(rules, morningIst, 90);
  assert.equal(fare.totalPaise, 35_000);
  assert.equal(fare.extraPaise, 0);
  assert.equal(fare.nightSurchargePaise, 0);
});

test('extra time is billed in whole blocks, rounded up', () => {
  assert.equal(computeFare(rules, morningIst, 121).extraPaise, 7_500); // 1 min over = 1 block
  assert.equal(computeFare(rules, morningIst, 150).extraPaise, 7_500);
  assert.equal(computeFare(rules, morningIst, 151).extraPaise, 15_000);
});

test('commission and driver earning add up to the fare', () => {
  const fare = computeFare(rules, morningIst, 200);
  assert.equal(fare.commissionPaise, Math.round(fare.totalPaise * 0.2));
  assert.equal(fare.commissionPaise + fare.driverEarningPaise, fare.totalPaise);
});

test('night surcharge applies if any part of the trip is in the night window', () => {
  const at2045Ist = new Date('2026-12-01T15:15:00Z');
  assert.equal(touchesNight(at2045Ist, 60, rules), false); // 20:45-21:45
  assert.equal(touchesNight(at2045Ist, 80, rules), true); // ends 22:05
  const at0300Ist = new Date('2026-11-30T21:30:00Z');
  assert.equal(touchesNight(at0300Ist, 60, rules), true);
  assert.equal(computeFare(rules, at0300Ist, 60).nightSurchargePaise, 20_000);
});

test('equal night start and end hours means no night window', () => {
  assert.equal(touchesNight(new Date('2026-11-30T21:30:00Z'), 60, { ...rules, nightStartHour: 0, nightEndHour: 0 }), false);
});
