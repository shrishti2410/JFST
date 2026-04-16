/* ─────────────────────────────────────────────────────────────────────────
   components.js — React UI components for Stock Portfolio Assistant
   Loaded with type="text/babel" so Babel transforms JSX in the browser.
   All components use the same CSS classes as the original dashboard.
   ───────────────────────────────────────────────────────────────────────── */

/* ═════════════════════════════════════════════════════════════════════════
   SummaryCards
   React component — reusable UI unit
   Props: holdingsCount, totalInvested, currentValue, pnl, pnlPct
   ═════════════════════════════════════════════════════════════════════════ */
function SummaryCards({ holdingsCount, totalInvested, currentValue, pnl, pnlPct }) {

  // React state — triggers re-render when P&L sign flips card accent colour
  const [plCardClass, setPlCardClass] = React.useState(
    pnl >= 0 ? "stat-card-green" : "stat-card-red"
  );

  // Keep plCardClass in sync whenever the pnl prop changes
  React.useEffect(() => {
    setPlCardClass(pnl >= 0 ? "stat-card-green" : "stat-card-red");
  }, [pnl]);

  const sign  = pnl >= 0 ? "+" : "";
  const arrow = pnl >= 0 ? "↑ " : "↓ ";
  const plValueClass = "value " + (pnl >= 0 ? "positive" : "negative");

  return (
    <div className="summary-grid">

      {/* ── Holdings count ─────────────────────────────────────────────── */}
      <div className="stat-card stat-card-blue">
        <div className="stat-card-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" strokeWidth="1.5"
               strokeLinecap="round" strokeLinejoin="round">
            <polygon points="12 2 2 7 12 12 22 7 12 2"/>
            <polyline points="2 17 12 22 22 17"/>
            <polyline points="2 12 12 17 22 12"/>
          </svg>
        </div>
        <div className="label">Holdings</div>
        <div className="value neutral">
          {holdingsCount !== null && holdingsCount !== undefined ? holdingsCount : "—"}
        </div>
        <div className="value-sub">stocks tracked</div>
      </div>

      {/* ── Total Invested ─────────────────────────────────────────────── */}
      <div className="stat-card stat-card-purple">
        <div className="stat-card-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" strokeWidth="1.5"
               strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10"/>
            <path d="M9 8h6M9 12h3a2 2 0 0 0 0-4H9v8l4-4"/>
          </svg>
        </div>
        <div className="label">Total Invested</div>
        <div className="value neutral">
          {totalInvested !== null && totalInvested !== undefined
            ? "₹" + fmt(totalInvested)
            : "—"}
        </div>
        <div className="value-sub">cost basis (INR)</div>
      </div>

      {/* ── Current Value ──────────────────────────────────────────────── */}
      <div className="stat-card stat-card-teal">
        <div className="stat-card-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" strokeWidth="1.5"
               strokeLinecap="round" strokeLinejoin="round">
            <polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/>
            <polyline points="17 6 23 6 23 12"/>
          </svg>
        </div>
        <div className="label">Current Value</div>
        <div className="value neutral">
          {currentValue !== null && currentValue !== undefined
            ? "₹" + fmt(currentValue)
            : "—"}
        </div>
        <div className="value-sub">at market prices</div>
      </div>

      {/* ── Unrealised P&L (accent colour flips red/green via state) ───── */}
      <div className={"stat-card " + plCardClass} id="pl-card-react">
        <div className="stat-card-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" strokeWidth="1.5"
               strokeLinecap="round" strokeLinejoin="round">
            <line x1="19" y1="5" x2="5" y2="19"/>
            <circle cx="6.5" cy="6.5" r="2.5"/>
            <circle cx="17.5" cy="17.5" r="2.5"/>
          </svg>
        </div>
        <div className="label">Unrealised P&amp;L</div>
        <div className={plValueClass}>
          {pnl !== null && pnl !== undefined ? sign + "₹" + fmt(pnl) : "—"}
        </div>
        <div className="value-sub">
          {pnlPct !== null && pnlPct !== undefined
            ? arrow + sign + pnlPct + "% overall return"
            : "overall return"}
        </div>
      </div>

    </div>
  );
}


/* ═════════════════════════════════════════════════════════════════════════
   RecommendationBadge
   React component — reusable UI unit
   Props: value  — "BUY" | "BUY MORE" | "HOLD" | "SELL" | null
   Mirrors the makeRecPill() logic from dashboard.js using CSS classes
   pill-buy / pill-hold / pill-sell / pill-none defined in style.css.
   ═════════════════════════════════════════════════════════════════════════ */
function RecommendationBadge({ value }) {
  if (!value) {
    return <span className="pill pill-none">—</span>;
  }

  const upper = value.toUpperCase();
  let cls = "pill-none";
  if (upper === "BUY" || upper === "BUY MORE") cls = "pill-buy";
  else if (upper === "SELL")                   cls = "pill-sell";
  else if (upper === "HOLD")                   cls = "pill-hold";

  return <span className={"pill " + cls}>{value}</span>;
}


/* ═════════════════════════════════════════════════════════════════════════
   HoldingRow
   React component — reusable UI unit
   Props: holding object, onAnalyze callback, onRemove callback
   Renders one <tr> for the holdings table.
   ═════════════════════════════════════════════════════════════════════════ */
function HoldingRow({ holding, onAnalyze, onRemove }) {

  // React state — triggers re-render
  const [isHovered,  setIsHovered]  = React.useState(false);
  const [flashClass, setFlashClass] = React.useState("");

  // Track previous price so we can detect direction of change
  const prevPriceRef = React.useRef(holding.current_price);

  // React effect with cleanup — flashes the price cell on price change,
  // cancels the pending timeout if the component unmounts or price changes again.
  React.useEffect(() => {
    const prev = prevPriceRef.current;
    if (holding.current_price === null || holding.current_price === prev) return;

    const goingUp = holding.current_price > (prev || 0);
    prevPriceRef.current = holding.current_price;

    setFlashClass(goingUp ? "flash-up" : "flash-down");
    const timer = setTimeout(() => setFlashClass(""), 800);
    return () => clearTimeout(timer);   // cleanup: cancel if unmounted early
  }, [holding.current_price]);

  // ── Derived display values ──────────────────────────────────────────────
  let gainCls  = "gain-neutral";
  let gainText = "—";
  if (holding.gain_loss_pct !== null && holding.gain_loss_pct !== undefined) {
    const isPos = holding.gain_loss_pct >= 0;
    gainCls  = isPos ? "gain-positive" : "gain-negative";
    gainText = (isPos ? "▲ +" : "▼ ") + holding.gain_loss_pct + "%";
  }

  const currValue = (holding.current_value !== null && holding.current_value !== undefined)
    ? "₹" + fmt(holding.current_value)
    : "—";

  // Ticker badge colour from global tickerPalette() (defined in dashboard.js)
  const palette = tickerPalette(holding.ticker);

  // Sparkline SVG string from global buildSparklineSVG() (defined in dashboard.js)
  const sparkHtml = buildSparklineSVG(holding.sparkline || [], 60, 22);

  // Reasoning: truncated by default; isHovered state reveals full text
  const reasoning = holding.reasoning || "";
  const reasonDisplay = isHovered
    ? reasoning
    : (reasoning.length > 65 ? reasoning.slice(0, 65) + "…" : reasoning);

  return (
    <tr id={"row-" + holding.ticker} className="row-animate">

      {/* Ticker badge with hash-derived colour */}
      <td>
        <span className="ticker-badge" style={{
          background:  palette.bg,
          borderColor: palette.border,
          color:       palette.text,
        }}>
          {holding.ticker}
        </span>
      </td>

      <td style={{ minWidth: "140px" }}>{holding.company_name}</td>
      <td className="right">{holding.quantity}</td>
      <td className="right">₹{fmtPrice(holding.buy_price)}</td>

      {/* Price cell — flashClass applied here, sparkline injected via dangerouslySetInnerHTML */}
      <td className={"right " + flashClass} id={"cp-" + holding.ticker}>
        <div className="cp-cell">
          <span className="cp-val" id={"cpv-" + holding.ticker}>
            {holding.current_price !== null && holding.current_price !== undefined
              ? "₹" + fmtPrice(holding.current_price)
              : <span className="muted">—</span>}
          </span>
          {sparkHtml && (
            <span dangerouslySetInnerHTML={{ __html: sparkHtml }} />
          )}
        </div>
      </td>

      <td className={"right " + gainCls} id={"gl-" + holding.ticker}>{gainText}</td>
      <td className="right" id={"cv-" + holding.ticker}>{currValue}</td>

      {/* Signal column — uses RecommendationBadge component */}
      <td id={"rec-" + holding.ticker}>
        <RecommendationBadge value={holding.recommendation} />
      </td>

      {/* Reasoning — isHovered state toggles truncated vs full text */}
      <td
        className={reasoning ? "reasoning-cell" : "reasoning-cell muted"}
        title={reasoning}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        {reasoning ? reasonDisplay : "—"}
      </td>

      <td>
        <div style={{ display: "flex", gap: ".3rem" }}>
          <button className="btn btn-primary btn-sm"
                  onClick={() => onAnalyze(holding.ticker)}>
            Analyze
          </button>
          <button className="btn btn-danger btn-sm"
                  onClick={() => {
                    if (confirm(
                      "Remove " + holding.ticker + " from dashboard?\n" +
                      "This will not affect your actual Zerodha portfolio."
                    )) onRemove(holding.ticker);
                  }}>
            Remove
          </button>
        </div>
      </td>

    </tr>
  );
}


/* ═════════════════════════════════════════════════════════════════════════
   HoldingsTable
   React component — reusable UI unit
   Renders the full panel, table header, and a HoldingRow per holding.
   ═════════════════════════════════════════════════════════════════════════ */
// React props — data flows down from App
function HoldingsTable({ holdings, onAnalyze, onRemove }) {

  // ── Empty state ───────────────────────────────────────────────────────
  if (!holdings || holdings.length === 0) {
    return (
      <div className="panel">
        <div className="panel-header">
          <h2>
            <svg className="panel-icon" width="15" height="15" viewBox="0 0 24 24"
                 fill="none" stroke="currentColor" strokeWidth="1.5"
                 strokeLinecap="round" aria-hidden="true">
              <rect x="3"  y="3"  width="7" height="7"/>
              <rect x="14" y="3"  width="7" height="7"/>
              <rect x="14" y="14" width="7" height="7"/>
              <rect x="3"  y="14" width="7" height="7"/>
            </svg>
            My Holdings
          </h2>
        </div>
        <div className="table-wrap">
          <table aria-label="Stock holdings">
            <tbody>
              <tr className="row-empty">
                <td colSpan="10">
                  No holdings found — use <strong>Sync Zerodha</strong> in the
                  header to import your portfolio.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // ── Populated state ───────────────────────────────────────────────────
  return (
    <div className="panel">
      <div className="panel-header">
        <h2>
          <svg className="panel-icon" width="15" height="15" viewBox="0 0 24 24"
               fill="none" stroke="currentColor" strokeWidth="1.5"
               strokeLinecap="round" aria-hidden="true">
            <rect x="3"  y="3"  width="7" height="7"/>
            <rect x="14" y="3"  width="7" height="7"/>
            <rect x="14" y="14" width="7" height="7"/>
            <rect x="3"  y="14" width="7" height="7"/>
          </svg>
          My Holdings
        </h2>
        <div className="panel-header-right">
          <span className="panel-meta">
            {holdings.length} stock{holdings.length !== 1 ? "s" : ""} in portfolio
          </span>
        </div>
      </div>

      <div className="table-wrap">
        <table id="holdings-table" aria-label="Stock holdings">
          <thead>
            <tr>
              <th>Ticker</th>
              <th>Company</th>
              <th className="right">Qty</th>
              <th className="right">Buy ₹</th>
              <th className="right">Current ₹</th>
              <th className="right">P&amp;L %</th>
              <th className="right">Value ₹</th>
              <th>Signal</th>
              <th>Reasoning</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {holdings.map((h) => (
              <HoldingRow
                key={h.ticker}
                holding={h}
                onAnalyze={onAnalyze}
                onRemove={onRemove}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
