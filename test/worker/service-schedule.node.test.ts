import { describe, expect, it } from "bun:test";
import {
  DEFAULT_SERVICE_TIMEZONE,
  DEFAULT_SUNDAY_ROLLOVER_HOUR,
  parseRolloverHour,
  resolveEffectiveServiceDate,
} from "../../src/worker/service-schedule.js";

describe("service-schedule automatic Sunday rollover", () => {
  it("stays on the current Sunday before the parish rollover hour and advances after it", () => {
    const opts = { timeZone: "America/Los_Angeles", sundayRolloverHour: 18 };
    // Sunday Dec 13, 2026 at 09:30 PST (before worship)
    expect(resolveEffectiveServiceDate(new Date("2026-12-13T17:30:00Z"), opts)).toBe("2026-12-13");
    // Sunday Dec 13, 2026 at 17:59 PST (one minute before rollover)
    expect(resolveEffectiveServiceDate(new Date("2026-12-14T01:59:00Z"), opts)).toBe("2026-12-13");
    // Sunday Dec 13, 2026 at 18:00 PST (rollover cutoff -> Monday Dec 14)
    expect(resolveEffectiveServiceDate(new Date("2026-12-14T02:00:00Z"), opts)).toBe("2026-12-14");
    // Sunday Dec 13, 2026 at 23:30 PST
    expect(resolveEffectiveServiceDate(new Date("2026-12-14T07:30:00Z"), opts)).toBe("2026-12-14");
  });

  it("keeps weekday evening feast services active through 23:59 local time", () => {
    const opts = { timeZone: "America/Los_Angeles", sundayRolloverHour: 18 };
    // Thursday Dec 24, 2026 (Christmas Eve) at 20:30 PST -> stays Dec 24
    expect(resolveEffectiveServiceDate(new Date("2026-12-25T04:30:00Z"), opts)).toBe("2026-12-24");
    // Thursday Dec 24, 2026 at 23:59 PST -> stays Dec 24
    expect(resolveEffectiveServiceDate(new Date("2026-12-25T07:59:00Z"), opts)).toBe("2026-12-24");
    // Friday Dec 25, 2026 at 00:01 PST -> advances to Dec 25
    expect(resolveEffectiveServiceDate(new Date("2026-12-25T08:01:00Z"), opts)).toBe("2026-12-25");
  });

  it("handles month-end, year-end, and DST transition Sundays cleanly", () => {
    const opts = { timeZone: "America/Los_Angeles", sundayRolloverHour: 18 };
    // Sunday Nov 30, 2025 at 18:30 PST -> rolls across month boundary to Dec 1
    expect(resolveEffectiveServiceDate(new Date("2025-12-01T02:30:00Z"), opts)).toBe("2025-12-01");
    // Sunday Dec 31, 2023 at 19:00 PST -> rolls across year boundary to 2024-01-01
    expect(resolveEffectiveServiceDate(new Date("2024-01-01T03:00:00Z"), opts)).toBe("2024-01-01");
    // Sunday Mar 8, 2026 (DST spring-forward in America/Los_Angeles, PDT = UTC-7)
    // 17:59 PDT = 00:59Z Mar 9; 18:00 PDT = 01:00Z Mar 9
    expect(resolveEffectiveServiceDate(new Date("2026-03-09T00:59:00Z"), opts)).toBe("2026-03-08");
    expect(resolveEffectiveServiceDate(new Date("2026-03-09T01:00:00Z"), opts)).toBe("2026-03-09");
    // Sunday Nov 1, 2026 (DST fall-back in America/Los_Angeles, PST = UTC-8)
    // 17:59 PST = 01:59Z Nov 2; 18:00 PST = 02:00Z Nov 2
    expect(resolveEffectiveServiceDate(new Date("2026-11-02T01:59:00Z"), opts)).toBe("2026-11-01");
    expect(resolveEffectiveServiceDate(new Date("2026-11-02T02:00:00Z"), opts)).toBe("2026-11-02");
  });

  it("supports sundayRolloverHour=24 (midnight only) and safe fallbacks for invalid config", () => {
    expect(parseRolloverHour(undefined)).toBe(DEFAULT_SUNDAY_ROLLOVER_HOUR);
    expect(parseRolloverHour("15")).toBe(15);
    expect(parseRolloverHour("24")).toBe(24);
    expect(parseRolloverHour("99")).toBe(DEFAULT_SUNDAY_ROLLOVER_HOUR);
    expect(parseRolloverHour("abc")).toBe(DEFAULT_SUNDAY_ROLLOVER_HOUR);

    // sundayRolloverHour = 24 keeps Sunday active at 23:00 local time
    expect(
      resolveEffectiveServiceDate(new Date("2026-12-14T07:00:00Z"), {
        timeZone: DEFAULT_SERVICE_TIMEZONE,
        sundayRolloverHour: 24,
      }),
    ).toBe("2026-12-13");

    // Invalid timezone falls back to DEFAULT_SERVICE_TIMEZONE without throwing
    expect(
      resolveEffectiveServiceDate(new Date("2026-12-14T02:00:00Z"), {
        timeZone: "Not/A_Valid_Zone",
        sundayRolloverHour: 18,
      }),
    ).toBe("2026-12-14");
  });
});
