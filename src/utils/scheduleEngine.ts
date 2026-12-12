export interface ComputedScheduleSlot {
  slotIndex: number;
  dayOffset: number;
  dateYmd: string;
  timeHm: string;
  utcIso: string;
  localSlotLabel: string;
}

const DEFAULT_SLOT_PRESETS = [
  '09:30',
  '18:30',
  '13:00',
  '21:00',
  '11:00',
  '15:30',
  '08:00',
  '17:00',
  '20:00',
  '22:00',
];

export const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

export function detectBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function getTodayYmdInTimezone(timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function buildDefaultDailyTimeSlots(
  postsPerDay: number,
  existingSlots: string[] = []
): string[] {
  const count = Math.max(1, Math.min(10, Math.floor(postsPerDay)));
  const result: string[] = [];
  for (let i = 0; i < count; i++) {
    const prev = existingSlots[i];
    if (prev && /^\d{2}:\d{2}$/.test(prev)) {
      result.push(prev);
    } else {
      result.push(DEFAULT_SLOT_PRESETS[i] || '12:00');
    }
  }
  return result;
}

export function addDaysToYmd(dateYmd: string, days: number): string {
  const [y, m, d] = dateYmd.split('-').map((n) => Number(n));
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Converts a local wall-clock date (YYYY-MM-DD) + time (HH:mm) in an IANA timezone
 * into an accurate UTC ISO-8601 timestamp using Intl.DateTimeFormat parts.
 */
export function computeZonedUtcIso(
  dateYmd: string,
  timeHm: string,
  timeZone: string
): { utcIso: string; localSlotLabel: string } {
  const [year, month, day] = dateYmd.split('-').map((n) => Number(n));
  const [hour, minute] = timeHm.split(':').map((n) => Number(n));

  const targetUtcAsLocal = Date.UTC(
    year || 2026,
    (month || 1) - 1,
    day || 1,
    hour || 0,
    minute || 0,
    0
  );

  let guessMs = targetUtcAsLocal;

  try {
    const dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

    // Two refinement passes resolve DST transitions and half-hour offsets accurately
    for (let pass = 0; pass < 3; pass++) {
      const parts = dtf.formatToParts(new Date(guessMs));
      const py = Number(parts.find((p) => p.type === 'year')?.value);
      const pm = Number(parts.find((p) => p.type === 'month')?.value);
      const pd = Number(parts.find((p) => p.type === 'day')?.value);
      const rawPh = Number(parts.find((p) => p.type === 'hour')?.value);
      const ph = rawPh === 24 ? 0 : rawPh;
      const pmin = Number(parts.find((p) => p.type === 'minute')?.value);
      const psec = Number(parts.find((p) => p.type === 'second')?.value);

      const formattedUtcMs = Date.UTC(py, pm - 1, pd, ph, pmin, psec);
      const diffMs = targetUtcAsLocal - formattedUtcMs;
      if (Math.abs(diffMs) < 1000) break;
      guessMs += diffMs;
    }
  } catch {
    // Fallback to direct UTC if an unsupported timezone string is passed
  }

  const utcDate = new Date(guessMs);
  let shortDisplay = `${dateYmd} · ${timeHm}`;
  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone,
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(utcDate);
    shortDisplay = `${formatted} (${timeZone})`;
  } catch {
    shortDisplay = `${dateYmd} ${timeHm} (${timeZone})`;
  }

  return {
    utcIso: utcDate.toISOString(),
    localSlotLabel: shortDisplay,
  };
}

export function assignBulkScheduleSlots(params: {
  itemsCount: number;
  startDateYmd: string;
  dailyTimeSlots: string[];
  timezone: string;
  skipPastSlots?: boolean;
  nowMs?: number;
}): ComputedScheduleSlot[] {
  const {
    itemsCount,
    startDateYmd,
    dailyTimeSlots,
    timezone,
    skipPastSlots = true,
    nowMs = Date.now(),
  } = params;

  if (itemsCount <= 0 || dailyTimeSlots.length === 0) return [];

  const sortedSlots = dailyTimeSlots
    .map((t, idx) => ({
      timeHm: /^\d{2}:\d{2}$/.test(t) ? t : '09:30',
      slotIndex: idx + 1,
    }))
    .sort((a, b) => a.timeHm.localeCompare(b.timeHm));

  const assigned: ComputedScheduleSlot[] = [];
  const minFutureMs = nowMs + 90 * 1000;
  let dayOffset = 0;
  let safetyDays = 0;

  while (assigned.length < itemsCount && safetyDays < 365) {
    const dateYmd = addDaysToYmd(startDateYmd, dayOffset);
    for (let sIdx = 0; sIdx < sortedSlots.length; sIdx++) {
      if (assigned.length >= itemsCount) break;
      const slot = sortedSlots[sIdx];
      const { utcIso, localSlotLabel } = computeZonedUtcIso(
        dateYmd,
        slot.timeHm,
        timezone
      );
      if (skipPastSlots && Date.parse(utcIso) < minFutureMs) {
        continue;
      }
      assigned.push({
        slotIndex: sIdx + 1,
        dayOffset,
        dateYmd,
        timeHm: slot.timeHm,
        utcIso,
        localSlotLabel,
      });
    }
    dayOffset += 1;
    safetyDays += 1;
  }

  return assigned;
}
