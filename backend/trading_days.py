"""Trading days: the days on which at least one speedbyte bot was running.

Nothing upstream keeps this history: the gateway's `list_markets` says only
whether each bot is running *now*. So the terminal writes it down itself, as
a small JSON file that outlives restarts and deploys:

* **Recorded** days come from every look at the bots: each time Bot Monitor
  polls `GET /bots`, each time the Stats panel loads, and from a background
  check every few minutes (`run_recorder`) while anyone is signed in. If any
  market is running, today is a trading day.
* **Manual** days are added by a trader from the Stats panel, to fill in days
  before recording started (or when nobody was signed in).

A "day" is a calendar day in Colorado time (America/Denver), the club's day.

The file lives in `TERMINAL_DATA_DIR` (default `backend/data/`). In
production that is `/srv/cuq-terminal/data`, set by the systemd unit, so it
survives deploys: each release is a fresh directory.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import tempfile
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Iterable

try:
    from zoneinfo import ZoneInfo

    CLUB_TZ = ZoneInfo("America/Denver")
except Exception:  # no tz database on this host: fall back to UTC
    CLUB_TZ = timezone.utc

logger = logging.getLogger(__name__)

#: The day returns are counted from. Override with TERMINAL_STATS_START.
DEFAULT_START = date(2026, 11, 10)

RECORDED = "recorded"
MANUAL = "manual"

#: How often the background recorder looks at the bots.
RECORD_INTERVAL_S = 300.0


def club_today(now: datetime | None = None) -> date:
    return (now or datetime.now(timezone.utc)).astimezone(CLUB_TZ).date()


def running_markets(status: Any) -> list[str]:
    """Markets running in a `list_markets` reply; [] for anything unexpected."""
    if not isinstance(status, dict):
        return []
    rows = status.get("markets")
    if not isinstance(rows, list):
        return []
    return sorted(
        str(r["market"]) for r in rows
        if isinstance(r, dict) and r.get("running") and r.get("market")
    )


def default_path() -> Path:
    base = os.environ.get("TERMINAL_DATA_DIR") or str(Path(__file__).resolve().parent / "data")
    return Path(base) / "trading_days.json"


def default_start() -> date:
    raw = os.environ.get("TERMINAL_STATS_START", "").strip()
    if raw:
        try:
            return date.fromisoformat(raw)
        except ValueError:
            logger.warning("TERMINAL_STATS_START=%r is not YYYY-MM-DD; using %s", raw, DEFAULT_START)
    return DEFAULT_START


class TradingDays:
    """The trading-day log, in memory and on disk. One process (one uvicorn
    worker) owns the file; writes are atomic and only happen on a change."""

    def __init__(self, path: Path, start: date = DEFAULT_START) -> None:
        self.path = path
        self.start = start
        self._days: dict[str, dict[str, Any]] = {}
        self.last_check: datetime | None = None
        self.last_running: list[str] = []
        self._load()

    # -- persistence ----------------------------------------------------------

    def _load(self) -> None:
        try:
            raw = json.loads(self.path.read_text())
        except FileNotFoundError:
            return
        except (OSError, ValueError) as exc:
            # Keep going with an empty log rather than refuse to boot; the bad
            # file is left in place (never overwritten until the next change).
            logger.error("Could not read %s (%s); starting with no trading days", self.path, exc)
            return
        days = raw.get("days") if isinstance(raw, dict) else None
        if not isinstance(days, dict):
            return
        for key, row in days.items():
            try:
                date.fromisoformat(key)
            except ValueError:
                continue
            if isinstance(row, dict) and row.get("source") in (RECORDED, MANUAL):
                markets = row.get("markets") if isinstance(row.get("markets"), list) else []
                self._days[key] = {"source": row["source"], "markets": [str(m) for m in markets]}

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        body = json.dumps({"days": dict(sorted(self._days.items()))}, indent=2)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".trading_days.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w") as fh:
                fh.write(body + "\n")
            os.replace(tmp, self.path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    # -- changes --------------------------------------------------------------

    def record(self, markets: Iterable[str], now: datetime | None = None) -> bool:
        """Note one look at the bots. If any ran, today is a trading day.
        Returns True if the log changed."""
        markets = sorted(set(markets))
        self.last_check = now or datetime.now(timezone.utc)
        self.last_running = markets
        if not markets:
            return False
        key = club_today(self.last_check).isoformat()
        row = self._days.get(key)
        if row is None:
            self._days[key] = {"source": RECORDED, "markets": markets}
        else:
            merged = sorted(set(row["markets"]) | set(markets))
            # A recorded sighting outranks a manual entry for the same day.
            if merged == row["markets"] and row["source"] == RECORDED:
                return False
            self._days[key] = {"source": RECORDED, "markets": merged}
        self._save()
        return True

    def add_manual(self, day: date, today: date | None = None) -> None:
        self._check_range(day, today)
        key = day.isoformat()
        if key in self._days:
            return
        self._days[key] = {"source": MANUAL, "markets": []}
        self._save()

    def remove(self, day: date) -> bool:
        if self._days.pop(day.isoformat(), None) is None:
            return False
        self._save()
        return True

    def _check_range(self, day: date, today: date | None) -> None:
        today = today or club_today()
        if day < self.start or day > today:
            raise ValueError(f"{day} is outside {self.start} – {today}")

    # -- reading --------------------------------------------------------------

    def snapshot(self, now: datetime | None = None) -> dict[str, Any]:
        today = club_today(now)
        start = self.start.isoformat()
        days = [
            {"date": key, **row}
            for key, row in sorted(self._days.items())
            if start <= key <= today.isoformat()
        ]
        return {
            "start": start,
            "today": today.isoformat(),
            "timezone": getattr(CLUB_TZ, "key", "UTC"),
            "calendar_days": max((today - self.start).days + 1, 0),
            "trading_days": len(days),
            "days": days,
            "last_check": self.last_check.isoformat() if self.last_check else None,
            "running_now": self.last_running,
        }


async def check_bots(log: TradingDays, container: Any) -> list[str]:
    """Look at the bots with this trader's credential and note the result.
    Raises whatever the gateway call raises."""
    status = await container.proxy.call("bots", "list_markets", {})
    markets = running_markets(status)
    log.record(markets)
    return markets


async def run_recorder(log: TradingDays, sessions: Any, interval: float = RECORD_INTERVAL_S) -> None:
    """Every `interval` seconds, look at the bots through a signed-in trader's
    session (most recently active first; the next one if a trader's bot role
    doesn't allow it). Nobody signed in: nothing to sign with, so skip.

    Reads `sessions.live()` directly, so it never extends anyone's session."""
    while True:
        await asyncio.sleep(interval)
        for session in sessions.live():
            try:
                await check_bots(log, session.container)
                break
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.info("Trading-day check via %s failed: %s", session.operator_id, exc)
