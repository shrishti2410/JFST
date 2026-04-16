/**
 * dashboard.js — Stock Portfolio Assistant
 *
 * Assignment 3 concepts demonstrated:
 *   - XMLHttpRequest for all AJAX (no fetch / no axios)
 *   - onreadystatechange handler pattern
 *   - Sequential XHR chaining for bulk operations
 *   - DOM manipulation: createElement, innerHTML, classList
 *   - Event handling: onload, onsubmit, onclick
 *
 * Assignment 2 concepts demonstrated:
 *   - Client-side form validation with per-field error messages
 *   - Inline error feedback without page reload
 *   - Modal dialog open/close
 */

"use strict";

/* ── Config ──────────────────────────────────────────────────────────────── */
var API = "http://localhost:8000/api";

/* ── In-memory holdings cache ─────────────────────────────────────────────
   Lets the edit modal populate without a second XHR.                       */
var _holdings = [];

/* ── Last Zerodha sync timestamp ─────────────────────────────────────────── */
var _lastSyncTime = null;

function updateLastSyncedDisplay() {
  var el = document.getElementById("last-synced");
  if (!el) return;
  var svgIcon = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
    ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="23 4 23 10 17 10"/>' +
    '<path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>' +
    '</svg> ';
  if (!_lastSyncTime) {
    el.innerHTML = svgIcon + "Never synced";
    return;
  }
  var diffMin = Math.floor((Date.now() - _lastSyncTime) / 60000);
  var label;
  if (diffMin < 1)       label = "Last synced: just now";
  else if (diffMin === 1) label = "Last synced: 1 min ago";
  else if (diffMin < 60)  label = "Last synced: " + diffMin + " min ago";
  else                    label = "Last synced: " + Math.floor(diffMin / 60) + "h ago";
  el.innerHTML = svgIcon + label;
}

/* ─────────────────────────────────────────────────────────────────────────
   XHR HELPER
   Assignment 3: wraps XMLHttpRequest so callers just pass method/url/body.
   ───────────────────────────────────────────────────────────────────────── */
function xhr(method, url, body, onSuccess, onError) {
  var req = new XMLHttpRequest();
  req.open(method, url, true);               // true = async
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;        // 4 = DONE

    if (req.status >= 200 && req.status < 300) {
      try {
        onSuccess(JSON.parse(req.responseText));
      } catch (e) {
        onSuccess(req.responseText);          // non-JSON response
      }
    } else {
      var msg = "Request failed (" + req.status + ")";
      try {
        var parsed = JSON.parse(req.responseText);
        msg = parsed.detail || msg;
      } catch (e) { /* keep default msg */ }
      if (onError) {
        onError(msg);
      } else {
        showToast(msg, "error");
      }
    }
  };

  req.send(body ? JSON.stringify(body) : null);
}

/* ─────────────────────────────────────────────────────────────────────────
   TOAST NOTIFICATIONS  (Assignment 2 — user feedback)
   ───────────────────────────────────────────────────────────────────────── */
function showToast(message, type) {
  type = type || "info";
  var container = document.getElementById("toast-container");
  var el = document.createElement("div");
  el.className = "toast " + type;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(function () { el.remove(); }, 3800);
}

/* ─────────────────────────────────────────────────────────────────────────
   NUMBER FORMATTING
   ───────────────────────────────────────────────────────────────────────── */
function fmt(n) {
  return Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function fmtPrice(n) {
  return Number(n).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/* ─────────────────────────────────────────────────────────────────────────
   TICKER BADGE — unique colour based on ticker string hash
   ───────────────────────────────────────────────────────────────────────── */
var TICKER_PALETTES = [
  { bg: "rgba(61,142,240,.12)",  border: "rgba(61,142,240,.35)",  text: "#3d8ef0"  }, // blue
  { bg: "rgba(139,92,246,.12)",  border: "rgba(139,92,246,.35)",  text: "#8b5cf6"  }, // purple
  { bg: "rgba(20,184,166,.12)",  border: "rgba(20,184,166,.35)",  text: "#14b8a6"  }, // teal
  { bg: "rgba(245,158,11,.12)",  border: "rgba(245,158,11,.35)",  text: "#f59e0b"  }, // amber
  { bg: "rgba(236,72,153,.12)",  border: "rgba(236,72,153,.35)",  text: "#ec4899"  }, // pink
  { bg: "rgba(249,115,22,.12)",  border: "rgba(249,115,22,.35)",  text: "#f97316"  }, // orange
  { bg: "rgba(34,211,238,.12)",  border: "rgba(34,211,238,.35)",  text: "#22d3ee"  }, // cyan
  { bg: "rgba(163,230,53,.12)",  border: "rgba(163,230,53,.35)",  text: "#84cc16"  }, // lime
];

function tickerPalette(ticker) {
  var sum = 0;
  for (var i = 0; i < ticker.length; i++) sum += ticker.charCodeAt(i);
  return TICKER_PALETTES[sum % TICKER_PALETTES.length];
}

function makeTickerBadge(ticker) {
  var p = tickerPalette(ticker);
  return '<span class="ticker-badge" style="' +
    'background:' + p.bg + ';' +
    'border-color:' + p.border + ';' +
    'color:' + p.text + '">' +
    escHtml(ticker) +
    '</span>';
}

/* ─────────────────────────────────────────────────────────────────────────
   RECOMMENDATION PILL
   Solid-colour badges — BUY=green, HOLD=amber, SELL=red
   ───────────────────────────────────────────────────────────────────────── */
function makeRecPill(rec) {
  if (!rec) return '<span class="pill pill-none">—</span>';
  var upper = rec.toUpperCase();
  var cls   = "pill-none";
  if (upper === "BUY" || upper === "BUY MORE") cls = "pill-buy";
  else if (upper === "SELL")                   cls = "pill-sell";
  else if (upper === "HOLD")                   cls = "pill-hold";
  return '<span class="pill ' + cls + '">' + escHtml(rec) + '</span>';
}

function makeAnalyzingPill() {
  return '<span class="pill pill-analyzing"><span class="spinner"></span> …</span>';
}

/* ─────────────────────────────────────────────────────────────────────────
   SPARKLINE SVG  — inline mini 7-day trend line
   Green line if last >= first, red if trending down
   ───────────────────────────────────────────────────────────────────────── */
function buildSparklineSVG(data, w, h) {
  if (!data || data.length < 2) return "";
  var min = Math.min.apply(null, data);
  var max = Math.max.apply(null, data);
  var range = max - min;
  if (range === 0) return "";

  var isUp  = data[data.length - 1] >= data[0];
  var color = isUp ? "#22c55e" : "#ef4444";
  var pad   = 2;
  var iw    = w - pad * 2;
  var ih    = h - pad * 2;

  var pts = data.map(function (v, i) {
    var x = (pad + (i / (data.length - 1)) * iw).toFixed(1);
    var y = (pad + (1 - (v - min) / range) * ih).toFixed(1);
    return x + "," + y;
  }).join(" ");

  /* Subtle area fill under the line */
  var firstX = pad.toFixed(1);
  var lastX  = (pad + iw).toFixed(1);
  var baseY  = (pad + ih).toFixed(1);
  var fillPts = firstX + "," + baseY + " " + pts + " " + lastX + "," + baseY;

  return '<svg class="cp-spark" width="' + w + '" height="' + h + '"' +
    ' viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
    '<polygon points="' + fillPts + '" fill="' + color + '" opacity="0.1"/>' +
    '<polyline points="' + pts + '" fill="none"' +
    ' stroke="' + color + '" stroke-width="1.5"' +
    ' stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';
}

/* ─────────────────────────────────────────────────────────────────────────
   MARKET STATUS + IST CLOCK
   ───────────────────────────────────────────────────────────────────────── */
function getIST() {
  var now   = new Date();
  var utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utcMs + 5.5 * 3600000);   // IST = UTC+5:30
}

function isMarketOpen() {
  var ist  = getIST();
  var day  = ist.getDay();   // 0=Sun, 6=Sat
  if (day === 0 || day === 6) return false;
  var mins = ist.getHours() * 60 + ist.getMinutes();
  return mins >= 555 && mins <= 930;  // 9:15 = 555 min, 15:30 = 930 min
}

function updateClock() {
  var ist = getIST();
  var h   = ist.getHours().toString().padStart(2, "0");
  var m   = ist.getMinutes().toString().padStart(2, "0");
  var s   = ist.getSeconds().toString().padStart(2, "0");
  var el  = document.getElementById("ist-clock");
  if (el) el.textContent = h + ":" + m + ":" + s + " IST";
}

function updateMarketStatus() {
  var open  = isMarketOpen();
  var dot   = document.getElementById("market-dot");
  var label = document.getElementById("market-label");
  var pill  = document.getElementById("market-status-pill");
  if (!pill) return;

  pill.classList.remove("market-status-open", "market-status-closed");
  pill.classList.add(open ? "market-status-open" : "market-status-closed");
  if (label) label.textContent = open ? "NSE Open" : "NSE Closed";
}

/* ─────────────────────────────────────────────────────────────────────────
   SUMMARY CARDS
   Assignment 3: XHR GET /api/portfolio/summary → update DOM
   ───────────────────────────────────────────────────────────────────────── */
function loadSummary() {
  xhr("GET", API + "/portfolio/summary", null, function (data) {
    if (!document.getElementById("stat-count")) return;   // replaced by React SummaryCards — skip
    document.getElementById("stat-count").textContent    = data.total_holdings;
    document.getElementById("stat-invested").textContent = "₹" + fmt(data.total_invested);

    var valEl  = document.getElementById("stat-value");
    var plEl   = document.getElementById("stat-pl");
    var plSub  = document.getElementById("stat-pl-sub");
    var plCard = document.getElementById("pl-card");

    valEl.textContent = "₹" + fmt(data.total_current_value);

    var gain = data.total_gain_loss;
    var sign = gain >= 0 ? "+" : "";
    var arrow = gain >= 0 ? "↑ " : "↓ ";

    plEl.textContent  = sign + "₹" + fmt(gain);
    plEl.className    = "value " + (gain >= 0 ? "positive" : "negative");
    plSub.textContent = arrow + sign + data.gain_loss_pct + "% overall return";

    /* Update P&L card accent colour */
    if (plCard) {
      plCard.classList.remove("stat-card-green", "stat-card-red", "stat-card-pl");
      plCard.classList.add(gain >= 0 ? "stat-card-green" : "stat-card-red");
    }
  });
}

/* ─────────────────────────────────────────────────────────────────────────
   HOLDINGS TABLE
   Assignment 3: XHR GET /api/portfolio → build table rows via DOM strings
   ───────────────────────────────────────────────────────────────────────── */
function loadHoldings() {
  var tbody = document.getElementById("holdings-tbody");
  if (!tbody) return;   // panel replaced by React HoldingsTable — skip
  tbody.innerHTML =
    '<tr class="row-empty"><td colspan="10">' +
    '<span class="spinner"></span> Loading portfolio…</td></tr>';

  xhr("GET", API + "/portfolio/", null, function (holdings) {
    _holdings = holdings;   // cache for edit modal
    _lastSyncTime = Date.now();
    updateLastSyncedDisplay();

    if (holdings.length === 0) {
      tbody.innerHTML =
        '<tr class="row-empty"><td colspan="10">' +
        'No holdings found — use <strong>Sync Zerodha</strong> in the header to import your portfolio.</td></tr>';
      return;
    }

    var html = "";
    for (var i = 0; i < holdings.length; i++) {
      html += buildRow(holdings[i], i);
    }
    tbody.innerHTML = html;

    document.getElementById("table-meta").textContent =
      holdings.length + " stock" + (holdings.length !== 1 ? "s" : "") + " in portfolio";
  });
}

function buildRow(h, idx) {
  /* P&L with triangle indicator */
  var gainCls  = "gain-neutral";
  var gainText = "—";
  if (h.gain_loss_pct !== null && h.gain_loss_pct !== undefined) {
    var isPos = h.gain_loss_pct >= 0;
    gainCls   = isPos ? "gain-positive" : "gain-negative";
    gainText  = (isPos ? "▲ +" : "▼ ") + h.gain_loss_pct + "%";
  }

  var currValue = (h.current_value !== null && h.current_value !== undefined)
    ? "₹" + fmt(h.current_value)
    : '<span class="muted">—</span>';

  /* Current price cell: price + sparkline SVG */
  var priceHtml;
  if (h.current_price !== null && h.current_price !== undefined) {
    var sparkSvg = buildSparklineSVG(h.sparkline || [], 60, 22);
    priceHtml =
      '<div class="cp-cell">' +
      '<span class="cp-val" id="cpv-' + escHtml(h.ticker) + '">₹' + fmtPrice(h.current_price) + '</span>' +
      sparkSvg +
      '</div>';
  } else {
    priceHtml =
      '<div class="cp-cell">' +
      '<span class="cp-val muted" id="cpv-' + escHtml(h.ticker) + '">—</span>' +
      '</div>';
  }

  /* Reasoning: truncate, show full in title attribute (tooltip) */
  var reason    = h.reasoning || "";
  var reasonTxt = reason.length > 65 ? reason.slice(0, 65) + "…" : reason;
  var reasonHtml = reason
    ? '<td class="reasoning-cell" title="' + escHtml(reason) + '">' + escHtml(reasonTxt) + '</td>'
    : '<td class="reasoning-cell muted">—</td>';

  var t = escHtml(h.ticker);

  /* Fade-in animation with staggered delay */
  var delay = (idx || 0) * 30;
  var animStyle = 'style="animation-delay:' + delay + 'ms"';

  return '<tr id="row-' + t + '" class="row-animate" ' + animStyle + '>' +
    '<td>' + makeTickerBadge(h.ticker) + '</td>' +
    '<td style="min-width:140px">' + escHtml(h.company_name) + '</td>' +
    '<td class="right">' + h.quantity + '</td>' +
    '<td class="right">₹' + fmtPrice(h.buy_price) + '</td>' +
    '<td class="right" id="cp-' + t + '">' + priceHtml + '</td>' +
    '<td class="right ' + gainCls + '" id="gl-' + t + '">' + gainText + '</td>' +
    '<td class="right" id="cv-' + t + '">' + currValue + '</td>' +
    '<td id="rec-' + t + '">' + makeRecPill(h.recommendation) + '</td>' +
    reasonHtml +
    '<td>' +
    '  <div style="display:flex;gap:.3rem">' +
    '    <button class="btn btn-primary btn-sm" onclick="analyzeOne(\'' + h.ticker + '\')">Analyze</button>' +
    '    <button class="btn btn-ghost btn-sm"   onclick="openEditModal(\'' + h.ticker + '\')">Edit</button>' +
    '    <button class="btn btn-danger btn-sm"  onclick="deleteHolding(\'' + h.ticker + '\')">Remove</button>' +
    '  </div>' +
    '</td>' +
    '</tr>';
}

/* Minimal HTML escaping for untrusted strings injected into innerHTML */
function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}


/* ─────────────────────────────────────────────────────────────────────────
   DELETE HOLDING
   Assignment 3: XHR DELETE /api/portfolio/{ticker}
   ───────────────────────────────────────────────────────────────────────── */
function deleteHolding(ticker) {
  if (!confirm("Remove " + ticker + " from dashboard?\nThis will not affect your actual Zerodha portfolio.")) return;

  xhr(
    "DELETE",
    API + "/portfolio/" + encodeURIComponent(ticker),
    null,
    function () {
      showToast(ticker + " removed.", "warning");
      loadHoldings();
      loadSummary();
    }
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   NOTE MODAL
   Allows the user to add a personal note to a holding.
   On save: XHR PUT /api/portfolio/{ticker} with { notes }
   ───────────────────────────────────────────────────────────────────────── */
var _editTicker = null;

function openEditModal(ticker) {
  var h = null;
  for (var i = 0; i < _holdings.length; i++) {
    if (_holdings[i].ticker === ticker) { h = _holdings[i]; break; }
  }
  if (!h) { showToast("Holding not found — reload the page.", "error"); return; }

  _editTicker = ticker;
  document.getElementById("edit-modal-title").textContent = "Note — " + ticker;
  document.getElementById("edit-notes").value = h.notes || "";
  document.getElementById("edit-modal").classList.add("open");
  setTimeout(function () {
    var el = document.getElementById("edit-notes");
    if (el) el.focus();
  }, 100);
}

function closeEditModal() {
  document.getElementById("edit-modal").classList.remove("open");
  _editTicker = null;
}

function saveEdit() {
  if (!_editTicker) return;
  var notes = document.getElementById("edit-notes").value.trim();

  xhr(
    "PUT",
    API + "/portfolio/" + encodeURIComponent(_editTicker),
    { notes: notes },
    function () {
      /* Update cache so re-opening modal shows the saved note */
      for (var i = 0; i < _holdings.length; i++) {
        if (_holdings[i].ticker === _editTicker) {
          _holdings[i].notes = notes;
          break;
        }
      }
      showToast("Note saved for " + _editTicker + ".", "success");
      closeEditModal();
    }
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   ANALYZE ONE STOCK  (Assignment 3: XHR GET /api/analyze/{ticker})
   Opens the detail modal and populates it with yfinance metrics.
   ───────────────────────────────────────────────────────────────────────── */
function analyzeOne(ticker) {
  document.getElementById("detail-modal-title").textContent = "Analysis — " + ticker;
  document.getElementById("detail-modal-body").innerHTML =
    '<div class="analysis-placeholder">' +
    '<span class="spinner spinner-lg"></span>' +
    '<p style="margin-top:.75rem;color:var(--text-muted)">Fetching market data for ' + escHtml(ticker) + '…</p>' +
    '</div>';
  document.getElementById("detail-modal").classList.add("open");

  var recCell = document.getElementById("rec-" + ticker);
  if (recCell) recCell.innerHTML = makeAnalyzingPill();

  xhr(
    "GET",
    API + "/analyze/" + encodeURIComponent(ticker),
    null,
    function (data) {
      renderDetailPanel(data);
      updateRowInline(data);
    },
    function (err) {
      document.getElementById("detail-modal-body").innerHTML =
        '<div style="color:var(--red-light);padding:1rem">' + escHtml(err) + '</div>';
      var rc = document.getElementById("rec-" + ticker);
      if (rc) rc.innerHTML = makeRecPill(null);
    }
  );
}

function renderDetailPanel(data) {
  var m   = data.metrics      || {};
  var fin = data.financials   || {};
  var rec = data.recommendation;

  var smaSignal = m.sma_signal || "NEUTRAL";
  var sigCls = smaSignal === "BULLISH" ? "signal-bullish"
             : smaSignal === "BEARISH" ? "signal-bearish"
             : "signal-neutral";

  var w52pos = (m.week52_position_pct !== null && m.week52_position_pct !== undefined)
    ? m.week52_position_pct + "% of range"
    : "—";

  var pe  = m.pe_ratio ? m.pe_ratio.toFixed(1) + "x" : "—";
  var vol = m.volume   ? (m.volume / 1e5).toFixed(1) + "L" : "—";

  document.getElementById("detail-modal-body").innerHTML =
    '<div class="rec-banner">' +
    '  ' + makeRecPill(rec) +
    '  <div class="rec-reasoning">' + escHtml(data.reasoning || "") + '</div>' +
    '</div>' +

    '<div class="metrics-grid">' +
    metricCard("Current Price",  m.current_price  ? "₹" + fmtPrice(m.current_price)  : "—") +
    metricCard("52W High",       m.week_52_high   ? "₹" + fmtPrice(m.week_52_high)   : "—") +
    metricCard("52W Low",        m.week_52_low    ? "₹" + fmtPrice(m.week_52_low)    : "—") +
    metricCard("P/L from Buy",   colorVal(m.change_pct)) +
    metricCard("52W Position",   w52pos) +
    metricCard("PE Ratio",       pe) +
    metricCard("Volume",         vol) +
    metricCard("Total Invested", fin.total_invested ? "₹" + fmt(fin.total_invested) : "—") +
    metricCard("Current Value",  fin.current_value  ? "₹" + fmt(fin.current_value)  : "—") +
    '</div>' +

    '<div class="sma-row">' +
    '<div class="sma-badge">' +
    '  <div class="sma-label">SMA 20-day</div>' +
    '  <div class="sma-val">' + (m.sma_20 ? "₹" + fmtPrice(m.sma_20) : "—") + '</div>' +
    '</div>' +
    '<div class="sma-badge">' +
    '  <div class="sma-label">SMA 50-day</div>' +
    '  <div class="sma-val">' + (m.sma_50 ? "₹" + fmtPrice(m.sma_50) : "—") + '</div>' +
    '</div>' +
    '<div class="sma-badge">' +
    '  <div class="sma-label">Trend Signal</div>' +
    '  <div class="sma-val ' + sigCls + '">' + smaSignal + '</div>' +
    '</div>' +
    '</div>' +

    '<p style="font-size:.68rem;color:var(--text-dim);margin-top:.5rem">' +
    'Data: ' + escHtml(m.data_source || "yfinance") + '</p>';
}

function metricCard(label, value) {
  return '<div class="metric-card">' +
    '<div class="m-label">' + label + '</div>' +
    '<div class="m-value">' + value + '</div>' +
    '</div>';
}

function colorVal(pct) {
  if (pct === null || pct === undefined) return "—";
  var sign = pct >= 0 ? "+" : "";
  var cls  = pct >= 0 ? "gain-positive" : "gain-negative";
  return '<span class="' + cls + '">' + sign + pct + '%</span>';
}

function updateRowInline(data) {
  var t   = data.ticker;
  var m   = data.metrics   || {};
  var fin = data.financials || {};
  var rec = data.recommendation;
  var pct = m.change_pct;

  /* Recommendation pill */
  var rc = document.getElementById("rec-" + t);
  if (rc) rc.innerHTML = makeRecPill(rec);

  /* Current price — update the inner span (cpv-), preserve sparkline SVG */
  var cpv = document.getElementById("cpv-" + t);
  if (cpv && m.current_price) cpv.textContent = "₹" + fmtPrice(m.current_price);

  /* P&L with triangle */
  var gl = document.getElementById("gl-" + t);
  if (gl && pct !== null && pct !== undefined) {
    var sign2 = pct >= 0 ? "+" : "";
    gl.textContent = (pct >= 0 ? "▲ " : "▼ ") + sign2 + pct + "%";
    gl.className   = "right " + (pct >= 0 ? "gain-positive" : "gain-negative");
  }

  /* Current value */
  var cv = document.getElementById("cv-" + t);
  if (cv && fin.current_value) cv.textContent = "₹" + fmt(fin.current_value);

  /* Reasoning cell */
  var row = document.getElementById("row-" + t);
  if (row) {
    var cells = row.querySelectorAll("td");
    var reasonCell = cells[8];   // 9th column (0-indexed)
    if (reasonCell && data.reasoning) {
      var short = data.reasoning.length > 65
        ? data.reasoning.slice(0, 65) + "…"
        : data.reasoning;
      reasonCell.title       = data.reasoning;
      reasonCell.textContent = short;
      reasonCell.className   = "reasoning-cell";
    }
  }

  loadSummary();
}

function closeDetailModal() {
  document.getElementById("detail-modal").classList.remove("open");
}

/* ─────────────────────────────────────────────────────────────────────────
   SYNC ZERODHA
   ───────────────────────────────────────────────────────────────────────── */
function syncZerodha() {
  var btn = document.getElementById("btn-sync-zerodha");
  btn.disabled = true;
  btn.textContent = "Syncing…";

  xhr(
    "POST",
    API + "/portfolio/sync-zerodha",
    null,
    function (data) {
      btn.disabled = false;
      btn.textContent = "Sync Zerodha";
      if (data.success) {
        _lastSyncTime = Date.now();
        updateLastSyncedDisplay();
        showToast(data.message, "success");
        loadHoldings();
      } else {
        showToast(data.message || "Zerodha sync failed.", "error");
      }
    },
    function (errMsg) {
      btn.disabled = false;
      btn.textContent = "Sync Zerodha";
      showToast("Zerodha sync error: " + errMsg, "error");
    }
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   REFRESH ALL ANALYSIS
   Assignment 3: sequential XHR chaining
   ───────────────────────────────────────────────────────────────────────── */
function refreshAllAnalysis() {
  if (_holdings.length === 0) {
    showToast("No holdings to analyse.", "warning");
    return;
  }

  var tickers = _holdings.map(function (h) { return h.ticker; });
  var total   = tickers.length;
  var current = 0;

  var btn = document.getElementById("btn-refresh-analysis");
  btn.disabled = true;

  document.getElementById("bulk-overlay").classList.add("active");
  setProgress(0, total, "Starting…");

  for (var j = 0; j < tickers.length; j++) {
    var rc = document.getElementById("rec-" + tickers[j]);
    if (rc) rc.innerHTML = makeAnalyzingPill();
  }

  function analyzeNext() {
    if (current >= total) {
      document.getElementById("bulk-overlay").classList.remove("active");
      btn.disabled = false;
      loadSummary();
      showToast("Analysis complete for all " + total + " holdings.", "success");
      return;
    }

    var ticker = tickers[current];
    setProgress(current, total, "Analysing " + (current + 1) + "/" + total + " — " + ticker);

    xhr(
      "GET",
      API + "/analyze/" + encodeURIComponent(ticker),
      null,
      function (data) {
        updateRowInline(data);
        current++;
        analyzeNext();
      },
      function (err) {
        var rc2 = document.getElementById("rec-" + ticker);
        if (rc2) rc2.innerHTML = makeRecPill(null);
        showToast(ticker + ": " + err, "error");
        current++;
        analyzeNext();
      }
    );
  }

  analyzeNext();
}

function setProgress(done, total, text) {
  document.getElementById("bulk-progress-text").textContent = text;
  var pct = total > 0 ? Math.round((done / total) * 100) : 0;
  document.getElementById("bulk-progress-bar").style.width = pct + "%";
}

/* ─────────────────────────────────────────────────────────────────────────
   AI PORTFOLIO ANALYSIS  (Groq LLaMA 3)
   Assignment 3: XHR POST /api/analyze/portfolio
   ───────────────────────────────────────────────────────────────────────── */
function aiPortfolioAnalysis() {
  var btn = document.getElementById("btn-ai-portfolio");
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Generating…';

  var panel = document.getElementById("ai-report-panel");
  var body  = document.getElementById("ai-report-body");
  panel.style.display = "block";
  body.innerHTML =
    '<div style="text-align:center;padding:2rem;color:var(--text-muted)">' +
    '<span class="spinner spinner-lg"></span>' +
    '<p style="margin-top:1rem">Groq LLaMA 3 is analysing your portfolio…</p>' +
    '</div>';

  panel.scrollIntoView({ behavior: "smooth", block: "start" });

  xhr(
    "POST",
    API + "/analyze/portfolio",
    null,
    function (data) {
      renderAiReport(data);
      btn.disabled = false;
      btn.textContent = "AI Portfolio Report";
      showToast("AI analysis complete.", "success");
    },
    function (err) {
      body.innerHTML =
        '<div style="color:var(--red-light);padding:1rem">' +
        '<strong>Error:</strong> ' + escHtml(err) +
        '<br><small>Make sure GROQ_API_KEY is set in backend/.env</small>' +
        '</div>';
      btn.disabled = false;
      btn.textContent = "AI Portfolio Report";
    }
  );
}

function renderAiReport(data) {
  var a    = data.analysis || {};
  var body = document.getElementById("ai-report-body");

  var healthCls = { EXCELLENT: "gain-positive", GOOD: "gain-positive",
                    AVERAGE: "", POOR: "gain-negative" };
  var riskCls   = { HIGH: "gain-negative", MEDIUM: "", LOW: "gain-positive" };

  var watchBadges = (a.stocks_to_watch || [])
    .map(function (s) { return makeTickerBadge(s); })
    .join(" ");

  body.innerHTML =
    '<div class="metrics-grid" style="margin-bottom:1rem">' +
    metricCard("Overall Health",
      '<span class="' + (healthCls[a.overall_health] || "") + '">' + (a.overall_health || "—") + '</span>') +
    metricCard("Diversification", (a.diversification_score || "—") + " / 10") +
    metricCard("Portfolio Risk",
      '<span class="' + (riskCls[a.portfolio_risk] || "") + '">' + (a.portfolio_risk || "—") + '</span>') +
    '</div>' +

    (watchBadges
      ? '<div style="margin-bottom:.85rem"><span style="font-size:.65rem;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);font-weight:700">Stocks to Watch &nbsp;</span>' + watchBadges + '</div>'
      : '') +

    '<div class="sma-badge" style="margin-bottom:.75rem">' +
    '<div class="sma-label">Top Recommendation</div>' +
    '<div style="margin-top:.3rem;font-size:.85rem">' + escHtml(a.top_recommendation || "—") + '</div>' +
    '</div>' +

    '<div class="sma-badge">' +
    '<div class="sma-label">Portfolio Summary</div>' +
    '<div style="margin-top:.3rem;font-size:.82rem;line-height:1.65;color:var(--text-muted)">' +
    escHtml(a.summary || "—") + '</div>' +
    '</div>' +

    '<p style="font-size:.68rem;color:var(--text-dim);margin-top:.85rem">' +
    'Tokens — input: ' + (data.tokens_used ? data.tokens_used.input : "?") +
    ' | output: ' + (data.tokens_used ? data.tokens_used.output : "?") +
    '</p>';
}

/* ─────────────────────────────────────────────────────────────────────────
   KEYBOARD: close modals / drawer with Escape
   ───────────────────────────────────────────────────────────────────────── */
document.addEventListener("keydown", function (e) {
  if (e.key === "Escape") {
    closeEditModal();
    closeDetailModal();
  }
});

/* ═════════════════════════════════════════════════════════════════════════
   ANALYZE ANY STOCK                                     Assignment 3 AJAX
   ─────────────────────────────────────────────────────────────────────────
   Assignment 3 concept: XMLHttpRequest for async server communication.
   ═════════════════════════════════════════════════════════════════════════ */

function handleExternalSubmit(event) {
  event.preventDefault();

  var rawTicker = document.getElementById("ext-ticker").value.trim().toUpperCase();
  var errEl     = document.getElementById("err-ext-ticker");
  var grpEl     = document.getElementById("grp-ext-ticker");

  errEl.textContent = "";
  grpEl.classList.remove("has-error");

  if (!rawTicker) {
    grpEl.classList.add("has-error");
    errEl.textContent = "Please enter a ticker symbol.";
    return;
  }
  if (rawTicker.length > 10) {
    grpEl.classList.add("has-error");
    errEl.textContent = "Ticker must be 10 characters or fewer.";
    return;
  }

  analyzeExternalStock(rawTicker);
}

/**
 * analyzeExternalStock(ticker)
 * Assignment 3 concept: demonstrates the raw XHR lifecycle.
 */
function analyzeExternalStock(ticker) {
  var resultDiv = document.getElementById("ext-result");
  var btn       = document.getElementById("btn-ext-analyze");

  btn.disabled      = true;
  btn.innerHTML     = '<span class="spinner"></span> Fetching…';
  resultDiv.style.display = "block";
  resultDiv.innerHTML =
    '<div class="ext-loading">' +
    '<span class="spinner spinner-lg"></span>' +
    '<p>Fetching market data for <strong>' + escHtml(ticker) + '</strong>…</p>' +
    '</div>';

  /* Step 1: Create XMLHttpRequest object */
  var req = new XMLHttpRequest();

  /* Step 2: Open — method, URL, async */
  req.open("GET", API + "/analyze/" + encodeURIComponent(ticker), true);
  req.setRequestHeader("Content-Type", "application/json");

  /* Step 3: State-change callback */
  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;   // wait for DONE

    btn.disabled    = false;
    btn.textContent = "Analyze";

    if (req.status === 200) {
      var data = JSON.parse(req.responseText);
      renderExternalResult(data);
    } else {
      var errMsg = "Analysis failed (HTTP " + req.status + ")";
      try { errMsg = JSON.parse(req.responseText).detail || errMsg; } catch (e) {}
      resultDiv.innerHTML =
        '<div class="ext-error"><strong>Error:</strong> ' + escHtml(errMsg) + '</div>';
    }
  };

  /* Step 5: Send */
  req.send();
}

function renderExternalResult(data) {
  var m      = data.metrics    || {};
  var rec    = data.recommendation;
  var isPort = data.analysis_type === "portfolio";

  var smaSignal = m.sma_signal || "NEUTRAL";
  var sigCls    = smaSignal === "BULLISH" ? "signal-bullish"
                : smaSignal === "BEARISH" ? "signal-bearish"
                : "signal-neutral";

  var w52Bar = buildW52Bar(m.current_price, m.week_52_low, m.week_52_high);
  var mcap   = fmtMarketCap(m.market_cap);

  var html =
    '<div class="ext-card">' +
    '<div class="ext-card-head">' +
    '  <div class="ext-card-head-left">' +
    '    ' + makeTickerBadge(data.ticker) +
    '    <span class="ext-company">' + escHtml(data.company_name || "") + '</span>' +
    (data.sector ? '<span class="ext-sector">' + escHtml(data.sector) + '</span>' : '') +
    '  </div>' +
    '  <div style="display:flex;align-items:center;gap:.6rem">' +
    makeRecPill(rec) +
    (isPort ? '<span class="ext-badge-port">In Portfolio</span>' : '') +
    '  </div>' +
    '</div>' +

    '<div class="ext-reasoning">' + escHtml(data.reasoning || "") + '</div>' +

    '<div class="ext-metrics">' +
    extMetric("Price",   m.current_price ? "₹" + fmtPrice(m.current_price) : "—") +
    extMetric("PE",      m.pe_ratio ? m.pe_ratio.toFixed(1) + "x" : "—") +
    extMetric("EPS",     m.eps ? "₹" + m.eps.toFixed(2) : "—") +
    extMetric("Volume",  m.volume ? fmtVolume(m.volume) : "—") +
    extMetric("Mkt Cap", mcap) +
    extMetric("SMA 20",  m.sma_20 ? "₹" + fmtPrice(m.sma_20) : "—") +
    extMetric("SMA 50",  m.sma_50 ? "₹" + fmtPrice(m.sma_50) : "—") +
    extMetric("Trend",   '<span class="' + sigCls + '">' + smaSignal + '</span>') +
    '</div>' +

    (m.week_52_low && m.week_52_high ? w52Bar : '') +

    buildMiniChart(data.chart_data || []) +

    '</div>';

  var resultDiv = document.getElementById("ext-result");
  resultDiv.style.display = "block";
  resultDiv.innerHTML = html;
}

function extMetric(label, value) {
  return '<div class="ext-metric">' +
    '<span class="ext-metric-label">' + label + '</span>' +
    '<span class="ext-metric-value">' + value + '</span>' +
    '</div>';
}

/* ── 52-week range bar ─────────────────────────────────────────────────── */
function buildW52Bar(current, low, high) {
  if (!low || !high || high === low) return "";
  var pct = Math.max(0, Math.min(100, ((current - low) / (high - low)) * 100));
  var cls = pct > 66 ? "w52-high" : pct < 33 ? "w52-low" : "w52-mid";

  return '<div class="w52-wrap">' +
    '<div class="w52-labels">' +
    '<span>52W Low  ₹' + fmtPrice(low)  + '</span>' +
    '<span>₹' + fmtPrice(current) + ' (' + pct.toFixed(0) + '% of range)</span>' +
    '<span>52W High  ₹' + fmtPrice(high) + '</span>' +
    '</div>' +
    '<div class="w52-track">' +
    '<div class="w52-fill ' + cls + '" style="width:' + pct.toFixed(1) + '%"></div>' +
    '<div class="w52-marker" style="left:' + pct.toFixed(1) + '%"></div>' +
    '</div>' +
    '</div>';
}

/* ── 5-day CSS bar chart ──────────────────────────────────────────────── */
var MAX_BAR_PX = 66;
var MIN_BAR_PX = 6;

function buildMiniChart(chartData) {
  if (!chartData || chartData.length === 0) return "";

  var prices = chartData.map(function (d) { return d.close; });
  var minP   = Math.min.apply(null, prices);
  var maxP   = Math.max.apply(null, prices);
  var range  = maxP - minP;

  var cols = chartData.map(function (d, i) {
    var heightPx = range > 0
      ? Math.round(((d.close - minP) / range) * (MAX_BAR_PX - MIN_BAR_PX)) + MIN_BAR_PX
      : Math.round((MAX_BAR_PX + MIN_BAR_PX) / 2);

    var isUp     = i === 0 || d.close >= chartData[i - 1].close;
    var barClass = isUp ? "bar-up" : "bar-down";

    return (
      '<div class="bar-col">' +
      '<span class="bar-price-lbl">₹' + Math.round(d.close) + '</span>' +
      '<div class="bar-block ' + barClass + '" style="height:' + heightPx + 'px"></div>' +
      '<span class="bar-day-lbl">' + escHtml(d.date) + '</span>' +
      '</div>'
    );
  });

  return (
    '<div class="mini-chart">' +
    '<div class="chart-header">' +
    '  <span class="chart-title">5-day price trend</span>' +
    '  <span class="chart-badge">Assignment 1/2 CSS technique</span>' +
    '</div>' +
    '<div class="bar-row">' + cols.join("") + '</div>' +
    '</div>'
  );
}

/* ── Market cap formatter ─────────────────────────────────────────────── */
function fmtMarketCap(mc) {
  if (!mc) return "—";
  var cr = mc / 1e7;
  if (cr >= 1e5) return "₹" + (cr / 1e5).toFixed(1) + " L.Cr";
  if (cr >= 1e3) return "₹" + Math.round(cr / 1e3)  + "K Cr";
  return "₹" + Math.round(cr) + " Cr";
}

/* ── Volume formatter ─────────────────────────────────────────────────── */
function fmtVolume(v) {
  if (!v) return "—";
  if (v >= 1e7) return (v / 1e7).toFixed(2) + "Cr";
  if (v >= 1e5) return (v / 1e5).toFixed(2) + "L";
  if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
  return String(v);
}

/* ═════════════════════════════════════════════════════════════════════════
   WEBSOCKET — LIVE PRICE FEED                        Assignment 5 analogy
   ─────────────────────────────────────────────────────────────────────────
   WebSocket implementation analogous to Assignment 5 Java Socket programming.
   ═════════════════════════════════════════════════════════════════════════ */

var WS_URL = "ws://localhost:8000/ws/prices";

var _ws               = null;
var _wsReconnectTimer = null;
var _wsReconnectDelay = 3000;
var _wsShuttingDown   = false;

window.addEventListener("beforeunload", function () {
  _wsShuttingDown = true;
  if (_ws) _ws.close();
});

function setWsStatus(state) {
  var dot   = document.getElementById("ws-dot");
  var label = document.getElementById("ws-label");
  if (!dot || !label) return;

  dot.className = "ws-dot ws-" + state;
  var text = { connecting: "Connecting…", connected: "Live", disconnected: "Offline" };
  label.textContent = text[state] || state;
}

function connectWebSocket() {
  if (_wsShuttingDown) return;

  setWsStatus("connecting");

  try {
    _ws = new WebSocket(WS_URL);
  } catch (e) {
    scheduleReconnect();
    return;
  }

  _ws.onopen = function () {
    setWsStatus("connected");
    _wsReconnectDelay = 3000;
    if (_wsReconnectTimer) {
      clearTimeout(_wsReconnectTimer);
      _wsReconnectTimer = null;
    }
    showToast("Live price feed connected.", "success");
  };

  _ws.onmessage = function (event) {
    var msg;
    try { msg = JSON.parse(event.data); } catch (e) { return; }

    if (msg.type === "price_update") {
      handlePriceUpdate(msg.prices, msg.timestamp);
    } else if (msg.type === "connected") {
      console.log("[WS] " + msg.message + " (clients: " + msg.client_count + ")");
    }
  };

  _ws.onclose = function () {
    setWsStatus("disconnected");
    if (!_wsShuttingDown) scheduleReconnect();
  };

  _ws.onerror = function () {
    setWsStatus("disconnected");
  };
}

function scheduleReconnect() {
  if (_wsReconnectTimer) return;
  _wsReconnectTimer = setTimeout(function () {
    _wsReconnectTimer = null;
    connectWebSocket();
  }, _wsReconnectDelay);
  _wsReconnectDelay = Math.min(_wsReconnectDelay * 2, 30000);
}

/* ── Handle incoming price broadcast ─────────────────────────────────── */
function handlePriceUpdate(prices, timestamp) {
  var anyChange = false;

  for (var ticker in prices) {
    if (!Object.prototype.hasOwnProperty.call(prices, ticker)) continue;

    var newPrice = prices[ticker];

    /* Read old price from the inner cpv span (preserves sparkline SVG) */
    var cpvCell  = document.getElementById("cpv-" + ticker);
    var cpCell   = document.getElementById("cp-" + ticker);
    if (!cpCell) continue;

    var oldPrice = parseCellPrice(cpvCell ? cpvCell.textContent : cpCell.textContent);
    var newText  = "₹" + fmtPrice(newPrice);

    if (oldPrice !== newPrice) {
      /* Update only the price span, not the sparkline */
      if (cpvCell) cpvCell.textContent = newText;

      flashCell(cpCell, newPrice > oldPrice);

      var holding = findCachedHolding(ticker);
      if (holding) {
        var pct    = ((newPrice - holding.buy_price) / holding.buy_price) * 100;
        var glCell = document.getElementById("gl-" + ticker);
        if (glCell) {
          var sign3 = pct >= 0 ? "+" : "";
          var newGl = (pct >= 0 ? "▲ " : "▼ ") + sign3 + pct.toFixed(2) + "%";
          if (glCell.textContent !== newGl) {
            glCell.textContent = newGl;
            glCell.className   = "right " + (pct >= 0 ? "gain-positive" : "gain-negative");
            flashCell(glCell, pct >= 0);
          }
        }

        var cvCell = document.getElementById("cv-" + ticker);
        if (cvCell) cvCell.textContent = "₹" + fmt(newPrice * holding.quantity);

        holding.current_price = newPrice;
      }

      anyChange = true;
    }
  }

  if (anyChange) updateSummaryFromCache();
}

/* ── Flash animation ──────────────────────────────────────────────────── */
function flashCell(cell, isUp) {
  cell.classList.remove("flash-up", "flash-down");
  void cell.offsetWidth;  /* force reflow */
  cell.classList.add(isUp ? "flash-up" : "flash-down");

  setTimeout(function () {
    cell.classList.remove("flash-up", "flash-down");
  }, 1900);
}

/* ── Local cache helpers ──────────────────────────────────────────────── */
function findCachedHolding(ticker) {
  for (var i = 0; i < _holdings.length; i++) {
    if (_holdings[i].ticker === ticker) return _holdings[i];
  }
  return null;
}

function parseCellPrice(text) {
  return parseFloat(String(text).replace(/[₹,\s▲▼+]/g, "")) || 0;
}

function updateSummaryFromCache() {
  var totalInvested = 0;
  var totalCurrent  = 0;

  for (var i = 0; i < _holdings.length; i++) {
    var h    = _holdings[i];
    var curr = (h.current_price !== null && h.current_price !== undefined)
               ? h.current_price : h.buy_price;
    totalInvested += h.buy_price * h.quantity;
    totalCurrent  += curr * h.quantity;
  }

  var gain    = totalCurrent - totalInvested;
  var gainPct = totalInvested > 0 ? (gain / totalInvested * 100) : 0;
  var sign    = gain >= 0 ? "+" : "";
  var arrow   = gain >= 0 ? "↑ " : "↓ ";

  var statValue = document.getElementById("stat-value");
  if (!statValue) return;   // replaced by React SummaryCards — skip
  statValue.textContent = "₹" + fmt(totalCurrent);

  var plEl = document.getElementById("stat-pl");
  if (plEl) {
    plEl.textContent = sign + "₹" + fmt(gain);
    plEl.className   = "value " + (gain >= 0 ? "positive" : "negative");
  }

  var plSub = document.getElementById("stat-pl-sub");
  if (plSub) {
    plSub.textContent = arrow + sign + gainPct.toFixed(2) + "% overall return";
  }

  /* Update P&L card accent */
  var plCard = document.getElementById("pl-card");
  if (plCard) {
    plCard.classList.remove("stat-card-green", "stat-card-red", "stat-card-pl");
    plCard.classList.add(gain >= 0 ? "stat-card-green" : "stat-card-red");
  }
}

/* ═════════════════════════════════════════════════════════════════════════
   AI STRATEGY BUILDER
   Assignment 4: MVC — this JS is the View layer.
   Assignment 5-RMI: the "Parse & Save" action triggers a remote call to
                     Groq LLaMA 3 on Groq's servers (via strategy_controller.py).
   ═════════════════════════════════════════════════════════════════════════ */

var _strategies = [];

function loadStrategies() {
  var req = new XMLHttpRequest();
  req.open("GET", API + "/strategies/", true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;
    if (req.status === 200) {
      var data = JSON.parse(req.responseText);
      _strategies = data.strategies || [];
      renderStrategyList(_strategies);
    }
  };
  req.send();
}

function fillStrategyExample(btn) {
  document.getElementById("strategy-text").value = btn.textContent.trim();
  document.getElementById("err-strategy-text").textContent = "";
  document.getElementById("grp-strategy-text").classList.remove("has-error");
  document.getElementById("strategy-text").focus();
}

function validateStrategyText(text) {
  var errEl = document.getElementById("err-strategy-text");
  var grpEl = document.getElementById("grp-strategy-text");
  errEl.textContent = "";
  grpEl.classList.remove("has-error");

  if (!text) {
    grpEl.classList.add("has-error");
    errEl.textContent = "Please describe a trading rule.";
    return false;
  }
  if (text.length < 10) {
    grpEl.classList.add("has-error");
    errEl.textContent = "Strategy must be at least 10 characters.";
    return false;
  }
  return true;
}

function parseAndSaveStrategy() {
  var text  = (document.getElementById("strategy-text").value || "").trim();
  if (!validateStrategyText(text)) return;

  var btn    = document.getElementById("btn-parse-save");
  var parsed = document.getElementById("strategy-parsed-result");

  btn.disabled    = true;
  btn.textContent = "Parsing…";
  parsed.style.display = "none";

  var body = JSON.stringify({ natural_language_rule: text });

  var req = new XMLHttpRequest();
  req.open("POST", API + "/strategies/", true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;

    btn.disabled    = false;
    btn.textContent = "Parse & Save";

    if (req.status === 200 || req.status === 201) {
      var data = JSON.parse(req.responseText);
      renderParsedConfirmation(data);
      _strategies.unshift(data.strategy);
      renderStrategyList(_strategies);
      document.getElementById("strategy-text").value = "";
      showToast("Strategy saved!", "success");
    } else {
      var msg = "Parse failed.";
      try { msg = JSON.parse(req.responseText).detail || msg; } catch(e) {}
      parsed.style.display = "block";
      parsed.innerHTML = '<div class="strategy-parse-error">' + escHtml(msg) + '</div>';
      showToast(msg, "error");
    }
  };
  req.send(body);
}

function renderParsedConfirmation(data) {
  var s   = data.strategy;
  var src = data.parse_source === "claude" ? "Groq LLaMA 3" : "Heuristic parser";

  var condMap = {
    price_drop: "Price drops by",
    price_rise: "Price rises by",
    crosses_ma: "Crosses moving average",
  };
  var condLabel = condMap[s.condition] || s.condition;
  var qty       = s.quantity === -1 ? "all shares" : (s.quantity + " share" + (s.quantity !== 1 ? "s" : ""));
  var refPx     = data.reference_price ? "₹" + fmtPrice(data.reference_price) : "—";

  var html =
    '<div class="strategy-parse-confirm">' +
    '<div class="spc-head">' +
    '  <span class="spc-label">Parsed rule</span>' +
    '  <span class="spc-source">via ' + escHtml(src) + '</span>' +
    '</div>' +
    '<div class="spc-body">' +
    '  <span class="spc-chip spc-ticker">' + escHtml(s.ticker) + '</span>' +
    '  <span class="spc-chip spc-cond">' + escHtml(condLabel) + ' ' +
         (s.condition !== "crosses_ma" ? (s.threshold + '%') : '') + '</span>' +
    '  <span class="spc-arrow">&#8594;</span>' +
    '  <span class="spc-chip spc-action spc-action-' + escHtml(s.action) + '">' +
         escHtml(s.action.toUpperCase()) + ' ' + escHtml(qty) + '</span>' +
    '  <span class="spc-ref">Ref: ' + refPx + '</span>' +
    '</div>' +
    '</div>';

  var el = document.getElementById("strategy-parsed-result");
  el.style.display = "block";
  el.innerHTML = html;
}

function renderStrategyList(strategies) {
  var container = document.getElementById("strategy-list");
  if (!strategies || strategies.length === 0) {
    container.innerHTML = '<div class="strategy-empty">No strategies saved yet. Add one above.</div>';
    return;
  }

  var condMap = { price_drop: "drops", price_rise: "rises", crosses_ma: "crosses MA" };

  var html = '<div class="strategy-items">';
  strategies.forEach(function (s) {
    var isActive = s.is_active;
    var qty      = s.quantity === -1 ? "all" : s.quantity;
    var condLbl  = condMap[s.condition] || s.condition;
    var summary  = escHtml(s.ticker) + " " + condLbl +
                   (s.condition !== "crosses_ma" ? " " + s.threshold + "%" : "") +
                   " → " + (s.action || "?").toUpperCase() + " " + qty;

    html +=
      '<div class="strategy-item' + (isActive ? "" : " strategy-paused") + '" id="si-' + s.id + '">' +
      '<div class="si-rule">' + escHtml(s.natural_language_rule) + '</div>' +
      '<div class="si-summary">' + summary + '</div>' +
      '<div class="si-controls">' +
        '<label class="si-toggle" title="' + (isActive ? "Pause" : "Activate") + ' strategy">' +
          '<input type="checkbox" class="si-toggle-input"' + (isActive ? " checked" : "") +
          ' onchange="toggleStrategy(' + s.id + ', this.checked)" />' +
          '<span class="si-toggle-track">' +
            '<span class="si-toggle-thumb"></span>' +
          '</span>' +
          '<span class="si-toggle-label">' + (isActive ? "Active" : "Paused") + '</span>' +
        '</label>' +
        '<button class="btn btn-danger btn-sm" onclick="deleteStrategy(' + s.id + ')">Delete</button>' +
      '</div>' +
      '</div>';
  });
  html += '</div>';
  container.innerHTML = html;
}

function toggleStrategy(id, isActive) {
  var req = new XMLHttpRequest();
  req.open("PATCH", API + "/strategies/" + id + "/toggle", true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;
    if (req.status === 200) {
      var data = JSON.parse(req.responseText);
      for (var i = 0; i < _strategies.length; i++) {
        if (_strategies[i].id === id) {
          _strategies[i].is_active = data.is_active;
          break;
        }
      }
      renderStrategyList(_strategies);
      showToast("Strategy " + (data.is_active ? "activated" : "paused") + ".", "info");
    }
  };
  req.send();
}

function deleteStrategy(id) {
  var req = new XMLHttpRequest();
  req.open("DELETE", API + "/strategies/" + id, true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;
    if (req.status === 200) {
      _strategies = _strategies.filter(function (s) { return s.id !== id; });
      renderStrategyList(_strategies);
      showToast("Strategy deleted.", "info");
    }
  };
  req.send();
}

function evaluateStrategies() {
  var btn     = document.getElementById("btn-run-strategies");
  var results = document.getElementById("strategy-eval-results");

  btn.disabled    = true;
  btn.textContent = "Running…";
  results.style.display = "none";

  var req = new XMLHttpRequest();
  req.open("POST", API + "/strategies/evaluate", true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;

    btn.disabled    = false;
    btn.textContent = "▶ Run Strategies Now";

    if (req.status === 200) {
      var data = JSON.parse(req.responseText);
      renderEvalResults(data);
    } else {
      results.style.display = "block";
      results.innerHTML = '<div class="eval-error">Evaluation failed. Check server logs.</div>';
    }
  };
  req.send();
}

function renderEvalResults(data) {
  var results = document.getElementById("strategy-eval-results");
  results.style.display = "block";

  var triggeredCount = data.triggered_count || 0;
  var total          = data.evaluated       || 0;

  var html =
    '<div class="eval-wrap">' +
    '<div class="eval-header">' +
    '  <span class="eval-title">Evaluation Results</span>' +
    '  <span class="eval-meta">' + total + ' strategies evaluated · ' +
         triggeredCount + ' triggered</span>' +
    '</div>';

  if (data.triggered && data.triggered.length > 0) {
    html += '<div class="eval-section">';
    html += '<div class="eval-section-title eval-triggered-title">Triggered (' + data.triggered.length + ')</div>';
    data.triggered.forEach(function (t) { html += renderEvalRow(t, true); });
    html += '</div>';
  }

  if (data.not_triggered && data.not_triggered.length > 0) {
    html += '<div class="eval-section">';
    html += '<div class="eval-section-title">Waiting (' + data.not_triggered.length + ')</div>';
    data.not_triggered.forEach(function (t) { html += renderEvalRow(t, false); });
    html += '</div>';
  }

  if (data.errors && data.errors.length > 0) {
    html += '<div class="eval-section">';
    html += '<div class="eval-section-title eval-error-title">Errors (' + data.errors.length + ')</div>';
    data.errors.forEach(function (e) {
      html += '<div class="eval-row eval-error-row">' +
              escHtml(e.ticker || "id " + e.strategy_id) + ': ' +
              escHtml(e.error || "unknown error") +
              '</div>';
    });
    html += '</div>';
  }

  if (total === 0) {
    html += '<div class="eval-empty">No active strategies to evaluate.</div>';
  }

  html += '</div>';
  results.innerHTML = html;
}

function renderEvalRow(t, triggered) {
  var qty      = t.quantity === -1 ? "all" : t.quantity;
  var changeTxt = (t.change_pct !== undefined && t.change_pct !== null)
    ? (t.change_pct >= 0 ? "+" : "") + t.change_pct.toFixed(1) + "%"
    : "";
  var changeCls = t.change_pct >= 0 ? "gain-positive" : "gain-negative";

  return (
    '<div class="eval-row' + (triggered ? " eval-row-triggered" : "") + '">' +
    '<div class="eval-row-left">' +
    '  ' + makeTickerBadge(t.ticker || "") +
    '  <span class="eval-action eval-action-' + escHtml(t.action || "") + '">' +
         (t.action || "?").toUpperCase() + ' ' + qty + '</span>' +
    '</div>' +
    '<div class="eval-row-right">' +
    (t.current_price ? '<span class="eval-price">₹' + fmtPrice(t.current_price) + '</span>' : '') +
    (changeTxt ? '<span class="eval-change ' + changeCls + '">' + changeTxt + '</span>' : '') +
    '</div>' +
    '<div class="eval-msg">' + escHtml(t.message || "") + '</div>' +
    '</div>'
  );
}

/* ═════════════════════════════════════════════════════════════════════════
   PAPER TRADING DESK          Assignment 3: XMLHttpRequest AJAX pattern
   ═════════════════════════════════════════════════════════════════════════ */

var _paperTradeType      = "BUY";   // "BUY" or "SELL"
var _paperLivePrice      = null;    // last fetched live price
var _paperTickerDebounce = null;    // debounce timer

/* ── loadPaperAccount ─────────────────────────────────────────────────────
   Assignment 3: XMLHttpRequest AJAX pattern
   GET /api/paper/account → update cash balance, portfolio value, P&L
   ───────────────────────────────────────────────────────────────────────── */
function loadPaperAccount() {
  // Assignment 3: XMLHttpRequest AJAX pattern
  var req = new XMLHttpRequest();
  req.open("GET", API + "/paper/account", true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;
    if (req.status >= 200 && req.status < 300) {
      var data = JSON.parse(req.responseText);

      var cashEl = document.getElementById("paper-cash-balance");
      if (cashEl) cashEl.textContent = "₹" + fmt(data.virtual_cash);

      var pvEl = document.getElementById("paper-portfolio-value");
      if (pvEl) pvEl.textContent = "₹" + fmt(data.total_portfolio_value);

      var plEl = document.getElementById("paper-total-pl");
      if (plEl) {
        var pl   = data.total_pl;
        var sign = pl >= 0 ? "+" : "";
        plEl.textContent = sign + "₹" + fmt(pl);
        plEl.className   = "paper-port-stat-val " + (pl >= 0 ? "gain-positive" : "gain-negative");
      }
    }
  };
  req.send();
}

/* ── loadPaperPositions ───────────────────────────────────────────────────
   Assignment 3: XMLHttpRequest AJAX pattern
   GET /api/paper/positions → render open positions table
   ───────────────────────────────────────────────────────────────────────── */
function loadPaperPositions() {
  // Assignment 3: XMLHttpRequest AJAX pattern
  var req = new XMLHttpRequest();
  req.open("GET", API + "/paper/positions", true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;
    if (req.status >= 200 && req.status < 300) {
      renderPaperPositions(JSON.parse(req.responseText));
    }
  };
  req.send();
}

function renderPaperPositions(positions) {
  var emptyEl = document.getElementById("paper-positions-empty");
  var tableEl = document.getElementById("paper-positions-table");
  var tbody   = document.getElementById("paper-positions-tbody");

  if (!positions || positions.length === 0) {
    if (emptyEl) emptyEl.style.display = "block";
    if (tableEl) tableEl.style.display = "none";
    return;
  }

  if (emptyEl) emptyEl.style.display = "none";
  if (tableEl) tableEl.style.display = "table";

  var html = "";
  positions.forEach(function (pos) {
    var plAbs  = pos.pl_abs;
    var plPct  = pos.pl_pct;
    var plCls  = plAbs >= 0 ? "gain-positive" : "gain-negative";
    var plSign = plAbs >= 0 ? "+" : "";

    html +=
      '<tr class="row-animate">' +
      '<td>' + makeTickerBadge(pos.ticker) + '</td>' +
      '<td class="right">' + pos.quantity + '</td>' +
      '<td class="right">₹' + fmtPrice(pos.entry_price)   + '</td>' +
      '<td class="right">₹' + fmtPrice(pos.current_price) + '</td>' +
      '<td class="right ' + plCls + '">' + plSign + '₹' + fmt(plAbs)  + '</td>' +
      '<td class="right ' + plCls + '">' + plSign + plPct + '%</td>' +
      '<td>' +
      '  <button class="btn btn-danger btn-sm"' +
      '    onclick="quickSellAll(\'' + escHtml(pos.ticker) + '\',' + pos.quantity + ')">' +
      '    Sell All' +
      '  </button>' +
      '</td>' +
      '</tr>';
  });

  if (tbody) tbody.innerHTML = html;
}

/* ── executePaperTrade ────────────────────────────────────────────────────
   Assignment 3: XMLHttpRequest AJAX pattern
   POST /api/paper/trade → confirm or show error, reload account + positions
   ───────────────────────────────────────────────────────────────────────── */
function executePaperTrade(ticker, type, quantity) {
  // Assignment 3: XMLHttpRequest AJAX pattern
  var msgEl = document.getElementById("paper-trade-msg");
  var btn   = document.getElementById("paper-execute-btn");

  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Executing…'; }
  if (msgEl) { msgEl.style.display = "none"; }

  var req = new XMLHttpRequest();
  req.open("POST", API + "/paper/trade", true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;

    if (btn) { btn.disabled = false; btn.textContent = "Execute Trade"; }

    if (req.status >= 200 && req.status < 300) {
      var data = JSON.parse(req.responseText);

      if (msgEl) {
        msgEl.style.display = "block";
        msgEl.className     = "paper-trade-msg paper-trade-success";
        msgEl.innerHTML =
          '<strong>' + escHtml(data.message) + '</strong><br>' +
          'New balance: <strong>₹' + fmt(data.new_cash_balance) + '</strong>';
      }
      showToast(data.message, "success");

      /* Clear form inputs */
      var qtyEl = document.getElementById("paper-qty");
      if (qtyEl) qtyEl.value = "";
      _paperLivePrice = null;
      updatePaperEstimate();

      loadPaperAccount();
      loadPaperPositions();

    } else {
      var errMsg = "Trade failed.";
      try { errMsg = JSON.parse(req.responseText).detail || errMsg; } catch (e) {}

      if (msgEl) {
        msgEl.style.display = "block";
        msgEl.className     = "paper-trade-msg paper-trade-error";
        msgEl.innerHTML     = '<strong>Error:</strong> ' + escHtml(errMsg);
      }
      showToast(errMsg, "error");
    }
  };

  req.send(JSON.stringify({ ticker: ticker, trade_type: type, quantity: parseInt(quantity, 10) }));
}

/* ── loadTradeHistory ─────────────────────────────────────────────────────
   Assignment 3: XMLHttpRequest AJAX pattern
   GET /api/paper/history → render closed trades table + total P&L
   ───────────────────────────────────────────────────────────────────────── */
function loadTradeHistory() {
  // Assignment 3: XMLHttpRequest AJAX pattern
  var req = new XMLHttpRequest();
  req.open("GET", API + "/paper/history", true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;
    if (req.status >= 200 && req.status < 300) {
      renderTradeHistory(JSON.parse(req.responseText));
    }
  };
  req.send();
}

function renderTradeHistory(data) {
  var tbody  = document.getElementById("paper-history-tbody");
  var footer = document.getElementById("paper-history-footer");
  var meta   = document.getElementById("paper-history-meta");

  var trades = data.trades || [];

  if (meta) {
    meta.textContent = trades.length
      ? "(" + trades.length + " closed trade" + (trades.length !== 1 ? "s" : "") + ")"
      : "(no trades yet)";
  }

  if (trades.length === 0) {
    if (tbody)  tbody.innerHTML    = '<tr class="row-empty"><td colspan="6">No closed trades yet.</td></tr>';
    if (footer) footer.style.display = "none";
    return;
  }

  var html = "";
  trades.forEach(function (t) {
    var pl     = t.profit_loss || 0;
    var plCls  = pl >= 0 ? "gain-positive" : "gain-negative";
    var plSign = pl >= 0 ? "+" : "";
    var dateStr = t.timestamp ? t.timestamp.slice(0, 10) : "—";

    html +=
      '<tr class="row-animate">' +
      '<td>' + makeTickerBadge(t.ticker) + '</td>' +
      '<td>' + makeRecPill(t.trade_type)  + '</td>' +
      '<td class="right">' + t.quantity + '</td>' +
      '<td class="right">₹' + fmtPrice(t.entry_price) + '</td>' +
      '<td class="right ' + plCls + '">' + plSign + '₹' + fmt(pl) + '</td>' +
      '<td style="color:var(--text-muted);font-size:.76rem">' + escHtml(dateStr) + '</td>' +
      '</tr>';
  });

  if (tbody) tbody.innerHTML = html;

  var totalPl  = data.total_pl || 0;
  var totCls   = totalPl >= 0 ? "gain-positive" : "gain-negative";
  var totSign  = totalPl >= 0 ? "+" : "";

  var plEl = document.getElementById("paper-total-realised-pl");
  if (plEl) {
    plEl.textContent = totSign + "₹" + fmt(totalPl);
    plEl.className   = totCls;
  }
  if (footer) footer.style.display = "flex";
}

/* ── resetPaperAccount ────────────────────────────────────────────────────
   Assignment 3: XMLHttpRequest AJAX pattern
   POST /api/paper/reset → wipe trades, restore ₹1,00,000
   ───────────────────────────────────────────────────────────────────────── */
function resetPaperAccount() {
  if (!confirm("Reset all paper trades and restore ₹1,00,000 virtual cash?")) return;

  // Assignment 3: XMLHttpRequest AJAX pattern
  var req = new XMLHttpRequest();
  req.open("POST", API + "/paper/reset", true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;
    if (req.status >= 200 && req.status < 300) {
      showToast("Paper account reset. ₹1,00,000 restored.", "success");
      /* Clear form */
      var tickerEl = document.getElementById("paper-ticker");
      var qtyEl    = document.getElementById("paper-qty");
      var msgEl    = document.getElementById("paper-trade-msg");
      if (tickerEl) tickerEl.value = "";
      if (qtyEl)    qtyEl.value    = "";
      if (msgEl)    msgEl.style.display = "none";
      _paperLivePrice = null;
      updatePaperEstimate();
      /* Hide price hint */
      var hintEl = document.getElementById("paper-price-hint");
      if (hintEl) hintEl.style.display = "none";
      loadPaperAccount();
      loadPaperPositions();
      loadTradeHistory();
    } else {
      showToast("Reset failed.", "error");
    }
  };
  req.send();
}

/* ── Paper trade form helpers ─────────────────────────────────────────────── */

function setPaperTradeType(type) {
  _paperTradeType = type;
  var buyBtn  = document.getElementById("paper-type-buy");
  var sellBtn = document.getElementById("paper-type-sell");
  if (!buyBtn || !sellBtn) return;

  if (type === "BUY") {
    buyBtn.classList.add("paper-type-active");
    sellBtn.classList.remove("paper-type-active");
  } else {
    sellBtn.classList.add("paper-type-active");
    buyBtn.classList.remove("paper-type-active");
  }
}

function onPaperTickerInput(val) {
  var ticker   = val.trim().toUpperCase();
  var hintEl   = document.getElementById("paper-price-hint");
  var priceVal = document.getElementById("paper-live-price-val");

  _paperLivePrice = null;
  updatePaperEstimate();

  if (!ticker || ticker.length < 2) {
    if (hintEl) hintEl.style.display = "none";
    return;
  }

  if (hintEl) hintEl.style.display = "flex";
  if (priceVal) priceVal.textContent = "fetching…";

  /* Debounce: fire 700 ms after user stops typing */
  clearTimeout(_paperTickerDebounce);
  _paperTickerDebounce = setTimeout(function () {
    fetchPaperLivePrice(ticker, function (price) {
      _paperLivePrice = price;
      if (priceVal) priceVal.textContent = price ? ("₹" + fmtPrice(price)) : "unavailable";
      updatePaperEstimate();
    });
  }, 700);
}

function fetchPaperLivePrice(ticker, callback) {
  // Assignment 3: XMLHttpRequest AJAX pattern
  var req = new XMLHttpRequest();
  req.open("GET", API + "/analyze/" + encodeURIComponent(ticker), true);
  req.setRequestHeader("Content-Type", "application/json");

  req.onreadystatechange = function () {
    if (req.readyState !== 4) return;
    if (req.status === 200) {
      try {
        var data  = JSON.parse(req.responseText);
        var price = data.metrics && data.metrics.current_price ? data.metrics.current_price : null;
        callback(price);
      } catch (e) {
        callback(null);
      }
    } else {
      callback(null);
    }
  };
  req.send();
}

function updatePaperEstimate() {
  var qtyEl    = document.getElementById("paper-qty");
  var estEl    = document.getElementById("paper-estimate");
  var estValEl = document.getElementById("paper-estimate-val");

  var qty = parseInt((qtyEl && qtyEl.value) || "0", 10);

  if (!_paperLivePrice || !qty || qty <= 0) {
    if (estEl) estEl.style.display = "none";
    return;
  }

  var total = Math.round(_paperLivePrice * qty * 100) / 100;
  if (estEl)    estEl.style.display    = "flex";
  if (estValEl) estValEl.textContent   = "₹" + fmt(total);
}

function paperExecuteClicked() {
  var tickerEl = document.getElementById("paper-ticker");
  var qtyEl    = document.getElementById("paper-qty");
  var msgEl    = document.getElementById("paper-trade-msg");

  var ticker = (tickerEl && tickerEl.value.trim().toUpperCase()) || "";
  var qty    = parseInt((qtyEl && qtyEl.value) || "0", 10);

  if (msgEl) { msgEl.style.display = "none"; }

  if (!ticker) {
    if (msgEl) {
      msgEl.style.display = "block";
      msgEl.className     = "paper-trade-msg paper-trade-error";
      msgEl.textContent   = "Please enter a ticker symbol.";
    }
    return;
  }
  if (!qty || qty < 1) {
    if (msgEl) {
      msgEl.style.display = "block";
      msgEl.className     = "paper-trade-msg paper-trade-error";
      msgEl.textContent   = "Please enter a valid quantity (≥ 1).";
    }
    return;
  }

  executePaperTrade(ticker, _paperTradeType, qty);
}

function quickSellAll(ticker, quantity) {
  /* Pre-fill the form so the user can see what's happening */
  var tickerEl = document.getElementById("paper-ticker");
  var qtyEl    = document.getElementById("paper-qty");
  if (tickerEl) tickerEl.value = ticker;
  if (qtyEl)    qtyEl.value    = quantity;
  setPaperTradeType("SELL");

  executePaperTrade(ticker, "SELL", quantity);
}

function toggleTradeHistory() {
  var body      = document.getElementById("paper-history-body");
  var toggleBtn = document.getElementById("paper-history-toggle");
  if (!body) return;

  var isOpen = body.style.display !== "none";
  body.style.display = isOpen ? "none" : "block";
  if (toggleBtn) toggleBtn.classList.toggle("paper-history-open", !isOpen);

  /* Load on first expand */
  if (!isOpen) loadTradeHistory();
}

/* ─────────────────────────────────────────────────────────────────────────
   INIT  (Assignment 3: trigger XHR on page load + Assignment 5: open WS)
   ───────────────────────────────────────────────────────────────────────── */
window.onload = function () {
  /* Market status + clock */
  updateClock();
  updateMarketStatus();
  setInterval(updateClock, 1000);
  setInterval(updateMarketStatus, 60000);
  setInterval(updateLastSyncedDisplay, 60000);

  /* Data */
  loadHoldings();
  loadSummary();
  loadStrategies();
  loadPaperAccount();
  loadPaperPositions();
  connectWebSocket();
};
