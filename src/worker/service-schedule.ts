export const DEFAULT_SERVICE_TIMEZONE = "America/Los_Angeles";
export const DEFAULT_SUNDAY_ROLLOVER_HOUR = 18;

export interface ServiceScheduleOptions {
  timeZone?: string;
  sundayRolloverHour?: number;
}

/**
 * Resolves the active service_set id using date-first automatic Sunday rollover:
 *  1. Earliest upcoming service on or after effectiveDate (?1), preferring is_current=1 on ties.
 *  2. If no upcoming service exists, fall back to the pinned is_current=1 service.
 *  3. Final fallback to the most recent service_date so Home never goes blank.
 *
 * Each scalar subquery hits a covering index (idx_service_sets_date_cover /
 * idx_service_sets_current_cover) with zero table scans.
 */
export const ACTIVE_SERVICE_SET_ID_SQL = `COALESCE(
  (
    SELECT id FROM service_sets
    WHERE service_date >= ?1
    ORDER BY service_date ASC, is_current DESC, id DESC
    LIMIT 1
  ),
  (
    SELECT id FROM service_sets
    WHERE is_current = 1
    ORDER BY service_date DESC, id DESC
    LIMIT 1
  ),
  (
    SELECT id FROM service_sets
    WHERE is_current = 0
    ORDER BY service_date DESC, id DESC
    LIMIT 1
  )
)`;

export function parseRolloverHour(raw: string | number | undefined): number {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 24) {
    return raw;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 24) {
      return parsed;
    }
  }
  return DEFAULT_SUNDAY_ROLLOVER_HOUR;
}

function createFormatter(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: DEFAULT_SERVICE_TIMEZONE,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    });
  }
}

function addCalendarDays(year: number, month: number, day: number, deltaDays: number): string {
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = String(shifted.getUTCFullYear()).padStart(4, "0");
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Computes the parish-local effective YYYY-MM-DD cutoff date for "This Sunday" selection.
 *
 * - On Sundays at or after `sundayRolloverHour` (default 18:00 local time), advances by +1 day
 *   so Sunday morning/afternoon worship stays pinned to today's service while Sunday evening
 *   rolls smoothly into next week's service if already published.
 * - On Mon–Sat (including weekday evening feast services like Christmas Eve or Good Friday),
 *   stays on the current local calendar day until midnight.
 */
export function resolveEffectiveServiceDate(
  now: Date = new Date(),
  options: ServiceScheduleOptions = {},
): string {
  const timeZone =
    typeof options.timeZone === "string" && options.timeZone.trim().length > 0
      ? options.timeZone.trim()
      : DEFAULT_SERVICE_TIMEZONE;
  const sundayRolloverHour = parseRolloverHour(options.sundayRolloverHour);

  const parts = createFormatter(timeZone).formatToParts(now);
  let weekday = "";
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;

  for (const part of parts) {
    if (part.type === "weekday") weekday = part.value;
    else if (part.type === "year") year = Number.parseInt(part.value, 10);
    else if (part.type === "month") month = Number.parseInt(part.value, 10);
    else if (part.type === "day") day = Number.parseInt(part.value, 10);
    else if (part.type === "hour") {
      const h = Number.parseInt(part.value, 10);
      hour = h === 24 ? 0 : h;
    }
  }

  const shouldAdvanceAfterSundayService = weekday === "Sun" && hour >= sundayRolloverHour;
  return addCalendarDays(year, month, day, shouldAdvanceAfterSundayService ? 1 : 0);
}
