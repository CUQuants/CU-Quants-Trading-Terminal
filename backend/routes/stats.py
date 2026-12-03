"""Stats panel on the PnL page: the trading-day log (see trading_days.py).

Trade count, volume, fees and returns are computed in the browser from the
RMU's PnL report (`GET /pnl`); the only thing the terminal has to keep itself
is which days a bot was on, because nothing upstream remembers that.
"""

from __future__ import annotations

import logging
from datetime import date
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from auth import current_container
from exchange_services.service_container import ServiceContainer
from trading_days import TradingDays, check_bots

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/stats", tags=["stats"])


class DayRequest(BaseModel):
    date: date


def trading_days_log(request: Request) -> TradingDays:
    return request.app.state.trading_days


@router.get("/trading-days")
async def get_trading_days(
    log: TradingDays = Depends(trading_days_log),
    container: ServiceContainer = Depends(current_container),
) -> dict[str, Any]:
    """The trading-day log since the stats start date. Looks at the bots
    first, so a bot running right now counts today without waiting for the
    background check. If that look fails (no bot role, gateway down), the
    log is still returned, with `check_error` saying why."""
    check_error = None
    try:
        await check_bots(log, container)
    except Exception as exc:  # never let the bot check hide the log
        logger.info("Trading-day check on /stats failed: %s", exc)
        check_error = str(exc) or type(exc).__name__
    return {**log.snapshot(), "check_error": check_error}


@router.post("/trading-days")
async def add_trading_day(
    req: DayRequest,
    log: TradingDays = Depends(trading_days_log),
    _: ServiceContainer = Depends(current_container),  # signed-in traders only
) -> dict[str, Any]:
    """Mark a past day as a trading day by hand (backfill)."""
    try:
        log.add_manual(req.date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {**log.snapshot(), "check_error": None}


@router.delete("/trading-days/{day}")
async def remove_trading_day(
    day: date,
    log: TradingDays = Depends(trading_days_log),
    _: ServiceContainer = Depends(current_container),
) -> dict[str, Any]:
    if not log.remove(day):
        raise HTTPException(status_code=404, detail=f"{day} is not a trading day")
    return {**log.snapshot(), "check_error": None}
