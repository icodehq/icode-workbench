const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
}

interface TimeFormatters {
  time: Intl.DateTimeFormat
  dateTime: Intl.DateTimeFormat
  dateTimeWithYear: Intl.DateTimeFormat
  full: Intl.DateTimeFormat
}

const cachedFormatters = new Map<string, TimeFormatters>()

/**
 * resolvedOptions() constructs an Intl.DateTimeFormat on every call. Transcript
 * rows format timestamps on render, so resolve the zone once instead of paying
 * that cost for every row on every streaming update.
 */
let cachedTimeZone: string | undefined

function resolvedTimeZone(): string {
  if (cachedTimeZone === undefined) {
    cachedTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  }
  return cachedTimeZone
}

function formattersFor(locale: string | undefined): TimeFormatters {
  const timeZone = resolvedTimeZone()
  const key = `${locale ?? ''}\u0000${timeZone}`
  const cached = cachedFormatters.get(key)
  if (cached !== undefined) return cached
  const dateOptions: Intl.DateTimeFormatOptions = {
    ...TIME_FORMAT,
    timeZone,
    month: 'short',
    day: 'numeric',
  }
  const created: TimeFormatters = {
    time: new Intl.DateTimeFormat(locale, { ...TIME_FORMAT, timeZone }),
    dateTime: new Intl.DateTimeFormat(locale, dateOptions),
    dateTimeWithYear: new Intl.DateTimeFormat(locale, { ...dateOptions, year: 'numeric' }),
    full: new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'long', timeZone }),
  }
  cachedFormatters.set(key, created)
  return created
}

/** A compact time label for a transcript row, preserving the full date for its tooltip. */
export function formatChatMessageTime(
  date: Date,
  locale: string | undefined,
  now: Date = new Date(),
  yesterday?: (time: string) => string,
): string {
  const formatters = formattersFor(locale)
  if (date.toDateString() === now.toDateString()) return formatters.time.format(date)
  if (yesterday !== undefined) {
    const dayBefore = new Date(now)
    dayBefore.setDate(now.getDate() - 1)
    if (date.toDateString() === dayBefore.toDateString()) {
      return yesterday(formatters.time.format(date))
    }
  }
  return date.getFullYear() === now.getFullYear()
    ? formatters.dateTime.format(date)
    : formatters.dateTimeWithYear.format(date)
}

export function formatChatMessageFullTime(date: Date, locale: string | undefined): string {
  return formattersFor(locale).full.format(date)
}
