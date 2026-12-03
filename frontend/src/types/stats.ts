/**
 * The terminal's trading-day log (backend/trading_days.py, GET /stats/trading-days):
 * the days, in Colorado time, on which at least one bot under Bot Monitor ran.
 */
export interface TradingDay {
  /** YYYY-MM-DD, Colorado time. */
  date: string;
  /** "recorded": a bot was seen running. "manual": added by hand (backfill). */
  source: "recorded" | "manual";
  /** Markets seen running that day (empty for a manual day). */
  markets: string[];
}

export interface TradingDays {
  /** First day counted (returns are measured from here). */
  start: string;
  today: string;
  timezone: string;
  calendar_days: number;
  trading_days: number;
  days: TradingDay[];
  last_check: string | null;
  running_now: string[];
  /** Why the bot check on this request failed, if it did. The log is still current. */
  check_error: string | null;
}
