"""
analysis.py — Stock analysis module.

Mounted at /api/analyze in main.py.

  GET  /api/analyze/{ticker}   — rule-based analysis (yfinance + local logic)
  POST /api/analyze/portfolio  — Claude AI full-portfolio analysis (needs API key)

The core logic lives in analyze_stock() which is a plain function so it can
be imported and unit-tested independently of FastAPI.
"""

import os
import json
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from dotenv import load_dotenv
import yfinance as yf

from models import Holding, get_db

load_dotenv()

router = APIRouter()

GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")

from groq import Groq
client = Groq(api_key=GROQ_API_KEY) if GROQ_API_KEY else None


# ── Mock data fallback ─────────────────────────────────────────────────────────
# Used when yfinance is rate-limited or the market is closed.

import random

_MOCK: dict[str, dict] = {
    "RELIANCE.NS":  {"current_price": 2891.45, "week_52_high": 3024.90, "week_52_low": 2220.30, "pe_ratio": 28.4, "eps": 102.0, "volume": 4_250_000, "market_cap": 19_580_000_000_000, "sector": "Energy",       "company_name": "Reliance Industries Ltd"},
    "TCS.NS":       {"current_price": 3625.80, "week_52_high": 4592.25, "week_52_low": 3056.05, "pe_ratio": 31.2, "eps": 116.2, "volume": 3_180_000, "market_cap": 13_190_000_000_000, "sector": "Technology",    "company_name": "Tata Consultancy Services Ltd"},
    "INFY.NS":      {"current_price": 1498.60, "week_52_high": 1953.90, "week_52_low": 1358.35, "pe_ratio": 24.7, "eps":  60.7, "volume": 6_420_000, "market_cap":  6_220_000_000_000, "sector": "Technology",    "company_name": "Infosys Ltd"},
    "HDFCBANK.NS":  {"current_price": 1642.30, "week_52_high": 1880.00, "week_52_low": 1363.55, "pe_ratio": 19.8, "eps":  82.9, "volume": 8_110_000, "market_cap": 12_490_000_000_000, "sector": "Financial",     "company_name": "HDFC Bank Ltd"},
    "WIPRO.NS":     {"current_price":  462.15, "week_52_high":  571.40, "week_52_low":  399.70, "pe_ratio": 22.3, "eps":  20.7, "volume": 5_670_000, "market_cap":  2_420_000_000_000, "sector": "Technology",    "company_name": "Wipro Ltd"},
    "ICICIBANK.NS": {"current_price": 1245.80, "week_52_high": 1362.35, "week_52_low":  970.20, "pe_ratio": 18.2, "eps":  68.5, "volume": 9_320_000, "market_cap":  8_760_000_000_000, "sector": "Financial",     "company_name": "ICICI Bank Ltd"},
    "SBIN.NS":      {"current_price":  810.45, "week_52_high":  912.10, "week_52_low":  600.65, "pe_ratio": 11.4, "eps":  71.1, "volume":12_500_000, "market_cap":  7_230_000_000_000, "sector": "Financial",     "company_name": "State Bank of India"},
    "TATAMOTORS.NS":{"current_price":  875.30, "week_52_high": 1065.60, "week_52_low":  722.40, "pe_ratio":  8.2, "eps": 106.7, "volume": 7_840_000, "market_cap":  3_210_000_000_000, "sector": "Automotive",   "company_name": "Tata Motors Ltd"},
    "BAJFINANCE.NS":{"current_price": 7120.00, "week_52_high": 8191.95, "week_52_low": 6187.80, "pe_ratio": 29.5, "eps": 241.4, "volume": 1_980_000, "market_cap":  4_300_000_000_000, "sector": "Financial",     "company_name": "Bajaj Finance Ltd"},
    "MARUTI.NS":    {"current_price":12850.00, "week_52_high":13680.00, "week_52_low": 9634.75, "pe_ratio": 27.8, "eps": 462.2, "volume":   480_000, "market_cap":  3_880_000_000_000, "sector": "Automotive",   "company_name": "Maruti Suzuki India Ltd"},
}

def _mock_for(ticker: str) -> dict:
    """Return stored mock or generate plausible synthetic data."""
    if ticker in _MOCK:
        return dict(_MOCK[ticker])
    return {
        "current_price": 1000.00,
        "week_52_high":  1250.00,
        "week_52_low":    750.00,
        "pe_ratio":        25.0,
        "eps":             40.0,
        "volume":     2_000_000,
        "market_cap": None,
        "sector":     None,
        "company_name": ticker,
        "data_source": "synthetic_mock",
    }


def _mock_chart_data(ticker: str, base_price: float) -> list:
    """
    Generate deterministic fake 5-day close prices for mock fallbacks.
    Uses a seeded RNG so the same ticker always produces the same shape.
    """
    rng  = random.Random(hash(ticker) & 0x7FFF_FFFF)
    days = ["Mon", "Tue", "Wed", "Thu", "Fri"]
    price = base_price * rng.uniform(0.95, 0.99)
    data  = []
    for day in days[:-1]:
        price = price * (1 + rng.uniform(-0.02, 0.02))
        data.append({"date": day, "close": round(price, 2)})
    data.append({"date": "Fri", "close": base_price})   # last day = current
    return data


# ── yfinance data fetchers ─────────────────────────────────────────────────────

def _parse_info(info: dict, ticker: str) -> dict:
    """Extract common fields from a yfinance info dict."""
    current_price = (
        info.get("currentPrice")
        or info.get("regularMarketPrice")
        or info.get("previousClose")
    )
    if not current_price:
        raise ValueError("No price in info dict")
    return {
        "current_price": round(float(current_price), 2),
        "week_52_high":  round(float(info["fiftyTwoWeekHigh"]), 2) if info.get("fiftyTwoWeekHigh") else None,
        "week_52_low":   round(float(info["fiftyTwoWeekLow"]),  2) if info.get("fiftyTwoWeekLow")  else None,
        "pe_ratio":      round(float(info["trailingPE"]), 2)       if info.get("trailingPE")       else None,
        "eps":           round(float(info["trailingEps"]), 2)      if info.get("trailingEps")      else None,
        "volume":        int(info.get("regularMarketVolume") or info.get("averageVolume") or 0) or None,
        "market_cap":    info.get("marketCap"),
        "sector":        info.get("sector"),
        "company_name":  info.get("longName") or info.get("shortName") or ticker,
    }


def _fetch_market_data(ticker: str) -> dict:
    """
    Fetch real-time market data for portfolio analysis.
    Returns current_price, week_52_high/low, pe_ratio, volume, sma_20, sma_50.
    Falls back to mock data on any exception.
    """
    try:
        t    = yf.Ticker(ticker)
        info = t.info
        data = _parse_info(info, ticker)

        # Simple Moving Averages from daily history
        hist   = t.history(period="60d")
        closes = hist["Close"].dropna().tolist()
        data["sma_20"]      = round(sum(closes[-20:]) / min(len(closes), 20), 2) if closes else None
        data["sma_50"]      = round(sum(closes[-50:]) / min(len(closes), 50), 2) if closes else None
        data["data_source"] = "yfinance"
        return data

    except Exception as exc:
        fallback = _mock_for(ticker)
        fallback["data_source"] = f"mock (yfinance error: {exc})"
        fallback["sma_20"]      = None
        fallback["sma_50"]      = None
        return fallback


def _fetch_extended_data(ticker: str) -> dict:
    """
    Like _fetch_market_data but also fetches the 5-day price history
    needed by the CSS bar chart in the frontend.
    Used by the external stock analyzer (Phase 2).
    """
    try:
        t    = yf.Ticker(ticker)
        info = t.info
        data = _parse_info(info, ticker)

        # 60-day history for SMAs
        hist   = t.history(period="60d")
        closes = hist["Close"].dropna().tolist()
        data["sma_20"] = round(sum(closes[-20:]) / min(len(closes), 20), 2) if closes else None
        data["sma_50"] = round(sum(closes[-50:]) / min(len(closes), 50), 2) if closes else None

        # Last ≤5 trading sessions for the mini chart
        chart_rows = hist.tail(5)
        chart_data = []
        for ts, row in chart_rows.iterrows():
            # ts is a pandas Timestamp — format to abbreviated weekday
            chart_data.append({
                "date":  ts.strftime("%a"),
                "close": round(float(row["Close"]), 2),
            })
        data["chart_data"] = chart_data
        data["data_source"] = "yfinance"
        return data

    except Exception as exc:
        fallback = _mock_for(ticker)
        fallback["data_source"] = f"mock (yfinance error: {exc})"
        fallback["sma_20"]      = None
        fallback["sma_50"]      = None
        fallback["chart_data"]  = _mock_chart_data(ticker, fallback["current_price"])
        return fallback


# ── Recommendation engine ──────────────────────────────────────────────────────

def _week52_position(current: float, low: float | None, high: float | None) -> float | None:
    """Percentage position within the 52-week range (0 = at low, 100 = at high)."""
    if low is None or high is None or high == low:
        return None
    return round((current - low) / (high - low) * 100, 1)


def _sma_signal(current: float, sma_20: float | None, sma_50: float | None) -> str:
    """
    Derive a trend signal from SMA comparison.
      BULLISH  — price above both SMAs and SMA20 > SMA50 (golden cross territory)
      BEARISH  — price below SMA20
      NEUTRAL  — anything else
    """
    if sma_20 is None or sma_50 is None:
        return "NEUTRAL"
    if current > sma_20 > sma_50:
        return "BULLISH"
    if current < sma_20:
        return "BEARISH"
    return "NEUTRAL"


def _build_reasoning(
    ticker: str,
    change_pct: float,
    recommendation: str,
    w52_pos: float | None,
    sma_signal: str,
    pe_ratio: float | None,
) -> str:
    """Produce a 2–3 sentence reasoning string from the computed metrics."""
    # Sentence 1: P/L position
    if change_pct >= 0:
        s1 = (
            f"{ticker} is up {change_pct:.1f}% from your buy price"
            + (f", trading at {w52_pos:.0f}% of its 52-week range." if w52_pos is not None else ".")
        )
    else:
        s1 = (
            f"{ticker} is down {abs(change_pct):.1f}% from your buy price"
            + (f", currently at {w52_pos:.0f}% of its 52-week range." if w52_pos is not None else ".")
        )

    # Sentence 2: SMA trend
    sma_map = {
        "BULLISH": "The short-term trend is bullish — price is above both the 20-day and 50-day moving averages.",
        "BEARISH": "The short-term trend is bearish — price has dipped below the 20-day moving average.",
        "NEUTRAL": "Price action is neutral relative to the moving averages.",
    }
    s2 = sma_map[sma_signal]

    # Sentence 3: Recommendation rationale
    if recommendation == "Sell":
        s3 = f"With a gain exceeding 15%, consider taking profits to lock in returns."
    elif recommendation == "Buy More":
        s3 = (
            "The stock is trading near its 52-week lows with significant downside already priced in "
            "— adding to the position at this level could lower your average cost."
        )
    else:  # Hold
        if change_pct < -5:
            s3 = (
                "The stock is below your cost but the 52-week position suggests it is not at an extreme low; "
                "hold and monitor for a clearer entry signal."
            )
        elif pe_ratio and pe_ratio > 40:
            s3 = f"Valuation is elevated (PE {pe_ratio:.1f}x); hold current position and avoid adding at this price."
        else:
            s3 = "The stock is within a normal trading range from your entry — maintain the position."

    return f"{s1} {s2} {s3}"


# ── Standalone recommendation (no buy_price reference) ────────────────────────

def _standalone_recommendation(market: dict) -> tuple[str, str]:
    """
    Derive Buy / Hold / Sell without knowing the user's entry price.
    Uses only technical signals: SMA crossover + 52-week position + PE.

    Returns (recommendation_str, reasoning_str).
    """
    current  = market["current_price"]
    w52_pos  = _week52_position(current, market.get("week_52_low"), market.get("week_52_high"))
    trend    = _sma_signal(current, market.get("sma_20"), market.get("sma_50"))
    pe       = market.get("pe_ratio")

    # ── Primary signal: SMA trend ────────────────────────────────────────────
    if trend == "BULLISH":
        if w52_pos is not None and w52_pos > 80:
            rec = "Hold"
            s1  = (f"Price is in bullish momentum but already at {w52_pos:.0f}% of its "
                   f"52-week range — near-term upside may be limited.")
        else:
            rec = "Buy"
            s1  = ("Price is above both the 20-day and 50-day moving averages, "
                   "indicating healthy short-term momentum.")
    elif trend == "BEARISH":
        if w52_pos is not None and w52_pos < 20:
            rec = "Buy"
            s1  = (f"Price is below its 20-day moving average but near a 52-week low "
                   f"({w52_pos:.0f}% of range) — a potential value accumulation zone.")
        else:
            rec = "Hold"
            s1  = ("Price has slipped below its 20-day moving average — "
                   "short-term trend is weak; wait for stabilisation before adding.")
    else:  # NEUTRAL
        if w52_pos is not None and w52_pos < 20:
            rec = "Buy"
            s1  = (f"Price is near the bottom of its 52-week range ({w52_pos:.0f}%) "
                   f"with neutral momentum — may offer a value entry point.")
        elif w52_pos is not None and w52_pos > 80:
            rec = "Hold"
            s1  = (f"Price is near the top of its 52-week range ({w52_pos:.0f}%) "
                   f"with neutral momentum — hold and watch for direction.")
        else:
            rec = "Hold"
            s1  = "Price action is neutral relative to both moving averages and the annual range."

    # ── Valuation context (sentence 2) ───────────────────────────────────────
    if pe:
        if pe > 45:
            s2 = f"The PE of {pe:.1f}x is elevated — factor in valuation risk."
        elif pe < 12:
            s2 = f"The PE of {pe:.1f}x appears cheap relative to historical market averages."
        else:
            s2 = f"The PE of {pe:.1f}x is within a reasonable range."
    else:
        s2 = "PE data is unavailable for this ticker."

    return rec, f"{s1} {s2}"


# ── Standalone external analysis (no portfolio holding required) ───────────────

def analyze_external_stock(ticker: str) -> dict:
    """
    Phase 2 — Analyze ANY ticker without it being in the portfolio.
    Fetches extended market data including 5-day history for the CSS chart.
    """
    market = _fetch_extended_data(ticker)
    rec, reasoning = _standalone_recommendation(market)

    current = market["current_price"]
    w52_pos = _week52_position(current, market.get("week_52_low"), market.get("week_52_high"))
    trend   = _sma_signal(current, market.get("sma_20"), market.get("sma_50"))

    chart_data  = market.get("chart_data", [])
    last_5_days = [round(d["close"], 2) for d in chart_data]

    return {
        # ── Top-level fields (spec-required) ─────────────────────────────────
        "ticker":         ticker,
        "company_name":   market.get("company_name") or ticker,
        "sector":         market.get("sector"),
        "recommendation": rec,
        "reasoning":      reasoning,
        "analysis_type":  "external",
        # Flat convenience fields at the top level
        "current_price":  current,
        "week52_high":    market.get("week_52_high"),
        "week52_low":     market.get("week_52_low"),
        "pe_ratio":       market.get("pe_ratio"),
        "volume":         market.get("volume"),
        "last_5_days":    last_5_days,          # array of closing prices
        # ── Nested metrics dict (used by dashboard.js renderExternalResult) ──
        "metrics": {
            "current_price":       current,
            "week_52_high":        market.get("week_52_high"),
            "week_52_low":         market.get("week_52_low"),
            "pe_ratio":            market.get("pe_ratio"),
            "eps":                 market.get("eps"),
            "volume":              market.get("volume"),
            "market_cap":          market.get("market_cap"),
            "sma_20":              market.get("sma_20"),
            "sma_50":              market.get("sma_50"),
            "week52_position_pct": w52_pos,
            "sma_signal":          trend,
            "data_source":         market.get("data_source"),
        },
        "chart_data": chart_data,               # array of {date, close} for CSS chart
    }


# ── Public function (importable / unit-testable) ───────────────────────────────

def analyze_stock(ticker: str, buy_price: float, quantity: int) -> dict:
    """
    Core analysis function.

    Parameters
    ----------
    ticker    : Yahoo Finance ticker symbol e.g. "INFY.NS"
    buy_price : Your average cost per share (INR)
    quantity  : Number of shares held

    Returns
    -------
    dict with keys:
      ticker, buy_price, quantity,
      metrics   — current_price, week_52_high/low, pe_ratio, volume, sma_20, sma_50,
                   change_pct, week52_position_pct, sma_signal, data_source
      recommendation — "Buy More" | "Hold" | "Sell"
      reasoning      — 2-3 sentence explanation
      financials     — total_invested, current_value, unrealised_pl
    """
    market = _fetch_market_data(ticker)
    current = market["current_price"]

    # ── Core calculation ──────────────────────────────────────────────────────
    change_pct = round((current - buy_price) / buy_price * 100, 2)
    w52_pos    = _week52_position(current, market.get("week_52_low"), market.get("week_52_high"))
    trend      = _sma_signal(current, market.get("sma_20"), market.get("sma_50"))

    # ── Recommendation rules ──────────────────────────────────────────────────
    #
    #  change_pct > +15 %          → Sell        (lock in profit)
    #  change_pct < -5 %           → Buy More    (if near 52-week low, i.e. w52_pos < 30)
    #                              → Hold        (if not clearly oversold)
    #  -5 % ≤ change_pct ≤ +15 %  → Hold        (base case)
    #
    #  SMA overlay (nuance, doesn't override the primary rule):
    #  • If Hold and trend BULLISH  → stay Hold  (momentum is fine)
    #  • If Hold and trend BEARISH  → stays Hold (don't panic-sell inside the band)
    #
    if change_pct > 15:
        recommendation = "Sell"
    elif change_pct < -5:
        # 52-week position gives extra nuance
        if w52_pos is not None and w52_pos < 30:
            recommendation = "Buy More"   # near 52-week low → good accumulation zone
        else:
            recommendation = "Hold"       # down but not at an extreme low
    else:
        recommendation = "Hold"

    reasoning = _build_reasoning(ticker, change_pct, recommendation, w52_pos, trend, market.get("pe_ratio"))

    # ── Financial summary ────────────────────────────────────────────────────
    total_invested  = round(buy_price * quantity, 2)
    current_value   = round(current  * quantity, 2)
    unrealised_pl   = round(current_value - total_invested, 2)

    return {
        "ticker":         ticker,
        "buy_price":      buy_price,
        "quantity":       quantity,
        "recommendation": recommendation,
        "reasoning":      reasoning,
        "metrics": {
            "current_price":       current,
            "week_52_high":        market.get("week_52_high"),
            "week_52_low":         market.get("week_52_low"),
            "pe_ratio":            market.get("pe_ratio"),
            "volume":              market.get("volume"),
            "sma_20":              market.get("sma_20"),
            "sma_50":              market.get("sma_50"),
            "change_pct":          change_pct,
            "week52_position_pct": w52_pos,
            "sma_signal":          trend,
            "data_source":         market.get("data_source"),
        },
        "financials": {
            "total_invested":  total_invested,
            "current_value":   current_value,
            "unrealised_pl":   unrealised_pl,
            "currency":        "INR",
        },
    }


# ══════════════════════════════════════════════════════════════════════════════
# PHASE 3 — AI STRATEGY PARSER
#
# Assignment 5-RMI concept:
#   Claude API acts as a remote object that processes strategy parsing,
#   analogous to Assignment 5-RMI where QuizImpl processes answers remotely.
#   Here the 'method call' is sending natural language to Claude and receiving
#   a structured JSON trading rule — exactly like calling a method on a remote
#   object via RMI stub/skeleton, but over HTTP instead of Java serialisation.
#
#   Java RMI parallel:
#     StrategyParser stub  ≈  this parse_strategy() function
#     Anthropic endpoint   ≈  the RMI registry + skeleton
#     Claude claude-sonnet-4-6          ≈  the remote QuizImpl object
#     JSON response        ≈  the serialised return value
# ══════════════════════════════════════════════════════════════════════════════

STRATEGY_SYSTEM_PROMPT = (
    "You are a trading rule parser. Extract ticker, condition "
    "(price_drop/price_rise/crosses_ma), threshold (number), action (buy/sell), "
    "quantity from the user's rule. Return only valid JSON with keys: "
    "ticker, condition, threshold, action, quantity. "
    "Infer .NS suffix for NSE Indian stocks if not specified. "
    "If quantity is 'all', use -1. "
    "Example output: "
    '{"ticker":"TCS.NS","condition":"price_drop","threshold":5,"action":"buy","quantity":10}'
)


def _parse_strategy_heuristic(text: str) -> dict:
    """
    Regex/keyword fallback parser used when ANTHROPIC_API_KEY is not set.
    Returns the same shape as the Claude-powered parser.
    """
    import re

    text_up  = text.upper()
    text_low = text.lower()

    # ── Ticker ────────────────────────────────────────────────────────────────
    # Known Indian stock name → NSE ticker map
    _name_map = {
        "TCS": "TCS.NS", "INFOSYS": "INFY.NS", "INFY": "INFY.NS",
        "RELIANCE": "RELIANCE.NS", "HDFCBANK": "HDFCBANK.NS", "HDFC": "HDFCBANK.NS",
        "WIPRO": "WIPRO.NS", "ICICIBANK": "ICICIBANK.NS", "ICICI": "ICICIBANK.NS",
        "SBIN": "SBIN.NS", "SBI": "SBIN.NS", "BAJFINANCE": "BAJFINANCE.NS",
        "TATAMOTORS": "TATAMOTORS.NS", "TATA MOTORS": "TATAMOTORS.NS",
        "MARUTI": "MARUTI.NS",
    }
    ticker = "UNKNOWN.NS"
    for name, sym in _name_map.items():
        if name in text_up:
            ticker = sym
            break
    if ticker == "UNKNOWN.NS":
        # Try to find a raw WORD.NS / WORD.BO pattern
        m = re.search(r'\b([A-Z][A-Z0-9&]{1,9}(?:\.NS|\.BO))\b', text_up)
        if m:
            ticker = m.group(1)

    # ── Condition ─────────────────────────────────────────────────────────────
    if any(w in text_low for w in ["drop", "fall", "decrease", "decline", "down", "below"]):
        condition = "price_drop"
    elif any(w in text_low for w in ["rise", "gain", "increase", "up", "above", "surpass"]):
        condition = "price_rise"
    elif any(w in text_low for w in ["cross", "moving average", " ma ", "sma"]):
        condition = "crosses_ma"
    else:
        condition = "price_drop"

    # ── Threshold (%) ─────────────────────────────────────────────────────────
    threshold = 5.0
    m = re.search(r'(\d+(?:\.\d+)?)\s*%', text)
    if m:
        threshold = float(m.group(1))

    # ── Action ────────────────────────────────────────────────────────────────
    action = "sell" if any(w in text_low for w in ["sell", "exit", "liquidate"]) else "buy"

    # ── Quantity ──────────────────────────────────────────────────────────────
    quantity = 1
    if "all" in text_low:
        quantity = -1
    else:
        m = re.search(r'(\d+)\s+shares?', text_low)
        if m:
            quantity = int(m.group(1))
        else:
            m = re.search(r'(?:buy|sell)\s+(\d+)\b', text_low)
            if m:
                quantity = int(m.group(1))

    return {
        "ticker":    ticker,
        "condition": condition,
        "threshold": threshold,
        "action":    action,
        "quantity":  quantity,
        "source":    "heuristic",
    }


def parse_strategy(natural_language: str) -> dict:
    """
    Phase 3 — Parse a plain-English trading rule into structured JSON.

    RMI concept: Claude API acts as a remote object that processes strategy
    parsing — analogous to Assignment 5-RMI where QuizImpl processes answers
    remotely.  The caller invokes parse_strategy() locally; the heavy lifting
    (NLP understanding) executes on Anthropic's infrastructure, and the result
    is returned as a serialised JSON value — just like an RMI method call
    returns a serialised object across the network.

    Falls back to a regex/keyword heuristic if ANTHROPIC_API_KEY is absent.
    """
    if not GROQ_API_KEY or client is None:
        result = _parse_strategy_heuristic(natural_language)
        result["source"] = "heuristic"
        return result

    import re as _re

    try:
        response = client.chat.completions.create(
            model="llama-3.3-70b-versatile",
            messages=[
                {"role": "system", "content": STRATEGY_SYSTEM_PROMPT},
                {"role": "user",   "content": natural_language},
            ],
            max_tokens=256,
        )
        raw = response.choices[0].message.content.strip()
        # Strip markdown code fences the model sometimes adds
        raw = _re.sub(r"^```(?:json)?\s*", "", raw)
        raw = _re.sub(r"\s*```$", "", raw)
        parsed = json.loads(raw)
        parsed["source"] = "groq"
        # Ensure .NS suffix for bare Indian tickers
        tk = str(parsed.get("ticker", ""))
        if tk and "." not in tk:
            parsed["ticker"] = tk + ".NS"
        return parsed
    except Exception as exc:
        print(f"[parse_strategy] Groq parse failed ({exc}); falling back to heuristic")
        result = _parse_strategy_heuristic(natural_language)
        result["source"] = "heuristic_fallback"
        return result


# ── FastAPI routes ─────────────────────────────────────────────────────────────

@router.get("/{ticker}", summary="Analyze any stock — portfolio-aware")
def analyze_stock_route(ticker: str, db: Session = Depends(get_db)):
    """
    GET /api/analyze/{ticker}

    Works for ANY ticker (Phase 2 requirement).

    - If the ticker is in the portfolio: returns buy-price-relative analysis
      (change_pct, financials) and persists the recommendation to the DB.
    - If not in the portfolio: returns a standalone technical analysis using
      52-week position, SMA signals, and PE — no buy_price needed.

    The 'analysis_type' field in the response tells the frontend which path
    was taken: "portfolio" | "external".
    """
    ticker = ticker.strip().upper()
    h = db.query(Holding).filter(Holding.ticker == ticker).first()

    if h:
        # ── Portfolio holding: full P&L-aware analysis ──────────────────────
        result = analyze_stock(ticker, h.buy_price, h.quantity)
        result["analysis_type"] = "portfolio"

        # Persist so the table reflects the latest signal without a reload
        h.recommendation = result["recommendation"]
        h.reasoning      = result["reasoning"]
        h.current_price  = result["metrics"]["current_price"]
        db.commit()
        return result

    else:
        # ── External ticker: standalone technical analysis ───────────────────
        # Phase 2: no longer raises 404 — analyzes any valid ticker symbol.
        return analyze_external_stock(ticker)


@router.post("/portfolio", summary="Groq AI — full-portfolio analysis")
def analyze_portfolio_claude(db: Session = Depends(get_db)):
    """
    POST /api/analyze/portfolio
    Sends all holdings to Groq (llama3-70b-8192) for a holistic portfolio review.
    Requires GROQ_API_KEY in backend/.env
    """
    if not GROQ_API_KEY or client is None:
        raise HTTPException(
            status_code=503,
            detail="GROQ_API_KEY not set. Add it to backend/.env to use AI analysis.",
        )

    holdings = db.query(Holding).all()
    if not holdings:
        raise HTTPException(status_code=404, detail="No holdings in portfolio.")

    # Build a rich context string from live metrics for each holding
    lines = ["Analyse this Indian equity portfolio and give portfolio-level recommendations:\n"]
    for h in holdings:
        try:
            m = analyze_stock(h.ticker, h.buy_price, h.quantity)
            met = m["metrics"]
            lines.append(
                f"- {h.ticker} ({h.company_name}): {h.quantity} shares | "
                f"Buy ₹{h.buy_price:.2f} | Current ₹{met['current_price']:.2f} | "
                f"P/L {met['change_pct']:+.1f}% | 52w pos {met['week52_position_pct']}% | "
                f"SMA signal {met['sma_signal']} | Rule rec: {m['recommendation']}"
            )
        except Exception:
            lines.append(f"- {h.ticker}: data unavailable")

    user_prompt = "\n".join(lines)

    PORTFOLIO_SYSTEM = (
        "You are an expert Indian stock market portfolio manager. "
        "Analyse the portfolio and respond ONLY in this JSON (no markdown):\n"
        '{"overall_health":"EXCELLENT"|"GOOD"|"AVERAGE"|"POOR",'
        '"diversification_score":<1-10>,'
        '"top_recommendation":"string",'
        '"stocks_to_watch":["ticker",...],'
        '"portfolio_risk":"HIGH"|"MEDIUM"|"LOW",'
        '"summary":"3-4 sentence overview"}'
    )

    response = client.chat.completions.create(
        model="llama-3.3-70b-versatile",
        messages=[
            {"role": "system", "content": PORTFOLIO_SYSTEM},
            {"role": "user",   "content": user_prompt},
        ],
        max_tokens=500,
    )

    raw = response.choices[0].message.content.strip()
    try:
        ai_result = json.loads(raw)
    except json.JSONDecodeError:
        ai_result = {"raw_response": raw}

    return {
        "total_holdings": len(holdings),
        "analysis": ai_result,
        "tokens_used": {
            "input":  response.usage.prompt_tokens,
            "output": response.usage.completion_tokens,
        },
    }
