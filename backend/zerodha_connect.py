"""
zerodha_connect.py — Auto-login to Zerodha via jugaad-trader and fetch live holdings.

Reads from .env:
  ZERODHA_USER_ID      — e.g. WZW434
  ZERODHA_PASSWORD     — Zerodha login password
  ZERODHA_TOTP_SECRET  — base32 TOTP secret (from Zerodha authenticator setup)

Returns a list of dicts: {ticker, company_name, quantity, buy_price, current_price}
Returns an empty list on failure — callers decide whether to keep existing DB data.
"""

import os
import pyotp
from dotenv import load_dotenv

load_dotenv()


def fetch_zerodha_holdings() -> list[dict]:
    """
    Log in to Zerodha using jugaad-trader TOTP auto-login, fetch all CNC holdings,
    and return them normalised for the portfolio database.

    Ticker mapping:
      Zerodha gives bare symbols like "RELIANCE".
      NSE holdings get ".NS" appended → "RELIANCE.NS" (yfinance-compatible).
      BSE holdings get ".BO" appended → "RELIANCE.BO".

    On any failure (missing env vars, wrong password, network error, etc.)
    the function prints the reason and returns seed dummy data so the rest of
    the app can continue running without crashing.
    """
    user_id     = os.getenv("ZERODHA_USER_ID", "").strip()
    password    = os.getenv("ZERODHA_PASSWORD", "").strip()
    totp_secret = os.getenv("ZERODHA_TOTP_SECRET", "").strip()

    if not (user_id and password and totp_secret):
        print("[Zerodha] Credentials not fully configured — sync skipped.")
        return []

    try:
        from jugaad_trader import Zerodha  # lazy import; not installed in all envs

        # Generate current TOTP value from the base32 secret
        totp_value = pyotp.TOTP(totp_secret).now()

        kite = Zerodha(user_id=user_id, password=password, twofa=totp_value)
        kite.login()

        raw = kite.holdings()  # list of dicts from Zerodha API

        if not raw:
            print("[Zerodha] No holdings returned from Zerodha.")
            return []

        result = []
        for h in raw:
            symbol   = (h.get("tradingsymbol") or "").upper()
            exchange = (h.get("exchange") or "NSE").upper()
            suffix   = ".NS" if exchange == "NSE" else ".BO"
            ticker   = symbol + suffix

            qty         = int(h.get("quantity", 0))
            buy_price   = float(h.get("average_price") or 0.0)
            cur_price   = float(h.get("last_price") or 0.0) or None

            # Zerodha doesn't return a display company name in holdings;
            # use the trading symbol as a readable fallback.
            company_name = symbol

            if qty <= 0:
                continue  # skip zero-quantity positions

            result.append({
                "ticker":        ticker,
                "company_name":  company_name,
                "quantity":      qty,
                "buy_price":     buy_price,
                "current_price": cur_price,
            })

        print(f"[Zerodha] Successfully fetched {len(result)} holdings.")
        return result

    except ImportError:
        print("[Zerodha] jugaad-trader not installed — run: pip install jugaad-trader pyotp")
        return []
    except Exception as exc:
        print(f"[Zerodha] Login/fetch failed: {exc!r} — keeping existing DB data.")
        return []
