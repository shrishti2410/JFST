"""
portfolio.py — Assignment 6 RESTful endpoints for holdings.

Mounted at /api/portfolio in main.py.

  GET    /api/portfolio            list_holdings()
  POST   /api/portfolio            add_holding()
  PUT    /api/portfolio/{ticker}   update_holding()
  DELETE /api/portfolio/{ticker}   delete_holding()

Bonus:
  GET    /api/portfolio/summary          portfolio_summary()
  POST   /api/portfolio/refresh-prices   refresh_prices()
"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from pydantic import BaseModel, Field
from typing import Optional
import time as _time
import yfinance as yf

from models import Holding, get_db
from zerodha_connect import fetch_zerodha_holdings

# ── Sparkline cache (5-minute TTL) ────────────────────────────────────────────
_sparkline_cache: dict = {}
_sparkline_cache_ts: float = 0.0
_SPARKLINE_TTL = 300  # seconds


def _fetch_sparklines(tickers: list) -> dict:
    """
    Batch-fetch 7 days of daily close prices for all tickers at once.
    Cached for 5 minutes so repeated GETs don't hammer yfinance.
    Returns {ticker: [price, price, …]} with up to 7 values each.
    """
    global _sparkline_cache, _sparkline_cache_ts
    if not tickers:
        return {}
    now = _time.time()
    if _sparkline_cache and (now - _sparkline_cache_ts) < _SPARKLINE_TTL:
        return _sparkline_cache
    try:
        raw = yf.download(
            tickers if len(tickers) > 1 else tickers[0],
            period="8d",
            interval="1d",
            progress=False,
            auto_adjust=True,
        )
        if raw is None or raw.empty:
            return _sparkline_cache  # return stale on empty
        result: dict = {}
        if len(tickers) == 1:
            closes = raw.get("Close")
            if closes is not None and not closes.empty:
                vals = closes.dropna().tolist()[-7:]
                result[tickers[0]] = [round(float(v), 2) for v in vals]
        else:
            import pandas as pd
            close_df = raw.get("Close", pd.DataFrame())
            if not isinstance(close_df, pd.DataFrame):
                close_df = pd.DataFrame()
            for t in tickers:
                if t in close_df.columns:
                    vals = close_df[t].dropna().tolist()[-7:]
                    result[t] = [round(float(v), 2) for v in vals]
        _sparkline_cache = result
        _sparkline_cache_ts = now
        return result
    except Exception as exc:
        print(f"[sparkline] fetch failed: {exc}")
        return _sparkline_cache  # return stale cache on error

router = APIRouter()


# ── Pydantic schemas ───────────────────────────────────────────────────────────

class HoldingCreate(BaseModel):
    ticker:       str   = Field(..., example="INFY.NS")
    company_name: str   = Field(..., example="Infosys Ltd")
    quantity:     int   = Field(..., gt=0, example=50)
    buy_price:    float = Field(..., gt=0, example=1500.00)


class HoldingUpdate(BaseModel):
    """All fields optional — send only what you want to change."""
    company_name:  Optional[str]   = None
    quantity:      Optional[int]   = Field(None, gt=0)
    buy_price:     Optional[float] = Field(None, gt=0)
    current_price: Optional[float] = None
    recommendation: Optional[str] = None
    reasoning:     Optional[str]   = None
    notes:         Optional[str]   = None


# ── Computed-field helper ──────────────────────────────────────────────────────

def _enrich(h: Holding, sparkline=None) -> dict:
    """Return a holding dict augmented with derived financial fields."""
    total_invested = round(h.buy_price * h.quantity, 2)
    gain_loss_pct  = None
    current_value  = None

    if h.current_price is not None:
        gain_loss_pct = round(
            ((h.current_price - h.buy_price) / h.buy_price) * 100, 2
        )
        current_value = round(h.current_price * h.quantity, 2)

    return {
        "id":             h.id,
        "ticker":         h.ticker,
        "company_name":   h.company_name,
        "quantity":       h.quantity,
        "buy_price":      h.buy_price,
        "current_price":  h.current_price,
        "recommendation": h.recommendation,
        "reasoning":      h.reasoning,
        "gain_loss_pct":  gain_loss_pct,
        "total_invested": total_invested,
        "current_value":  current_value,
        "sparkline":      sparkline if sparkline is not None else [],
        "notes":          h.notes,
    }


# ── Assignment 6 REST endpoints ────────────────────────────────────────────────

def _upsert_holdings(zerodha_data: list[dict], db: Session) -> int:
    """
    Upsert Zerodha holdings into the database.
    Updates quantity/buy_price/current_price for existing tickers;
    inserts new rows for tickers not yet in the DB.
    Returns the count of rows touched.
    """
    count = 0
    for item in zerodha_data:
        ticker = item["ticker"].upper()
        existing = db.query(Holding).filter(Holding.ticker == ticker).first()
        if existing:
            existing.quantity    = item["quantity"]
            existing.buy_price   = item["buy_price"]
            if item["current_price"] is not None:
                existing.current_price = item["current_price"]
        else:
            db.add(Holding(
                ticker=ticker,
                company_name=item["company_name"],
                quantity=item["quantity"],
                buy_price=item["buy_price"],
                current_price=item["current_price"],
            ))
        count += 1
    db.commit()
    return count


def _replace_with_zerodha(zerodha_data: list[dict], db: Session) -> dict:
    """
    Full replace: upsert all Zerodha holdings AND delete any DB rows whose
    ticker is no longer present in Zerodha's response.
    Returns a summary dict with synced/deleted counts.
    Only called when zerodha_data is non-empty (i.e. sync succeeded).
    """
    zerodha_tickers = {item["ticker"].upper() for item in zerodha_data}

    # Delete holdings that Zerodha no longer reports
    stale = db.query(Holding).filter(Holding.ticker.notin_(zerodha_tickers)).all()
    deleted_tickers = [h.ticker for h in stale]
    for h in stale:
        db.delete(h)

    synced = _upsert_holdings(zerodha_data, db)   # commits inside
    if deleted_tickers:
        print(f"[Zerodha] Removed stale holdings: {deleted_tickers}")

    return {"synced": synced, "deleted": len(deleted_tickers), "deleted_tickers": deleted_tickers}


@router.get("/", summary="GET all holdings")
def list_holdings(db: Session = Depends(get_db)):
    """
    Returns every holding in the portfolio with computed gain/loss fields.
    Attempts a lightweight Zerodha upsert first; if Zerodha returns nothing
    (login failed / market closed) the existing database rows are returned as-is.
    """
    try:
        zerodha_data = fetch_zerodha_holdings()
        if zerodha_data:
            _upsert_holdings(zerodha_data, db)
    except Exception as exc:
        print(f"[portfolio] Zerodha sync skipped: {exc}")

    holdings = db.query(Holding).order_by(Holding.id).all()
    tickers   = [h.ticker for h in holdings]
    sparklines = _fetch_sparklines(tickers) if tickers else {}
    return [_enrich(h, sparklines.get(h.ticker, [])) for h in holdings]



@router.put("/{ticker}", summary="PUT update a holding by ticker")
def update_holding(ticker: str, payload: HoldingUpdate, db: Session = Depends(get_db)):
    """
    Assignment 6 — PUT /api/portfolio/{ticker}
    Partial update — only fields present in the request body are changed.
    """
    ticker = ticker.strip().upper()
    h = db.query(Holding).filter(Holding.ticker == ticker).first()
    if not h:
        raise HTTPException(status_code=404, detail=f"Ticker '{ticker}' not found.")

    # Apply only the provided fields (exclude_unset skips fields not sent)
    for field, value in payload.dict(exclude_unset=True).items():
        setattr(h, field, value)

    db.commit()
    db.refresh(h)
    return _enrich(h)


@router.delete("/{ticker}", summary="DELETE remove a holding by ticker")
def delete_holding(ticker: str, db: Session = Depends(get_db)):
    """
    Assignment 6 — DELETE /api/portfolio/{ticker}
    Removes the holding from the portfolio.
    """
    ticker = ticker.strip().upper()
    h = db.query(Holding).filter(Holding.ticker == ticker).first()
    if not h:
        raise HTTPException(status_code=404, detail=f"Ticker '{ticker}' not found.")

    db.delete(h)
    db.commit()
    return {"message": f"'{ticker}' removed from portfolio.", "ticker": ticker}


# ── Bonus endpoints ────────────────────────────────────────────────────────────

@router.get("/summary", summary="Portfolio-level statistics")
def portfolio_summary(db: Session = Depends(get_db)):
    """
    Aggregate stats across all holdings.
    Falls back to buy_price when current_price is not yet set.
    """
    holdings = db.query(Holding).all()
    if not holdings:
        return {
            "total_holdings": 0,
            "total_invested": 0,
            "total_current_value": 0,
            "total_gain_loss": 0,
            "gain_loss_pct": 0,
            "currency": "INR",
        }

    total_invested = sum(h.buy_price * h.quantity for h in holdings)
    total_current  = sum(
        (h.current_price if h.current_price is not None else h.buy_price) * h.quantity
        for h in holdings
    )
    total_gain_loss = total_current - total_invested
    gain_loss_pct   = (total_gain_loss / total_invested * 100) if total_invested else 0

    return {
        "total_holdings":     len(holdings),
        "total_invested":     round(total_invested, 2),
        "total_current_value": round(total_current, 2),
        "total_gain_loss":    round(total_gain_loss, 2),
        "gain_loss_pct":      round(gain_loss_pct, 2),
        "currency":           "INR",
    }


@router.post("/sync-zerodha", summary="Manually sync holdings from Zerodha")
def sync_zerodha(db: Session = Depends(get_db)):
    """
    Triggers a fresh Zerodha login + holdings fetch.
    On success: upserts live holdings and removes any tickers no longer in Zerodha.
    On failure: leaves the database unchanged.
    """
    try:
        zerodha_data = fetch_zerodha_holdings()
        if not zerodha_data:
            return {
                "success": False,
                "synced":  0,
                "message": "Zerodha returned no holdings — database unchanged.",
            }
        result = _replace_with_zerodha(zerodha_data, db)
        return {
            "success": True,
            "synced":  result["synced"],
            "deleted": result["deleted"],
            "message": (
                f"Zerodha sync complete — {result['synced']} holding(s) synced, "
                f"{result['deleted']} stale holding(s) removed."
            ),
        }
    except Exception as exc:
        return {
            "success": False,
            "synced":  0,
            "message": f"Zerodha sync failed: {exc}",
        }


@router.post("/refresh-prices", summary="Pull live prices from Yahoo Finance")
def refresh_prices(db: Session = Depends(get_db)):
    """
    Calls yfinance for every holding and stores the latest close price.
    Continues on per-ticker errors and reports them in the response.
    """
    holdings = db.query(Holding).all()
    updated, errors = [], []

    for h in holdings:
        try:
            t = yf.Ticker(h.ticker)
            # fast_info is lightweight; fall back to history if unavailable
            price = getattr(t.fast_info, "last_price", None)
            if not price:
                hist = t.history(period="1d")
                if not hist.empty:
                    price = float(hist["Close"].iloc[-1])

            if price:
                h.current_price = round(float(price), 2)
                updated.append(h.ticker)
            else:
                errors.append({"ticker": h.ticker, "error": "No price data returned"})
        except Exception as exc:
            errors.append({"ticker": h.ticker, "error": str(exc)})

    db.commit()
    return {
        "updated": updated,
        "errors":  errors,
        "message": f"Prices updated for {len(updated)} of {len(holdings)} holdings.",
    }
