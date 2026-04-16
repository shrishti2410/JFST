/* ─────────────────────────────────────────────────────────────────────────
   app.js — Main React App component
   Loaded with type="text/babel"; Babel transforms JSX in the browser.

   State lives here and flows down as props to:
     SummaryCards  → rendered into #summary-root  via portal
     HoldingsTable → rendered into #holdings-root via portal

   ReactDOM.createPortal lets the App root sit at #react-root (bottom of
   <body>) while each component appears at its correct position in <main>.
   The non-React sections (Analyze, Strategy Builder) are untouched.
   ───────────────────────────────────────────────────────────────────────── */

function App() {

  // React state — triggers re-render on every set* call
  const [holdings,  setHoldings]  = React.useState([]);
  const [summary,   setSummary]   = React.useState(null);
  const [isLoading, setIsLoading] = React.useState(true);

  // ── Derive summary totals whenever holdings array changes ──────────────
  // No separate API call needed — compute from the holdings we already have.
  React.useEffect(() => {
    if (holdings.length === 0) {
      setSummary({
        total_holdings: 0, total_invested: 0,
        total_current_value: 0, total_gain_loss: 0, gain_loss_pct: 0,
      });
      return;
    }
    const totalInvested = holdings.reduce((s, h) => s + h.buy_price * h.quantity, 0);
    const totalCurrent  = holdings.reduce((s, h) => {
      const price = (h.current_price !== null && h.current_price !== undefined)
        ? h.current_price : h.buy_price;
      return s + price * h.quantity;
    }, 0);
    const gain    = totalCurrent - totalInvested;
    const gainPct = totalInvested > 0 ? (gain / totalInvested) * 100 : 0;
    setSummary({
      total_holdings:      holdings.length,
      total_invested:      Math.round(totalInvested * 100) / 100,
      total_current_value: Math.round(totalCurrent  * 100) / 100,
      total_gain_loss:     Math.round(gain           * 100) / 100,
      gain_loss_pct:       Math.round(gainPct        * 100) / 100,
    });
  }, [holdings]);

  // ── Fetch holdings on mount ────────────────────────────────────────────
  React.useEffect(() => {
    setIsLoading(true);

    // Assignment 3: XMLHttpRequest AJAX pattern
    const req = new XMLHttpRequest();
    req.open("GET", "http://localhost:8000/api/portfolio/", true);
    req.setRequestHeader("Content-Type", "application/json");
    req.onreadystatechange = function () {
      if (req.readyState !== 4) return;
      setIsLoading(false);
      if (req.status >= 200 && req.status < 300) {
        try { setHoldings(JSON.parse(req.responseText)); } catch (e) {}
      }
    };
    req.send();
  }, []);   // empty dependency array = run once on mount

  // ── WebSocket for live price updates ───────────────────────────────────
  React.useEffect(() => {
    // React effect with cleanup — prevents memory leaks on unmount
    const ws = new WebSocket("ws://localhost:8000/ws/prices");

    ws.onmessage = function (event) {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type !== "price_update") return;
        const prices = msg.prices;

        // Immutable update: spread operator preserves all other fields
        setHoldings(prev => prev.map(h => {
          const newPrice = prices[h.ticker];
          if (newPrice === undefined) return h;
          const gainLossPct = ((newPrice - h.buy_price) / h.buy_price) * 100;
          return {
            ...h,
            current_price: newPrice,
            gain_loss_pct: Math.round(gainLossPct * 100) / 100,
            current_value: Math.round(newPrice * h.quantity * 100) / 100,
          };
        }));
      } catch (e) {}
    };

    return () => ws.close();   // cleanup: close socket when App unmounts
  }, []);   // empty dependency array = open once, close on unmount

  // ── Callbacks ─────────────────────────────────────────────────────────
  function handleAnalyze(ticker) {
    // Delegate to global analyzeOne() from dashboard.js (opens detail modal)
    if (typeof analyzeOne === "function") analyzeOne(ticker);
  }

  function handleRemove(ticker) {
    // Assignment 3: XMLHttpRequest AJAX pattern
    const req = new XMLHttpRequest();
    req.open("DELETE",
      "http://localhost:8000/api/portfolio/" + encodeURIComponent(ticker), true);
    req.onreadystatechange = function () {
      if (req.readyState !== 4) return;
      if (req.status >= 200 && req.status < 300) {
        setHoldings(prev => prev.filter(h => h.ticker !== ticker));
        if (typeof showToast === "function") showToast(ticker + " removed.", "warning");
      }
    };
    req.send();
  }

  // ── Portals — render into the correct slots inside <main> ─────────────
  const summaryRoot  = document.getElementById("summary-root");
  const holdingsRoot = document.getElementById("holdings-root");

  const loadingPanel = (
    <div className="panel">
      <div style={{ textAlign: "center", padding: "2rem" }}>
        <span className="spinner spinner-lg"></span>
      </div>
    </div>
  );

  return (
    <>
      {summaryRoot && ReactDOM.createPortal(
        <SummaryCards
          holdingsCount={summary ? summary.total_holdings      : null}
          totalInvested={summary ? summary.total_invested      : null}
          currentValue= {summary ? summary.total_current_value : null}
          pnl=         {summary ? summary.total_gain_loss      : null}
          pnlPct=      {summary ? summary.gain_loss_pct        : null}
        />,
        summaryRoot
      )}

      {holdingsRoot && ReactDOM.createPortal(
        isLoading
          ? loadingPanel
          : <HoldingsTable
              holdings={holdings}
              onAnalyze={handleAnalyze}
              onRemove={handleRemove}
            />,
        holdingsRoot
      )}
    </>
  );
}

ReactDOM.createRoot(document.getElementById("react-root")).render(<App />);
