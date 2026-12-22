export type BackupFrequencyValue =
  | 'HOURLY_6'
  | 'HOURLY_12'
  | 'DAILY'
  | 'WEEKLY'
  | 'MONTHLY';

function zonedParts(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const value = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour') % 24,
    minute: value('minute'),
    second: value('second'),
  };
}

function timeZoneOffsetMs(dateMs: number, timeZone: string): number {
  const parts = zonedParts(new Date(dateMs), timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - dateMs;
}

function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const firstOffset = timeZoneOffsetMs(guess, timeZone);
  let candidate = guess - firstOffset;
  const secondOffset = timeZoneOffsetMs(candidate, timeZone);
  if (secondOffset !== firstOffset) candidate = guess - secondOffset;
  return new Date(candidate);
}

function addDays(year: number, month: number, day: number, days: number) {
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
  };
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function parseExecutionTime(executionTime: string): {
  hour: number;
  minute: number;
} {
  const match = executionTime.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return { hour: 2, minute: 0 };
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/**
 * Returns the next scheduled run in UTC for the given local time zone.
 * Hourly frequencies run at fixed intervals from `from`.
 */
export function computeNextRun(
  frequency: BackupFrequencyValue,
  executionTime: string,
  timeZone: string,
  from: Date = new Date(),
): Date {
  if (frequency === 'HOURLY_6') {
    return new Date(from.getTime() + 6 * 60 * 60 * 1000);
  }
  if (frequency === 'HOURLY_12') {
    return new Date(from.getTime() + 12 * 60 * 60 * 1000);
  }
  const { hour, minute } = parseExecutionTime(executionTime);
  const local = zonedParts(from, timeZone);
  const todayCandidate = zonedTimeToUtc(
    local.year,
    local.month,
    local.day,
    hour,
    minute,
    timeZone,
  );

  if (frequency === 'DAILY') {
    if (todayCandidate.getTime() > from.getTime()) return todayCandidate;
    const next = addDays(local.year, local.month, local.day, 1);
    return zonedTimeToUtc(next.year, next.month, next.day, hour, minute, timeZone);
  }
  if (frequency === 'WEEKLY') {
    if (todayCandidate.getTime() > from.getTime()) return todayCandidate;
    const next = addDays(local.year, local.month, local.day, 7);
    return zonedTimeToUtc(next.year, next.month, next.day, hour, minute, timeZone);
  }
  // MONTHLY
  if (todayCandidate.getTime() > from.getTime()) return todayCandidate;
  let nextMonth = local.month + 1;
  let nextYear = local.year;
  if (nextMonth > 12) {
    nextMonth = 1;
    nextYear += 1;
  }
  const lastDayOfMonth = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const nextDay = Math.min(local.day, lastDayOfMonth);
  return zonedTimeToUtc(nextYear, nextMonth, nextDay, hour, minute, timeZone);
}

export function retentionClassForFrequency(
  frequency: BackupFrequencyValue,
): 'DAILY' | 'WEEKLY' | 'MONTHLY' {
  if (frequency === 'WEEKLY') return 'WEEKLY';
  if (frequency === 'MONTHLY') return 'MONTHLY';
  return 'DAILY';
}
