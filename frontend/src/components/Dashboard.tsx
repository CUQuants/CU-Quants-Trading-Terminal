import { useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Exchange } from "../types/orderbook";
import type { RowConfig } from "../hooks/useRowConfig";
import { useOkxWs } from "../contexts/OkxWsContext";
import { useKrakenWs } from "../contexts/KrakenWsContext";
import { useGeminiWs } from "../contexts/GeminiWsContext";
import { RowConfigPanel } from "./RowConfigPanel";
import { TickerRow } from "./TickerRow";
import { OrderPanel } from "./OrderPanel";
import { OpenOrdersPanel } from "./OpenOrdersPanel";

const OPEN_ORDERS_COLLAPSED_KEY = "dashboard.openOrdersCollapsed";
/** Book levels per side in each ticker row: fewer while the open-orders panel takes width. */
const LEVELS_WITH_PANEL = 4;
const LEVELS_WITHOUT_PANEL = 5;

interface Props {
  config: RowConfig;
  onAddPair: (exchange: Exchange, pair: string) => void;
  onRemovePair: (exchange: Exchange, pair: string) => void;
}

interface SelectedTicker {
  exchange: Exchange;
  pair: string;
}

export function Dashboard({ config, onAddPair, onRemovePair }: Props) {
  const queryClient = useQueryClient();
  const okxWs = useOkxWs();
  const krakenWs = useKrakenWs();
  const geminiWs = useGeminiWs();
  const [selected, setSelected] = useState<SelectedTicker | null>(null);
  const [ordersCollapsed, setOrdersCollapsed] = useState(
    () => localStorage.getItem(OPEN_ORDERS_COLLAPSED_KEY) === "true",
  );

  function toggleOrdersCollapsed() {
    setOrdersCollapsed((prev) => {
      localStorage.setItem(OPEN_ORDERS_COLLAPSED_KEY, String(!prev));
      return !prev;
    });
  }

  useEffect(() => {
    for (const pair of config.exchanges.okx) okxWs.subscribe(pair);
    for (const pair of config.exchanges.kraken) krakenWs.subscribe(pair);
    for (const pair of config.exchanges.gemini) geminiWs.subscribe(pair);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleAdd(exchange: Exchange, pair: string) {
    onAddPair(exchange, pair);
    if (exchange === "okx") okxWs.subscribe(pair);
    else if (exchange === "kraken") krakenWs.subscribe(pair);
    else if (exchange === "gemini") geminiWs.subscribe(pair);
  }

  function handleRemove(exchange: Exchange, pair: string) {
    onRemovePair(exchange, pair);
    if (exchange === "okx") okxWs.unsubscribe(pair);
    else if (exchange === "kraken") krakenWs.unsubscribe(pair);
    else if (exchange === "gemini") geminiWs.unsubscribe(pair);
    queryClient.removeQueries({ queryKey: ["orders", exchange, pair] });

    if (selected?.exchange === exchange && selected?.pair === pair) {
      setSelected(null);
    }
  }

  const allTickers: SelectedTicker[] = [
    ...config.exchanges.kraken.map((pair) => ({
      exchange: "kraken" as Exchange,
      pair,
    })),
    ...config.exchanges.okx.map((pair) => ({
      exchange: "okx" as Exchange,
      pair,
    })),
    ...config.exchanges.gemini.map((pair) => ({
      exchange: "gemini" as Exchange,
      pair,
    })),
  ];

  function getOrderbook(exchange: Exchange, pair: string) {
    if (exchange === "okx") return okxWs.orderbook[pair];
    if (exchange === "gemini") return geminiWs.orderbook[pair];
    return krakenWs.orderbook[pair];
  }

  return (
    <>
      <RowConfigPanel
        configuredPairs={config.exchanges}
        onAdd={handleAdd}
      />

      <div className="flex flex-1 min-h-0">
        <main className="flex-1 min-w-0">
          {allTickers.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-24 text-white/30">
              <p className="text-lg mb-2">No pairs configured</p>
              <p className="text-sm">
                Use the controls above to add an exchange/pair to get started.
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3 px-4 py-2 text-[10px] uppercase tracking-wider text-white/30 border-b border-white/10">
                <span className="w-12">Exch</span>
                <span className="w-20">Pair</span>
                <div className="flex flex-1 min-w-0">
                  <span className="flex-1 text-right">Bids</span>
                  <span className="px-2 mx-1 invisible">000.00</span>
                  <span className="flex-1">Asks</span>
                </div>
                <span className="w-5" />
              </div>

              {allTickers.map(({ exchange, pair }) => (
                <TickerRow
                  key={`${exchange}-${pair}`}
                  exchange={exchange}
                  pair={pair}
                  orderbook={getOrderbook(exchange, pair)}
                  isSelected={
                    selected?.exchange === exchange && selected?.pair === pair
                  }
                  onClick={() => setSelected({ exchange, pair })}
                  onRemove={() => handleRemove(exchange, pair)}
                  levels={ordersCollapsed ? LEVELS_WITHOUT_PANEL : LEVELS_WITH_PANEL}
                />
              ))}
            </>
          )}
        </main>

        <OpenOrdersPanel
          collapsed={ordersCollapsed}
          onToggle={toggleOrdersCollapsed}
        />
      </div>

      {selected && (
        <>
          <div
            className="fixed inset-0 bg-black/40 z-40"
            onClick={() => setSelected(null)}
          />
          <OrderPanel
            key={`${selected.exchange}-${selected.pair}`}
            exchange={selected.exchange}
            pair={selected.pair}
            orderbook={getOrderbook(selected.exchange, selected.pair)}
            onClose={() => setSelected(null)}
          />
        </>
      )}
    </>
  );
}
