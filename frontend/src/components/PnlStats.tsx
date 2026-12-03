import { useState, type ReactNode } from "react";
import type { PnlReport } from "../types/pnl";
import type { TradingDay } from "../types/stats";
import { useSetTradingDay, useTradingDays } from "../hooks/useTradingDays";
import { formatNum } from "../utils/format";

/** Crypto trades every day of the year, so a year is 365 possible trading days. */
const DAYS_PER_YEAR = 365;

function n(s: string | null | undefined): number | null {
  if (s == null || s === "") return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

function pct(r: number | null, decimals = 2): string {
  if (r == null || !Number.isFinite(r)) return "—";
  const out = `${formatNum(r * 100, decimals)}%`;
  return r > 0 ? `+${out}` : out;
}

function color(r: number | null): string {
  if (r == null || Math.abs(r) < 1e-12) return "text-white/90";
  return r > 0 ? "text-emerald-400" : "text-red-400";
}

/** "2026-11-10" -> "Nov 10". The string is already a Colorado day: format it as-is. */
function day(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  if (isNaN(d.getTime()) || isNaN(last.getTime())) return out;
  while (d <= last && out.length < 3660) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Amounts in several quote currencies can't be added up: one line each. */
function PerCcy({ amounts, decimals = 2 }: { amounts: Record<string, number>; decimals?: number }) {
  const rows = Object.entries(amounts).sort(([a], [b]) => a.localeCompare(b));
  if (rows.length === 0) return <>—</>;
  return (
    <>
      {rows.map(([ccy, v]) => (
        <div key={ccy}>
          {formatNum(v, decimals)} <span className="text-xs font-normal text-white/40">{ccy}</span>
        </div>
      ))}
    </>
  );
}

function Stat({ label, children, sub, title }: { label: string; children: ReactNode; sub?: ReactNode; title?: string }) {
  return (
    <div className="bg-white/[0.03] border border-white/5 rounded-lg px-4 py-3" title={title}>
      <div className="text-[10px] uppercase tracking-widest text-white/30 mb-1">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{children}</div>
      {sub && <div className="mt-1 text-[10px] text-white/40">{sub}</div>}
    </div>
  );
}

/** Totals over every pair in the RMU report: fills, traded notional and fees. */
function tradeTotals(report: PnlReport) {
  let trades = 0;
  const volume: Record<string, number> = {};
  const fees: Record<string, number> = {};
  let volumeMissing = false;
  for (const g of report.groups) {
    trades += g.fills;
    const t = g.traded;
    if (!t) {
      if (g.fills > 0) volumeMissing = true;
      continue;
    }
    const v = (n(t.buy.qty) ?? 0) * (n(t.buy.avg_px) ?? 0) + (n(t.sell.qty) ?? 0) * (n(t.sell.avg_px) ?? 0);
    volume[g.quote_ccy] = (volume[g.quote_ccy] ?? 0) + v;
  }
  for (const [ccy, t] of Object.entries(report.totals)) {
    const f = n(t.fees);
    if (f != null) fees[ccy] = f;
  }
  return { trades, volume, fees, volumeMissing };
}

/** Return on the capital we started with: PnL / (NAV now − PnL). */
function totalReturn(report: PnlReport) {
  const pnl = n(report.total?.pnl);
  const nav = n(report.portfolio?.nav);
  const ccy = report.total?.ccy;
  if (pnl == null || nav == null || !ccy) return { r: null, why: "Needs total PnL and portfolio NAV from the RMU" };
  if (report.portfolio?.quote_ccy !== ccy) {
    return { r: null, why: `Total PnL is in ${ccy} but NAV is in ${report.portfolio?.quote_ccy}` };
  }
  const startNav = nav - pnl;
  if (startNav <= 0) return { r: null, why: "Starting NAV (NAV − PnL) is not positive" };
  return { r: pnl / startNav, pnl, startNav, ccy, why: null };
}

function Calendar({ start, today, days, editing }: { start: string; today: string; days: TradingDay[]; editing: boolean }) {
  const set = useSetTradingDay();
  const byDate = new Map(days.map((d) => [d.date, d]));
  return (
    <div>
      <div className="flex flex-wrap gap-1">
        {daysBetween(start, today).map((iso) => {
          const d = byDate.get(iso);
          const cls = !d
            ? "bg-white/[0.04] border-white/10 text-white/30"
            : d.source === "recorded"
              ? "bg-emerald-400/20 border-emerald-400/40 text-emerald-200"
              : "bg-sky-400/20 border-sky-400/40 text-sky-200";
          const what = !d
            ? "no bot seen running"
            : d.source === "recorded"
              ? `bot running: ${d.markets.join(", ")}`
              : "added by hand";
          return (
            <button
              key={iso}
              type="button"
              disabled={!editing || set.isPending}
              onClick={() => set.mutate({ date: iso, on: !d })}
              title={`${day(iso)}: ${what}${editing ? ` · click to ${d ? "remove" : "add"}` : ""}`}
              className={`w-11 rounded border px-1 py-0.5 text-[10px] tabular-nums ${cls} ${
                editing ? "cursor-pointer hover:border-white/50" : "cursor-default"
              }`}
            >
              {day(iso)}
            </button>
          );
        })}
      </div>
      {set.error && <div className="mt-1 text-[10px] text-red-400">{set.error.message}</div>}
    </div>
  );
}

export function PnlStats({ report }: { report: PnlReport }) {
  const td = useTradingDays();
  const [editing, setEditing] = useState(false);
  const log = td.data;

  const { trades, volume, fees, volumeMissing } = tradeTotals(report);
  const ret = totalReturn(report);
  const tradingDays = log?.trading_days ?? 0;
  const startLabel = log ? day(log.start) : "Nov 10";

  let annual: number | null = null;
  let simple: number | null = null;
  if (ret.r != null && tradingDays > 0 && ret.r > -1) {
    annual = Math.pow(1 + ret.r, DAYS_PER_YEAR / tradingDays) - 1;
    simple = ret.r * (DAYS_PER_YEAR / tradingDays);
  }
  const daily = ret.r != null && tradingDays > 0 && ret.r > -1 ? Math.pow(1 + ret.r, 1 / tradingDays) - 1 : null;

  // The RMU counts each pair from when it opened; say so if that's after the start date.
  const opened = report.groups.map((g) => g.opened_at?.slice(0, 10)).filter((s): s is string => !!s).sort();
  const lateOpen = log && opened.length > 0 && opened[0] > log.start ? opened[0] : null;

  return (
    <>
      <div className="mt-8 mb-2 flex items-baseline gap-3">
        <h3 className="text-[10px] font-medium uppercase tracking-widest text-white/40">Stats</h3>
        <span className="text-[10px] text-white/30">since {startLabel}</span>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Stat label="Total trades" sub={`fills across ${report.groups.length} pair${report.groups.length === 1 ? "" : "s"}`}>
          {formatNum(trades, 0)}
        </Stat>
        <Stat
          label={`Total volume${volumeMissing ? " · incomplete" : ""}`}
          sub="buy + sell notional"
          title={volumeMissing ? "This RMU doesn't report traded size for every pair, so some volume is missing" : undefined}
        >
          <PerCcy amounts={volume} />
        </Stat>
        <Stat
          label="Total fees paid"
          sub={
            report.groups.some((g) => Object.keys(g.unconverted_fees ?? {}).length > 0)
              ? "excludes unconverted fees (see warnings)"
              : "in each pair's quote currency"
          }
        >
          <PerCcy amounts={fees} />
        </Stat>
        <Stat
          label={`Return since ${startLabel}`}
          title={ret.why ?? undefined}
          sub={
            ret.r != null
              ? `${ret.pnl! > 0 ? "+" : ""}${formatNum(ret.pnl!, 2)} on ${formatNum(ret.startNav!, 2)} ${ret.ccy} start NAV`
              : ret.why
          }
        >
          <span className={color(ret.r)}>{pct(ret.r)}</span>
        </Stat>
        <Stat
          label="Projected yearly return"
          title={`Compounded: (1 + return)^(${DAYS_PER_YEAR} / trading days) − 1`}
          sub={
            tradingDays > 0
              ? `${tradingDays} trading day${tradingDays === 1 ? "" : "s"} · ${pct(daily, 3)}/day · simple ${pct(simple)}`
              : td.isLoading ? "loading trading days…" : "no trading days yet"
          }
        >
          <span className={color(annual)}>{pct(annual)}</span>
        </Stat>
      </div>

      {/* Trading days */}
      <div className="mt-4 rounded-lg border border-white/5 bg-white/[0.02] px-4 py-3">
        <div className="mb-2 flex flex-wrap items-center gap-3 text-[11px]">
          <span className="text-[10px] uppercase tracking-widest text-white/30">Trading days</span>
          {log && (
            <span className="text-white/70 tabular-nums">
              {log.trading_days} of {log.calendar_days} days
            </span>
          )}
          {log &&
            (log.check_error ? (
              <span className="text-amber-400/90" title={log.check_error}>
                can&apos;t see the bots with your sign-in ({log.check_error.slice(0, 80)})
              </span>
            ) : log.running_now.length > 0 ? (
              <span className="text-emerald-400/80">running now: {log.running_now.join(", ")}</span>
            ) : (
              <span className="text-white/40">no bot running now</span>
            ))}
          <div className="flex-1" />
          <span className="flex items-center gap-1 text-[10px] text-white/40">
            <span className="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-400/40" /> bot seen running
            <span className="ml-2 inline-block w-2.5 h-2.5 rounded-sm bg-sky-400/40" /> added by hand
          </span>
          <button
            onClick={() => setEditing((v) => !v)}
            className={`border rounded-md px-3 py-1 transition-colors cursor-pointer ${
              editing ? "border-sky-400/40 text-sky-200" : "border-white/10 text-white/40 hover:text-white/70"
            }`}
          >
            {editing ? "Done" : "Edit days"}
          </button>
        </div>
        {td.error && !log ? (
          <div className="text-xs text-red-400/80">Couldn&apos;t load trading days: {td.error.message}</div>
        ) : log ? (
          <Calendar start={log.start} today={log.today} days={log.days} editing={editing} />
        ) : (
          <div className="text-xs text-white/30">Loading…</div>
        )}
      </div>

      <p className="mt-3 text-[10px] text-white/30">
        Trades, volume and fees cover every fill the RMU has counted since each pair opened
        {lateOpen ? ` (the earliest pair opened ${day(lateOpen)}, after ${startLabel})` : ""}. Return = total PnL ÷ starting NAV,
        where starting NAV = NAV now − total PnL; deposits or withdrawals since then would skew it. A trading day is a {log?.timezone ?? "Colorado"} calendar
        day on which at least one bot under Bot Monitor was running: the terminal notes it whenever Bot Monitor or this page looks at the
        bots, and every 5 minutes while anyone is signed in. Days before recording began, or when nobody was signed in, can be added with
        Edit days. Projected yearly compounds the average return per trading day over {DAYS_PER_YEAR} days (bots running every day);
        &quot;simple&quot; scales it without compounding. A projection from a few weeks of data is a rough guide, not a forecast.
      </p>
    </>
  );
}
