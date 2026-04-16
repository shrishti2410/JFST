"""
strategy_controller.py — Controller layer for AI-driven trading strategies.

Assignment 4 — MVC Architecture
─────────────────────────────────
  Model:      Strategy  (models.py)           — SQLAlchemy ORM, persistence
  View:       JSON responses                  — serialised by FastAPI, rendered
                                                by dashboard.js in the browser
  Controller: This file                       — HTTP handlers, business logic,
                                                orchestrates Model + parse_strategy

  The separation is deliberate:
  • models.py knows nothing about HTTP or AI
  • analysis.parse_strategy() knows nothing about the database
  • This controller wires them together — exactly the Controller role in MVC

Assignment 5 — RMI (Remote Method Invocation) concept
──────────────────────────────────────────────────────
  parse_strategy() (in analysis.py) calls Claude claude-sonnet-4-6 as a *remote object*.
  Java RMI parallel:
    StrategyParser stub    ≈  parse_strategy() — local call interface
    Anthropic HTTPS API    ≈  RMI registry + transport layer
    Claude on Anthropic    ≈  QuizImpl — the remote object executing the method
    JSON return value      ≈  serialised RMI return object

Routes (all mounted under /api/strategies in main.py):
  GET    /                — list all strategies
  POST   /                — create + parse + save a new strategy
  POST   /evaluate        — run all active strategies against current prices
  PATCH  /{id}/toggle     — flip is_active for a strategy
  DELETE /{id}            — remove a strategy
"""

import json
import yfinance as yf
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from models import Strategy, Holding, get_db, now_utc
from analysis import parse_strategy

router = APIRouter()


# ── Pydantic request schemas ───────────────────────────────────────────────────

class StrategyCreate(BaseModel):
    natural_language_rule: str
    user_id: str = "default"


# ── Internal helper — fetch live price ────────────────────────────────────────

def _live_price(ticker: str, db: Session) -> float | None:
    """
    Return the most recent price for a ticker.
    Priority: 1) portfolio DB  2) yfinance fast_info  3) yfinance history
    """
    holding = db.query(Holding).filter(Holding.ticker == ticker).first()
    if holding and holding.current_price:
        return holding.current_price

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


def _strategy_to_dict(s: Strategy) -> dict:
    """Serialise a Strategy ORM row to a plain dict for JSON responses."""
    try:
        condition = json.loads(s.parsed_condition or "{}")
    except Exception:
        condition = {}
    try:
        action = json.loads(s.parsed_action or "{}")
    except Exception:
        action = {}

    return {
        "id":                    s.id,
        "user_id":               s.user_id,
        "natural_language_rule": s.natural_language_rule,
        "parsed_condition":      condition,
        "parsed_action":         action,
        "is_active":             bool(s.is_active),
        "created_at":            s.created_at,
        # convenience flat fields for the frontend
        "ticker":                condition.get("ticker", "—"),
        "condition":             condition.get("condition", "—"),
        "threshold":             condition.get("threshold"),
        "action":                action.get("action", "—"),
        "quantity":              action.get("quantity"),
    }


# ── GET / — list all strategies ───────────────────────────────────────────────

@router.get("/", summary="List all trading strategies")
def list_strategies(db: Session = Depends(get_db)):
    """
    MVC — Controller method: queries the Model (Strategy) and returns the View
    (JSON list).  No business logic — pure data retrieval.
    """
    rows = db.query(Strategy).order_by(Strategy.id.desc()).all()
    return {"strategies": [_strategy_to_dict(s) for s in rows], "count": len(rows)}


# ── POST / — create a new strategy ───────────────────────────────────────────

@router.post("/", summary="Parse and save a new trading strategy")
def create_strategy(payload: StrategyCreate, db: Session = Depends(get_db)):
    """
    MVC — Controller method:
      1. Validates input (Controller responsibility)
      2. Calls parse_strategy() — the RMI-like remote call to Claude claude-sonnet-4-6
      3. Enriches parsed result with a reference_price snapshot
      4. Persists to the Model (Strategy table)
      5. Returns the created strategy as the View

    Assignment 5-RMI parallel:
      The call to parse_strategy() here is like a client invoking a method
      on a remote stub — the actual computation runs on Anthropic's servers
      and a structured result is returned, just like RMI returns a serialised
      object over the network.
    """
    rule = payload.natural_language_rule.strip()
    if len(rule) < 10:
        raise HTTPException(
            status_code=422,
            detail="Strategy description must be at least 10 characters.",
        )

    # ── RMI-like remote call: send natural language, receive structured JSON ──
    parsed = parse_strategy(rule)

    ticker = parsed.get("ticker", "UNKNOWN.NS")

    # Snapshot the current price as reference so evaluate() can compute Δ%
    ref_price = _live_price(ticker, db)

    condition_dict = {
        "ticker":          ticker,
        "condition":       parsed.get("condition", "price_drop"),
        "threshold":       parsed.get("threshold", 5),
        "reference_price": ref_price,   # price at strategy creation time
    }
    action_dict = {
        "action":   parsed.get("action", "buy"),
        "quantity": parsed.get("quantity", 1),
    }

    strategy = Strategy(
        user_id               = payload.user_id,
        natural_language_rule = rule,
        parsed_condition      = json.dumps(condition_dict),
        parsed_action         = json.dumps(action_dict),
        is_active             = 1,
        created_at            = now_utc(),
    )
    db.add(strategy)
    db.commit()
    db.refresh(strategy)

    return {
        "message":  "Strategy parsed and saved.",
        "strategy": _strategy_to_dict(strategy),
        "parse_source": parsed.get("source", "unknown"),
        "reference_price": ref_price,
    }


# ── POST /evaluate — run all active strategies ────────────────────────────────

@router.post("/evaluate", summary="Evaluate all active strategies against live prices")
def evaluate_strategies(db: Session = Depends(get_db)):
    """
    MVC — Controller method with the most business logic:
      For each active Strategy (Model), fetch current price, evaluate the
      parsed condition, and return a View categorised as triggered / waiting.

    This is the 'run all rules' endpoint analogous to the evaluate() call
    in a distributed rule-engine — or the server-side processing in RMI.
    """
    active = db.query(Strategy).filter(Strategy.is_active == 1).all()

    if not active:
        return {"evaluated": 0, "triggered": [], "not_triggered": [],
                "message": "No active strategies to evaluate."}

    triggered     = []
    not_triggered = []
    errors        = []

    for s in active:
        try:
            condition  = json.loads(s.parsed_condition or "{}")
            action_d   = json.loads(s.parsed_action    or "{}")
            ticker     = condition.get("ticker", "")
            if not ticker:
                continue

            current_price = _live_price(ticker, db)
            if current_price is None:
                errors.append({
                    "strategy_id": s.id,
                    "ticker": ticker,
                    "error": "Could not fetch price",
                })
                continue

            cond_type       = condition.get("condition", "price_drop")
            threshold       = float(condition.get("threshold", 5))
            reference_price = condition.get("reference_price") or current_price

            is_triggered = False
            message      = ""
            change_pct   = round((current_price - reference_price) / reference_price * 100, 2)

            if cond_type == "price_drop":
                if change_pct <= -threshold:
                    is_triggered = True
                    message = (f"{ticker} has dropped {abs(change_pct):.1f}% from reference "
                               f"₹{reference_price:.2f} — {action_d.get('action','buy').upper()} "
                               f"signal triggered (threshold: {threshold}%)")
                else:
                    message = (f"{ticker} is {change_pct:+.1f}% from reference "
                               f"(needs −{threshold}% to trigger)")

            elif cond_type == "price_rise":
                if change_pct >= threshold:
                    is_triggered = True
                    message = (f"{ticker} has risen {change_pct:.1f}% from reference "
                               f"₹{reference_price:.2f} — {action_d.get('action','sell').upper()} "
                               f"signal triggered (threshold: +{threshold}%)")
                else:
                    message = (f"{ticker} is {change_pct:+.1f}% from reference "
                               f"(needs +{threshold}% to trigger)")

            elif cond_type == "crosses_ma":
                # Evaluate using SMA-50
                try:
                    hist = yf.Ticker(ticker).history(period="60d")
                    if len(hist) >= 20:
                        sma_50 = float(hist["Close"].tail(50).mean()) if len(hist) >= 50 \
                                 else float(hist["Close"].mean())
                        act = action_d.get("action", "buy")
                        if act == "buy" and current_price > sma_50:
                            is_triggered = True
                            message = (f"{ticker} ₹{current_price:.2f} is above SMA50 "
                                       f"₹{sma_50:.2f} — BUY signal active")
                        elif act == "sell" and current_price < sma_50:
                            is_triggered = True
                            message = (f"{ticker} ₹{current_price:.2f} is below SMA50 "
                                       f"₹{sma_50:.2f} — SELL signal active")
                        else:
                            message = (f"{ticker}: price ₹{current_price:.2f}, "
                                       f"SMA50 ₹{sma_50:.2f} — condition not met")
                    else:
                        message = f"{ticker}: insufficient history for MA calculation"
                except Exception as exc:
                    message = f"{ticker}: MA fetch error — {exc}"

            qty = action_d.get("quantity", 1)
            qty_label = "all shares" if qty == -1 else f"{qty} share{'s' if qty != 1 else ''}"
            action_summary = f"{action_d.get('action','?').upper()} {qty_label} of {ticker}"

            entry = {
                "strategy_id":           s.id,
                "natural_language_rule": s.natural_language_rule,
                "ticker":                ticker,
                "condition":             cond_type,
                "threshold":             threshold,
                "action":                action_d.get("action"),
                "quantity":              qty,
                "action_summary":        action_summary,
                "current_price":         current_price,
                "reference_price":       reference_price,
                "change_pct":            change_pct,
                "triggered":             is_triggered,
                "message":               message,
            }

            if is_triggered:
                triggered.append(entry)
            else:
                not_triggered.append(entry)

        except Exception as exc:
            errors.append({"strategy_id": s.id, "error": str(exc)})

    return {
        "evaluated":        len(active),
        "triggered_count":  len(triggered),
        "triggered":        triggered,
        "not_triggered":    not_triggered,
        "errors":           errors,
        "evaluated_at":     now_utc(),
    }


# ── PATCH /{id}/toggle — flip is_active ───────────────────────────────────────

@router.patch("/{strategy_id}/toggle", summary="Toggle strategy active/paused")
def toggle_strategy(strategy_id: int, db: Session = Depends(get_db)):
    s = db.query(Strategy).filter(Strategy.id == strategy_id).first()
    if not s:
        raise HTTPException(status_code=404, detail="Strategy not found.")
    s.is_active = 0 if s.is_active else 1
    db.commit()
    return {"id": s.id, "is_active": bool(s.is_active)}


# ── DELETE /{id} — remove a strategy ─────────────────────────────────────────

@router.delete("/{strategy_id}", summary="Delete a strategy")
def delete_strategy(strategy_id: int, db: Session = Depends(get_db)):
    s = db.query(Strategy).filter(Strategy.id == strategy_id).first()
    if not s:
        raise HTTPException(status_code=404, detail="Strategy not found.")
    db.delete(s)
    db.commit()
    return {"message": f"Strategy {strategy_id} deleted."}
