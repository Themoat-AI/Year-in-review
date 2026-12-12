// TradingView's free, official embeddable widgets: live charts, ticker tape, S&P 500 heatmap and headlines.
// Orders still fill at the server's own quote (see netlify/lib/market.mts); these widgets are the live market view.
const BASE = "https://s3.tradingview.com/external-embedding/embed-widget-";

/** Yahoo-style symbol + exchange name → TradingView "EXCHANGE:SYMBOL". */
export function tvSymbol(symbol, exchange = "") {
  const s = String(symbol || "").toUpperCase();
  if (/^\^GSPC$/.test(s)) return "SP:SPX";
  if (/-USD$/.test(s)) return `COINBASE:${s.replace("-", "")}`;
  const sym = s.replace(/-/g, "."); // BRK-B → BRK.B
  const ex = String(exchange || "");
  if (/nasdaq|nms|ngm|ncm/i.test(ex)) return `NASDAQ:${sym}`;
  if (/arca|pcx|nyse ?american|amex|ase/i.test(ex)) return `AMEX:${sym}`;
  if (/nyse|nyq/i.test(ex)) return `NYSE:${sym}`;
  return sym;
}

/**
 * Mounts a widget into `el`. If the script is blocked (ad blockers, strict networks) or no iframe appears in time,
 * `fallback(el)` runs instead so the page never shows an empty box.
 */
export function mountWidget(el, kind, config, { fallback, timeout = 12000 } = {}) {
  if (!el) return;
  const token = Symbol();
  el._tv = token;
  el.innerHTML = `<div class="tradingview-widget-container">
      <div class="tradingview-widget-container__widget"></div>
      <div class="tradingview-widget-copyright"><a href="https://www.tradingview.com/" rel="noopener nofollow" target="_blank">Track all markets on TradingView</a></div>
    </div>`;
  const script = document.createElement("script");
  script.type = "text/javascript";
  script.async = true;
  script.src = `${BASE}${kind}.js`;
  script.textContent = JSON.stringify({ locale: "en", colorTheme: "light", isTransparent: true, ...config });
  const fail = () => {
    if (el._tv !== token || el.querySelector("iframe")) return;
    el._tv = null;
    if (fallback) fallback(el);
    else el.innerHTML = "";
  };
  script.onerror = fail;
  el.firstElementChild.appendChild(script);
  setTimeout(fail, timeout);
}

export function tickerTape(el, symbols, opts) {
  mountWidget(el, "ticker-tape", {
    symbols: [
      { proName: "FOREXCOM:SPXUSD", title: "S&P 500" },
      { proName: "FOREXCOM:NSXUSD", title: "Nasdaq 100" },
      ...symbols.map((s) => ({ proName: s.tv, title: s.symbol })),
    ],
    showSymbolLogo: true,
    displayMode: "adaptive",
  }, opts);
}

export function advancedChart(el, tv, opts) {
  mountWidget(el, "advanced-chart", {
    autosize: true,
    symbol: tv,
    interval: "D",
    timezone: "America/New_York",
    theme: "light",
    style: "1",
    backgroundColor: "rgba(255, 255, 255, 0)",
    gridColor: "rgba(29, 29, 27, 0.06)",
    allow_symbol_change: false,
    hide_side_toolbar: true,
    save_image: false,
    calendar: false,
    support_host: "https://www.tradingview.com",
  }, opts);
}

export function heatmap(el, opts) {
  mountWidget(el, "stock-heatmap", {
    exchanges: [],
    dataSource: "SPX500",
    grouping: "sector",
    blockSize: "market_cap_basic",
    blockColor: "change",
    hasTopBar: false,
    isDataSetEnabled: false,
    isZoomEnabled: true,
    hasSymbolTooltip: true,
    isMonoSize: false,
    width: "100%",
    height: "100%",
  }, opts);
}

export function headlines(el, tv, opts) {
  mountWidget(el, "timeline", { feedMode: "symbol", symbol: tv, displayMode: "regular", width: "100%", height: "100%" }, opts);
}
