import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignBulkScheduleSlots,
  buildDefaultDailyTimeSlots,
  computeZonedUtcIso,
} from './scheduleEngine';

test('buildDefaultDailyTimeSlots scales slots cleanly and preserves custom edits', () => {
  const two = buildDefaultDailyTimeSlots(2);
  assert.deepEqual(two, ['09:30', '18:30']);

  const customized = buildDefaultDailyTimeSlots(3, ['08:15', '20:45']);
  assert.deepEqual(customized, ['08:15', '20:45', '13:00']);

  const reduced = buildDefaultDailyTimeSlots(1, ['08:15', '20:45']);
  assert.deepEqual(reduced, ['08:15']);
});

test('computeZonedUtcIso converts Asia/Kolkata (+05:30) wall-clock time accurately to UTC', () => {
  const { utcIso } = computeZonedUtcIso('2026-12-15', '09:30', 'Asia/Kolkata');
  assert.equal(utcIso, '2026-12-15T04:00:00.000Z');
});

test('assignBulkScheduleSlots distributes posts chronologically across N daily slots and skips past slots', () => {
  // Now is 2026-12-15 10:00 UTC (15:30 IST). 09:30 IST has passed, 18:30 IST (13:00 UTC) is still ahead.
  const nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const assigned = assignBulkScheduleSlots({
    itemsCount: 4,
    startDateYmd: '2026-12-15',
    dailyTimeSlots: ['18:30', '09:30'],
    timezone: 'Asia/Kolkata',
    skipPastSlots: true,
    nowMs,
  });

  assert.equal(assigned.length, 4);
  assert.equal(assigned[0].utcIso, '2026-12-15T13:00:00.000Z'); // Dec 15 18:30 IST
  assert.equal(assigned[1].utcIso, '2026-12-16T04:00:00.000Z'); // Dec 16 09:30 IST
  assert.equal(assigned[2].utcIso, '2026-12-16T13:00:00.000Z'); // Dec 16 18:30 IST
  assert.equal(assigned[3].utcIso, '2026-12-17T04:00:00.000Z'); // Dec 17 09:30 IST
});
