import type { TradingDays } from "../types/stats";
import { ApiError, apiFetch } from "./client";

async function call(path: string, init?: RequestInit): Promise<TradingDays> {
  const res = await apiFetch(path, init);
  if (!res.ok) {
    let message = `Request failed: ${res.status}`;
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") message = body.detail;
    } catch {
      /* non-JSON error body: keep the status message */
    }
    throw new ApiError(message, res.status);
  }
  return res.json();
}

export const fetchTradingDays = () => call("/stats/trading-days");

export const addTradingDay = (date: string) =>
  call("/stats/trading-days", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date }),
  });

export const removeTradingDay = (date: string) =>
  call(`/stats/trading-days/${encodeURIComponent(date)}`, { method: "DELETE" });
