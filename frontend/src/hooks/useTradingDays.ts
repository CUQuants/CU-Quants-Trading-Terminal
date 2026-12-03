import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TradingDays } from "../types/stats";
import { addTradingDay, fetchTradingDays, removeTradingDay } from "../api/stats";

const KEY = ["stats", "trading-days"];

/** The trading-day log. Each read also looks at the bots, so a bot running
 *  now counts today; once a minute is plenty for a day-level count. */
export function useTradingDays(refreshMs: number | false = 60_000) {
  return useQuery<TradingDays>({
    queryKey: KEY,
    queryFn: fetchTradingDays,
    refetchInterval: refreshMs,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

/** Mark (on = true) or unmark a day by hand. The reply is the whole log. */
export function useSetTradingDay() {
  const qc = useQueryClient();
  return useMutation<TradingDays, Error, { date: string; on: boolean }>({
    mutationFn: ({ date, on }) => (on ? addTradingDay(date) : removeTradingDay(date)),
    onSuccess: (data) => qc.setQueryData(KEY, data),
  });
}
