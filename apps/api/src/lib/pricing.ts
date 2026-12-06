import type { FareBreakdown, PricingRules } from '@app/shared';
import type { DB, Row } from '../db.ts';

const IST_OFFSET_MINUTES = 330; // India has no daylight saving, so a fixed offset is exact.

/** Hour of day (0-23) in India time. */
export function istHour(date: Date): number {
  const minutesOfDay = (date.getUTCHours() * 60 + date.getUTCMinutes() + IST_OFFSET_MINUTES) % 1440;
  return Math.floor(minutesOfDay / 60);
}

function isNightHour(hour: number, rules: PricingRules): boolean {
  const { nightStartHour: start, nightEndHour: end } = rules;
  if (start === end) return false; // no night window
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** True if any part of [start, start + minutes] falls in the night window. */
export function touchesNight(start: Date, minutes: number, rules: PricingRules): boolean {
  const STEP = 15; // the window is whole hours, so 15-minute steps cannot skip over it
  for (let m = 0; m < minutes; m += STEP) {
    if (isNightHour(istHour(new Date(start.getTime() + m * 60_000)), rules)) return true;
  }
  return isNightHour(istHour(new Date(start.getTime() + minutes * 60_000)), rules);
}

/** Fare for a trip of `minutes` starting at `start`. Used for both estimates and final fares. */
export function computeFare(rules: PricingRules, start: Date, minutes: number): FareBreakdown {
  const billable = Math.max(0, Math.ceil(minutes));
  const extraMinutes = Math.max(0, billable - rules.baseMinutes);
  const extraBlocks = Math.ceil(extraMinutes / rules.extraBlockMinutes);

  const basePaise = rules.baseFarePaise;
  const extraPaise = extraBlocks * rules.extraBlockPaise;
  const nightSurchargePaise = touchesNight(start, billable, rules) ? rules.nightSurchargePaise : 0;
  const totalPaise = basePaise + extraPaise + nightSurchargePaise;
  const commissionPaise = Math.round((totalPaise * rules.commissionBps) / 10_000);

  return {
    basePaise,
    extraPaise,
    nightSurchargePaise,
    totalPaise,
    commissionPaise,
    driverEarningPaise: totalPaise - commissionPaise,
  };
}

export function getPricingRules(db: DB): PricingRules {
  const r = db.prepare('SELECT * FROM pricing_rules WHERE id = 1').get() as Row;
  return {
    baseFarePaise: Number(r.base_fare_paise),
    baseMinutes: Number(r.base_minutes),
    extraBlockMinutes: Number(r.extra_block_minutes),
    extraBlockPaise: Number(r.extra_block_paise),
    nightSurchargePaise: Number(r.night_surcharge_paise),
    nightStartHour: Number(r.night_start_hour),
    nightEndHour: Number(r.night_end_hour),
    commissionBps: Number(r.commission_bps),
  };
}
