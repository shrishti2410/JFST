"""
main.py — FastAPI application entry point.

Assignment coverage:
  Assignment 5 — Socket programming (WebSocket at /ws/prices)
  Assignment 6 — RESTful web services (/api/portfolio, /api/analyze)

WebSocket analogy to Java Assignment 5:
  ConnectionManager  ≈  ServerSocket that loops on accept()
  manager.connect()  ≈  ServerSocket.accept() + spawn thread
  manager.broadcast() ≈  each thread writes to its client socket
  WebSocketDisconnect ≈  SocketException / EOFException on broken pipe
"""

from dotenv import load_dotenv
load_dotenv()  # load .env before anything else reads os.getenv()

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
import asyncio
import json
import os
from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor
from typing import Set
import yfinance as yf

from models import init_db, SessionLocal, Holding
from zerodha_connect import fetch_zerodha_holdings
from portfolio import _replace_with_zerodha
from portfolio import router as portfolio_router
from analysis  import router as analysis_router
from strategy_controller import router as strategy_router
from paper_trading import router as paper_router

# ── App ────────────────────────────────────────────────────────────────────────
app = FastAPI(
    title="Stock Portfolio Assistant",
    description="RESTful + WebSocket portfolio tracker for Indian equities",
    version="4.0.0",
)

# ── CORS ───────────────────────────────────────────────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Static frontend ────────────────────────────────────────────────────────────
frontend_path = os.path.join(os.path.dirname(__file__), "..", "frontend")
if os.path.isdir(frontend_path):
    app.mount("/static", StaticFiles(directory=frontend_path), name="static")

# ── REST routers ───────────────────────────────────────────────────────────────
app.include_router(portfolio_router, prefix="/api/portfolio",  tags=["Portfolio"])
app.include_router(analysis_router,  prefix="/api/analyze",    tags=["Analysis"])
app.include_router(strategy_router,  prefix="/api/strategies", tags=["Strategies"])
app.include_router(paper_router,     prefix="/api/paper",      tags=["Paper Trading"])

# ── Thread pool for blocking yfinance calls ────────────────────────────────────
# Running yfinance (which does HTTP) inside async code would block the event
# loop, stalling all WebSocket clients.  We offload it to a thread executor,
# exactly like submitting a Runnable to a Java ExecutorService.
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="yf-worker")

# ══════════════════════════════════════════════════════════════════════════════
# ASSIGNMENT 5 — WebSocket / Socket programming
#
# Java analogy:
#   ServerSocket ss = new ServerSocket(8000);
#   while (true) {
#       Socket client = ss.accept();          // blocks until client connects
#       new Thread(() -> handle(client)).start();
#   }
#
# Here FastAPI handles the accept() loop; we manage the client set manually.
# ══════════════════════════════════════════════════════════════════════════════

class ConnectionManager:
    """
    Maintains a pool of active WebSocket connections.

    Analogous to Assignment 5's multithreaded echo server where the server
    tracks each accepted client socket so it can write to all of them.
    The key difference: instead of one thread per client, Python's async
    cooperative multitasking handles all clients on one thread.
    """

    def __init__(self) -> None:
        # Set of live WebSocket objects — equivalent to a List<Socket> in Java
        self.active: Set[WebSocket] = set()

    async def connect(self, ws: WebSocket) -> None:
        """
        Accept the handshake and register the client.
        Analogous to: Socket client = serverSocket.accept();
        """
        await ws.accept()
        self.active.add(ws)
        print(f"[WS] Client connected.  Pool size: {len(self.active)}")

        # Send a welcome frame so the client knows it's live
        await ws.send_text(json.dumps({
            "type":         "connected",
            "client_count": len(self.active),
            "message":      "Connected to live price feed. Updates every 10 s.",
        }))

    def disconnect(self, ws: WebSocket) -> None:
        """
        Remove a client from the pool on clean or abrupt close.
        Analogous to: clientSocket.close(); clientList.remove(socket);
        """
        self.active.discard(ws)
        print(f"[WS] Client disconnected. Pool size: {len(self.active)}")

    async def broadcast(self, payload: str) -> None:
        """
        Send the same message to every connected client.
        Analogous to the echo-server loop that iterates all client sockets
        and calls outputStream.write() on each one.

        Dead connections are pruned silently so one bad client cannot
        prevent others from receiving updates.
        """
        dead: Set[WebSocket] = set()
        for ws in self.active:
            try:
                await ws.send_text(payload)
            except Exception:
                dead.add(ws)
        for ws in dead:
            self.active.discard(ws)
        if dead:
            print(f"[WS] Pruned {len(dead)} dead connection(s). Active: {len(self.active)}")

    @property
    def count(self) -> int:
        return len(self.active)


# Singleton manager — shared across all coroutines
manager = ConnectionManager()


# ── Background price-broadcast loop ───────────────────────────────────────────

def _fetch_all_prices() -> dict:
    """
    Synchronous yfinance fetch — runs inside the thread executor.
    Returns {ticker: price} for every holding that has a live quote.
    Also persists updated prices to the database.
    """
    db = SessionLocal()
    try:
        holdings = db.query(Holding).all()
        prices: dict[str, float] = {}
        for h in holdings:
            try:
                t = yf.Ticker(h.ticker)
                price = getattr(t.fast_info, "last_price", None)
                if not price:
                    hist = t.history(period="1d")
                    if not hist.empty:
                        price = float(hist["Close"].iloc[-1])
                if price:
                    price = round(float(price), 2)
                    prices[h.ticker] = price
                    h.current_price  = price      # persist to DB
            except Exception as exc:
                print(f"[WS-fetch] {h.ticker}: {exc}")
        db.commit()
        return prices
    finally:
        db.close()


async def price_broadcast_loop() -> None:
    """
    Async loop that wakes every 10 seconds, fetches prices off-thread,
    and broadcasts the result to all connected WebSocket clients.

    Assignment 5 parallel:
      while (true) {
          Thread.sleep(10_000);
          for (Socket client : clients) { client.getOutputStream().write(data); }
      }
    """
    print("[WS] Price broadcast loop started (10 s interval).")
    while True:
        await asyncio.sleep(10)

        if manager.count == 0:
            continue    # nobody watching — skip the yfinance call

        try:
            loop   = asyncio.get_running_loop()
            prices = await loop.run_in_executor(_executor, _fetch_all_prices)

            if not prices:
                continue

            payload = json.dumps({
                "type":         "price_update",
                "prices":       prices,
                "client_count": manager.count,
                "timestamp":    datetime.now(timezone.utc).isoformat(),
            })
            await manager.broadcast(payload)
            print(f"[WS] Broadcast {len(prices)} prices → {manager.count} client(s).")

        except Exception as exc:
            print(f"[WS] Broadcast error: {exc}")


# ── WebSocket endpoint ─────────────────────────────────────────────────────────

@app.websocket("/ws/prices")
async def websocket_prices(websocket: WebSocket):
    """
    /ws/prices — Live price feed endpoint.

    Assignment 5 analogy:
      This coroutine is like the per-client thread spawned after accept().
      It keeps the socket open, reading (and ignoring) any client messages,
      until the client disconnects — at which point WebSocketDisconnect is
      raised, analogous to a SocketException in Java.

    Multiple concurrent connections are handled naturally by asyncio's
    event loop, replacing Java's one-thread-per-client model.
    """
    await manager.connect(websocket)
    try:
        # Keep the connection alive.
        # receive_text() blocks (async) until the client sends something
        # or closes — identical in spirit to inputStream.read() in Java.
        while True:
            text = await websocket.receive_text()
            # Client can send "ping" to check latency; we echo back "pong"
            if text.strip() == "ping":
                await websocket.send_text(json.dumps({"type": "pong"}))
    except WebSocketDisconnect:
        # Clean disconnect (browser tab closed, navigate away, etc.)
        manager.disconnect(websocket)
    except Exception as exc:
        # Unexpected error (network drop, etc.)
        print(f"[WS] Unexpected error: {exc}")
        manager.disconnect(websocket)


# ── Startup ────────────────────────────────────────────────────────────────────

@app.on_event("startup")
async def startup_event():
    print("[Startup] Initialising database …")
    init_db()

    # ── Zerodha startup sync ───────────────────────────────────────────────────
    # Fetch real holdings from Zerodha and replace the DB contents.
    # If the fetch fails (network error, bad credentials, etc.) the database
    # is left untouched so the app can still serve whatever was last persisted.
    print("[Startup] Syncing holdings from Zerodha …")
    try:
        zerodha_data = fetch_zerodha_holdings()
        if zerodha_data:
            db = SessionLocal()
            try:
                result = _replace_with_zerodha(zerodha_data, db)
                print(
                    f"[Startup] Zerodha sync complete — "
                    f"{result['synced']} synced, {result['deleted']} removed."
                )
            finally:
                db.close()
        else:
            print("[Startup] Zerodha sync returned no data — keeping existing DB.")
    except Exception as exc:
        print(f"[Startup] Zerodha sync failed: {exc} — keeping existing DB.")

    # Launch the broadcast loop as a background task.
    # asyncio.create_task() is non-blocking — startup completes immediately.
    asyncio.create_task(price_broadcast_loop())
    print("[Startup] Ready.")
    print("[Startup] WebSocket → ws://localhost:8000/ws/prices")
    print("[Startup] REST docs → http://localhost:8000/docs")


# ── Root ───────────────────────────────────────────────────────────────────────

@app.get("/", tags=["Root"])
def root():
    index_path = os.path.join(frontend_path, "index.html")
    if os.path.isfile(index_path):
        return FileResponse(index_path)
    return {
        "message": "Stock Portfolio Assistant API v3",
        "docs":    "/docs",
        "endpoints": {
            "WebSocket live feed":      "WS   /ws/prices",
            "GET  all holdings":        "GET  /api/portfolio",
            "POST add holding":         "POST /api/portfolio",
            "PUT  update holding":      "PUT  /api/portfolio/{ticker}",
            "DELETE remove holding":    "DELETE /api/portfolio/{ticker}",
            "GET  analyze stock":       "GET  /api/analyze/{ticker}",
            "GET  portfolio summary":   "GET  /api/portfolio/summary",
            "POST refresh prices":      "POST /api/portfolio/refresh-prices",
            "POST AI portfolio report": "POST /api/analyze/portfolio",
        },
    }


@app.get("/health", tags=["Root"])
def health_check():
    return {"status": "ok", "ws_clients": manager.count}
