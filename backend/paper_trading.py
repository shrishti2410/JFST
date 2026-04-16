"""
paper_trading.py — Paper trading endpoints.

Endpoints:
  GET  /api/paper/account   — virtual cash balance, portfolio value, P&L, open positions
  GET  /api/paper/positions — all open positions with live prices
  POST /api/paper/trade     — execute a BUY or SELL
  GET  /api/paper/history   — all closed trades + total P&L
  POST /api/paper/reset     — wipe trades, restore ₹1,00,000
"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional
from datetime import datetime, timezone
import yfinance as yf

from models import get_db, PaperAccount, PaperTrade

router = APIRouter()

STARTING_CASH = 100_000.00


# ── Helpers ───────────────────────────────────────────────────────────────────

def _get_account(db: Session) -> PaperAccount:
    """Return the single paper_account row (always exists after init_db seed)."""
    account = db.query(PaperAccount).first()
    if not account:
        account = PaperAccount(
            virtual_cash=STARTING_CASH,
            total_invested=0.0,
            created_at=datetime.now(timezone.utc),
        )
        db.add(account)
        db.commit()
        db.refresh(account)
    return account


def _fetch_price(ticker: str) -> Optional[float]:
    """Fetch the latest price for a ticker via yfinance. Returns None on failure."""
    try:
        t = yf.Ticker(ticker)
        price = getattr(t.fast_info, "last_price", None)
        if not price:
            hist = t.history(period="1d")
            if not hist.empty:
                price = float(hist["Close"].iloc[-1])
        return round(float(price), 2) if price else None
    except Exception:
        return None


def _open_positions(db: Session) -> list[PaperTrade]:
    return db.query(PaperTrade).filter(PaperTrade.status == "OPEN").all()


# ── Pydantic schemas ──────────────────────────────────────────────────────────

class TradeRequest(BaseModel):
    ticker:     str
    trade_type: str        # "BUY" or "SELL"
    quantity:   int


# ── GET /api/paper/account ────────────────────────────────────────────────────

@router.get("/account")
def get_account(db: Session = Depends(get_db)):
    """Return virtual cash balance, total portfolio value, total P&L, open-position count."""
    account   = _get_account(db)
    positions = _open_positions(db)

    total_portfolio_value = 0.0
    for pos in positions:
        price = _fetch_price(pos.ticker)
        if price is None:
            price = pos.price_at_trade   # fall back to entry price
        total_portfolio_value += price * pos.quantity

    total_pl = total_portfolio_value - account.total_invested

    return {
        "virtual_cash":          round(account.virtual_cash, 2),
        "total_invested":        round(account.total_invested, 2),
        "total_portfolio_value": round(total_portfolio_value, 2),
        "total_pl":              round(total_pl, 2),
        "open_positions":        len(positions),
    }


# ── GET /api/paper/positions ──────────────────────────────────────────────────

@router.get("/positions")
def get_positions(db: Session = Depends(get_db)):
    """Return all open positions with live prices and current P&L."""
    positions = _open_positions(db)
    result = []

    for pos in positions:
        live_price = _fetch_price(pos.ticker)
        if live_price is None:
            live_price = pos.price_at_trade

        current_value = round(live_price * pos.quantity, 2)
        pl_abs        = round(current_value - pos.total_value, 2)
        pl_pct        = round((pl_abs / pos.total_value) * 100, 2) if pos.total_value else 0.0

        result.append({
            "id":            pos.id,
            "ticker":        pos.ticker,
            "company_name":  pos.company_name,
            "quantity":      pos.quantity,
            "entry_price":   pos.price_at_trade,
            "current_price": live_price,
            "current_value": current_value,
            "pl_abs":        pl_abs,
            "pl_pct":        pl_pct,
            "timestamp":     pos.timestamp.isoformat() if pos.timestamp else None,
        })

    return result


# ── POST /api/paper/trade ─────────────────────────────────────────────────────

@router.post("/trade")
def execute_trade(body: TradeRequest, db: Session = Depends(get_db)):
    """Execute a BUY or SELL against the virtual account."""
    ticker     = body.ticker.upper().strip()
    trade_type = body.trade_type.upper().strip()
    quantity   = body.quantity

    if trade_type not in ("BUY", "SELL"):
        raise HTTPException(status_code=400, detail="trade_type must be BUY or SELL")
    if quantity <= 0:
        raise HTTPException(status_code=400, detail="quantity must be greater than 0")

    price = _fetch_price(ticker)
    if price is None:
        raise HTTPException(status_code=400, detail=f"Could not fetch live price for {ticker}")

    account     = _get_account(db)
    total_value = round(price * quantity, 2)

    # Try to resolve a human-readable company name from yfinance
    try:
        company_name = yf.Ticker(ticker).info.get("shortName", ticker)
    except Exception:
        company_name = ticker

    if trade_type == "BUY":
        if account.virtual_cash < total_value:
            raise HTTPException(status_code=400, detail="Insufficient virtual funds")

        account.virtual_cash   = round(account.virtual_cash - total_value, 2)
        account.total_invested = round(account.total_invested + total_value, 2)

        trade = PaperTrade(
            ticker=ticker,
            company_name=company_name,
            trade_type="BUY",
            quantity=quantity,
            price_at_trade=price,
            total_value=total_value,
            timestamp=datetime.now(timezone.utc),
            status="OPEN",
            profit_loss=None,
        )
        db.add(trade)
        db.commit()
        db.refresh(trade)

        return {
            "message":       f"Bought {quantity} × {ticker} @ ₹{price}",
            "trade_id":      trade.id,
            "ticker":        ticker,
            "quantity":      quantity,
            "price":         price,
            "total_value":   total_value,
            "new_cash_balance": account.virtual_cash,
        }

    else:  # SELL
        # Find open BUY positions for this ticker (oldest first)
        open_buys = (
            db.query(PaperTrade)
            .filter(PaperTrade.ticker == ticker, PaperTrade.status == "OPEN")
            .order_by(PaperTrade.timestamp)
            .all()
        )
        total_owned = sum(p.quantity for p in open_buys)
        if total_owned < quantity:
            raise HTTPException(
                status_code=400,
                detail=f"Insufficient position: you own {total_owned} shares of {ticker}",
            )

        # Close positions FIFO until quantity is consumed
        remaining   = quantity
        total_cost  = 0.0
        closed_ids  = []

        for pos in open_buys:
            if remaining <= 0:
                break

            if pos.quantity <= remaining:
                # Fully close this position
                total_cost  += pos.total_value
                remaining   -= pos.quantity
                pl            = round((price - pos.price_at_trade) * pos.quantity, 2)
                pos.status      = "CLOSED"
                pos.profit_loss = pl
                closed_ids.append(pos.id)
            else:
                # Partially close — split into a closed portion and a remaining open portion
                sold_value  = round(pos.price_at_trade * remaining, 2)
                total_cost += sold_value
                pl          = round((price - pos.price_at_trade) * remaining, 2)

                # Shrink the original open trade
                pos.quantity   -= remaining
                pos.total_value = round(pos.price_at_trade * pos.quantity, 2)

                # Create a new CLOSED record for the sold portion
                closed_trade = PaperTrade(
                    ticker=ticker,
                    company_name=pos.company_name,
                    trade_type="SELL",
                    quantity=remaining,
                    price_at_trade=pos.price_at_trade,   # original entry price
                    total_value=sold_value,
                    timestamp=datetime.now(timezone.utc),
                    status="CLOSED",
                    profit_loss=pl,
                )
                db.add(closed_trade)
                remaining = 0

        proceeds = round(price * quantity, 2)
        account.virtual_cash   = round(account.virtual_cash + proceeds, 2)
        account.total_invested = round(max(0.0, account.total_invested - total_cost), 2)

        db.commit()

        total_pl = round(proceeds - total_cost, 2)

        return {
            "message":          f"Sold {quantity} × {ticker} @ ₹{price}",
            "ticker":           ticker,
            "quantity":         quantity,
            "price":            price,
            "proceeds":         proceeds,
            "profit_loss":      total_pl,
            "new_cash_balance": account.virtual_cash,
        }


# ── GET /api/paper/history ────────────────────────────────────────────────────

@router.get("/history")
def get_history(db: Session = Depends(get_db)):
    """Return all closed trades and aggregate P&L."""
    closed = (
        db.query(PaperTrade)
        .filter(PaperTrade.status == "CLOSED")
        .order_by(PaperTrade.timestamp.desc())
        .all()
    )

    trades = []
    total_pl = 0.0

    for t in closed:
        pl = t.profit_loss or 0.0
        total_pl += pl
        trades.append({
            "id":            t.id,
            "ticker":        t.ticker,
            "company_name":  t.company_name,
            "trade_type":    t.trade_type,
            "quantity":      t.quantity,
            "entry_price":   t.price_at_trade,
            "profit_loss":   pl,
            "timestamp":     t.timestamp.isoformat() if t.timestamp else None,
        })

    return {
        "trades":   trades,
        "total_pl": round(total_pl, 2),
    }


# ── POST /api/paper/reset ─────────────────────────────────────────────────────

@router.post("/reset")
def reset_paper_account(db: Session = Depends(get_db)):
    """Wipe all paper trades and restore virtual cash to ₹1,00,000."""
    db.query(PaperTrade).delete()
    account = _get_account(db)
    account.virtual_cash   = STARTING_CASH
    account.total_invested = 0.0
    db.commit()
    return {
        "message":      "Paper trading account reset.",
        "virtual_cash": STARTING_CASH,
    }
