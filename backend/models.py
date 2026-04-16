from sqlalchemy import create_engine, Column, Integer, String, Float, Text, text
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker
from datetime import datetime, timezone
from sqlalchemy import DateTime

DATABASE_URL = "sqlite:///./portfolio.db"

engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


class Holding(Base):
    __tablename__ = "holdings"

    id = Column(Integer, primary_key=True, index=True)
    ticker = Column(String, unique=True, nullable=False)
    company_name = Column(String, nullable=False)
    quantity = Column(Integer, nullable=False)
    buy_price = Column(Float, nullable=False)
    current_price = Column(Float, nullable=True)
    recommendation = Column(String, nullable=True)   # BUY / HOLD / SELL
    reasoning = Column(Text, nullable=True)
    notes = Column(Text, nullable=True)              # user personal notes


# ── Assignment 4 — MVC Model layer ────────────────────────────────────────────
# This class is the Model in the MVC pattern demonstrated in Phase 3.
# It maps directly to the "strategies" table and holds all persistent state.
# The Controller (strategy_controller.py) reads/writes this model;
# the View is the JSON serialised to the frontend.
class Strategy(Base):
    __tablename__ = "strategies"

    id                    = Column(Integer, primary_key=True, index=True)
    user_id               = Column(String,  default="default", nullable=False)
    natural_language_rule = Column(Text,    nullable=False)
    # Stored as JSON strings — {ticker, condition, threshold, reference_price}
    parsed_condition      = Column(Text,    nullable=True)
    # Stored as JSON string  — {action, quantity}
    parsed_action         = Column(Text,    nullable=True)
    is_active             = Column(Integer, default=1)   # 1=active, 0=paused
    created_at            = Column(String,  nullable=True)  # ISO-8601 UTC string


class PaperAccount(Base):
    __tablename__ = "paper_account"

    id             = Column(Integer, primary_key=True, index=True)
    virtual_cash   = Column(Float,   nullable=False, default=100000.00)
    total_invested = Column(Float,   nullable=False, default=0.0)
    created_at     = Column(DateTime, nullable=True)


class PaperTrade(Base):
    __tablename__ = "paper_trades"

    id             = Column(Integer, primary_key=True, index=True)
    ticker         = Column(String,  nullable=False)
    company_name   = Column(String,  nullable=False, default="")
    trade_type     = Column(String,  nullable=False)   # BUY / SELL
    quantity       = Column(Integer, nullable=False)
    price_at_trade = Column(Float,   nullable=False)
    total_value    = Column(Float,   nullable=False)
    timestamp      = Column(DateTime, nullable=True)
    status         = Column(String,  nullable=False, default="OPEN")   # OPEN / CLOSED
    profit_loss    = Column(Float,   nullable=True)   # null until closed


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def now_utc() -> str:
    """Return current UTC time as an ISO-8601 string."""
    return datetime.now(timezone.utc).isoformat()


def init_db():
    """Create all tables if they don't exist. No seed data — real holdings come from Zerodha."""
    Base.metadata.create_all(bind=engine)
    # Migrate: add 'notes' column if it doesn't exist (SQLite ALTER TABLE is limited but supports ADD COLUMN)
    with engine.connect() as conn:
        try:
            conn.execute(text("ALTER TABLE holdings ADD COLUMN notes TEXT"))
            conn.commit()
            print("[DB] Migrated: added 'notes' column to holdings.")
        except Exception:
            pass  # column already exists — safe to ignore

    # Seed one paper_account row if none exists
    db = SessionLocal()
    try:
        if db.query(PaperAccount).count() == 0:
            db.add(PaperAccount(
                virtual_cash=100000.00,
                total_invested=0.0,
                created_at=datetime.now(timezone.utc),
            ))
            db.commit()
            print("[DB] Seeded paper_account with ₹1,00,000 virtual cash.")
    finally:
        db.close()

    print("[DB] Tables ready.")
