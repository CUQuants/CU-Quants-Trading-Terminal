"""Trading-day log (trading_days.py), the /stats routes, and GET /bots
recording into the log."""

import asyncio
import json
import os
import sys
from datetime import date, datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from proxy_client.errors import ActionNotPermittedError

from auth import current_container
from routes.bots import router as bots_router
from routes.stats import router as stats_router
from trading_days import (
    MANUAL,
    RECORDED,
    TradingDays,
    club_today,
    run_recorder,
    running_markets,
)

START = date(2026, 11, 10)
# 2026-12-03 05:00 UTC is still Dec 2 in Colorado (UTC-7).
LATE_EVENING = datetime(2026, 12, 3, 5, 0, tzinfo=timezone.utc)

STATUS = {
    "root": "/srv/speedbyte",
    "tmux_server": True,
    "markets": [
        {"market": "EURQ_USD", "running": True},
        {"market": "USDT_USD", "running": False},
        {"market": "EURC_USD", "running": True},
    ],
}
IDLE = {"root": "/srv/speedbyte", "tmux_server": True,
        "markets": [{"market": "EURQ_USD", "running": False}]}


@pytest.fixture
def log(tmp_path):
    return TradingDays(tmp_path / "data" / "trading_days.json", start=START)


def test_running_markets_tolerates_odd_replies():
    assert running_markets(STATUS) == ["EURC_USD", "EURQ_USD"]
    assert running_markets(None) == []
    assert running_markets({"markets": "nope"}) == []
    assert running_markets({"markets": [None, {"running": True}]}) == []


def test_day_is_colorado_day():
    assert club_today(LATE_EVENING) == date(2026, 12, 2)


def test_record_marks_day_only_when_a_bot_runs(log):
    assert log.record([], now=LATE_EVENING) is False
    assert not log.path.exists()
    assert log.record(["EURQ_USD"], now=LATE_EVENING) is True
    assert log.record(["EURQ_USD"], now=LATE_EVENING) is False  # no change, no write
    assert log.record(["EURC_USD"], now=LATE_EVENING) is True
    saved = json.loads(log.path.read_text())
    assert saved["days"] == {
        "2026-12-02": {"source": RECORDED, "markets": ["EURC_USD", "EURQ_USD"]},
    }


def test_log_survives_a_restart(log):
    log.record(["EURQ_USD"], now=LATE_EVENING)
    log.add_manual(date(2026, 11, 12), today=date(2026, 12, 3))
    again = TradingDays(log.path, start=START)
    snap = again.snapshot(now=LATE_EVENING)
    assert [d["date"] for d in snap["days"]] == ["2026-11-12", "2026-12-02"]
    assert snap["trading_days"] == 2
    assert snap["calendar_days"] == 23  # Nov 10 .. Dec 2 inclusive


def test_unreadable_file_starts_empty_and_is_kept(tmp_path):
    path = tmp_path / "trading_days.json"
    path.write_text("{not json")
    log = TradingDays(path, start=START)
    assert log.snapshot()["days"] == []
    assert path.read_text() == "{not json"


def test_manual_days_are_range_checked(log):
    today = date(2026, 12, 3)
    with pytest.raises(ValueError):
        log.add_manual(date(2026, 11, 9), today=today)
    with pytest.raises(ValueError):
        log.add_manual(date(2026, 12, 4), today=today)
    log.add_manual(date(2026, 11, 10), today=today)
    assert log.snapshot(now=LATE_EVENING)["days"][0] == {
        "date": "2026-11-10", "source": MANUAL, "markets": [],
    }


def test_a_sighting_upgrades_a_manual_day(log):
    log.add_manual(date(2026, 12, 2), today=date(2026, 12, 3))
    assert log.record(["EURQ_USD"], now=LATE_EVENING) is True
    assert log.snapshot(now=LATE_EVENING)["days"][0]["source"] == RECORDED


def test_days_before_start_are_not_counted(log):
    log.record(["EURQ_USD"], now=datetime(2026, 11, 1, 18, tzinfo=timezone.utc))
    assert log.snapshot(now=LATE_EVENING)["trading_days"] == 0


# -- routes ---------------------------------------------------------------


class FakeProxy:
    def __init__(self, response=None, error=None):
        self.response = response if response is not None else STATUS
        self.error = error
        self.calls = []

    async def call(self, exchange, action, payload=None, *, idempotency_key=""):
        self.calls.append((exchange, action, payload))
        if self.error is not None:
            raise self.error
        return self.response


class FakeContainer:
    def __init__(self, proxy):
        self.proxy = proxy


def make_client(log, proxy):
    app = FastAPI()
    app.include_router(stats_router)
    app.include_router(bots_router)
    app.state.trading_days = log
    app.dependency_overrides[current_container] = lambda: FakeContainer(proxy)
    return TestClient(app)


def test_get_checks_the_bots_and_returns_the_log(log):
    proxy = FakeProxy()
    body = make_client(log, proxy).get("/stats/trading-days").json()
    assert proxy.calls == [("bots", "list_markets", {})]
    assert body["start"] == "2026-11-10"
    assert body["trading_days"] == 1
    assert body["days"][0]["date"] == club_today().isoformat()
    assert body["running_now"] == ["EURC_USD", "EURQ_USD"]
    assert body["check_error"] is None


def test_get_still_answers_when_the_bot_check_is_refused(log):
    proxy = FakeProxy(error=ActionNotPermittedError("no bot_role"))
    res = make_client(log, proxy).get("/stats/trading-days")
    assert res.status_code == 200
    assert res.json()["trading_days"] == 0
    assert "no bot_role" in res.json()["check_error"]


def test_add_and_remove_a_day(log):
    client = make_client(log, FakeProxy(response=IDLE))
    assert client.post("/stats/trading-days", json={"date": "2026-11-11"}).json()["trading_days"] == 1
    assert client.post("/stats/trading-days", json={"date": "2026-11-01"}).status_code == 400
    assert client.post("/stats/trading-days", json={"date": "bad"}).status_code == 422
    assert client.delete("/stats/trading-days/2026-11-11").json()["trading_days"] == 0
    assert client.delete("/stats/trading-days/2026-11-11").status_code == 404


def test_bot_monitor_poll_records_the_day(log):
    client = make_client(log, FakeProxy())
    assert client.get("/bots").json() == STATUS  # unchanged pass-through
    assert log.snapshot()["trading_days"] == 1


def test_bot_monitor_poll_with_nothing_running_records_nothing(log):
    make_client(log, FakeProxy(response=IDLE)).get("/bots")
    assert log.snapshot()["trading_days"] == 0


# -- background recorder ---------------------------------------------------


class FakeSession:
    def __init__(self, operator_id, proxy):
        self.operator_id = operator_id
        self.container = FakeContainer(proxy)


class FakeStore:
    def __init__(self, sessions):
        self.sessions = sessions

    def live(self):
        return self.sessions


def test_recorder_falls_through_to_a_session_that_may_look(log):
    refused = FakeProxy(error=ActionNotPermittedError("no bot_role"))
    allowed = FakeProxy()
    store = FakeStore([FakeSession("cuq-001", refused), FakeSession("cuq-002", allowed)])

    async def one_round():
        task = asyncio.create_task(run_recorder(log, store, interval=0.01))
        while not allowed.calls:
            await asyncio.sleep(0.005)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(one_round())
    assert refused.calls and allowed.calls
    assert log.snapshot()["trading_days"] == 1
