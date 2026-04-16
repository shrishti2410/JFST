# Stock Portfolio Assistant

An AI-powered full-stack stock portfolio tracker for Indian equities (NSE/BSE),
built with FastAPI, SQLite, and Claude claude-sonnet-4-6.

---

## Project Structure

```
stock-portfolio-assistant-clg/
├── backend/
│   ├── main.py          — FastAPI app, CORS, startup
│   ├── models.py        — SQLAlchemy models + seed data
│   ├── portfolio.py     — CRUD routes + Yahoo Finance price refresh
│   ├── analysis.py      — Claude AI analysis (single stock + portfolio)
│   └── requirements.txt
├── frontend/
│   ├── index.html       — Dashboard UI (pure HTML/CSS/JS)
│   ├── dashboard.js     — XMLHttpRequest AJAX calls
│   └── style.css        — Dark theme styling
└── README.md
```

---

## Setup

### 1. Clone / navigate into the project

```bash
cd stock-portfolio-assistant-clg
```

### 2. Create and activate a virtual environment

```bash
# Windows
python -m venv venv
venv\Scripts\activate

# macOS/Linux
python -m venv venv
source venv/bin/activate
```

### 3. Install dependencies

```bash
cd backend
pip install -r requirements.txt
```

### 4. Add your Anthropic API key

Create `backend/.env`:

```env
ANTHROPIC_API_KEY=sk-ant-...your-key-here...
```

> The AI analysis routes require a valid key.
> All other routes (CRUD, price refresh) work without it.

### 5. Run the server

```bash
# from inside backend/
uvicorn main:app --reload --port 8000
```

### 6. Open the dashboard

Option A — served by FastAPI:
```
http://localhost:8000
```

Option B — open directly in browser:
```
frontend/index.html   (double-click or use VS Code Live Server)
```

---

## API Reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/portfolio/holdings` | List all holdings with computed fields |
| GET | `/api/portfolio/holdings/{id}` | Get single holding |
| POST | `/api/portfolio/holdings` | Add new holding |
| PUT | `/api/portfolio/holdings/{id}` | Update holding |
| DELETE | `/api/portfolio/holdings/{id}` | Remove holding |
| POST | `/api/portfolio/holdings/refresh-prices` | Fetch live prices via yfinance |
| GET | `/api/portfolio/summary` | Portfolio-level summary stats |
| POST | `/api/analysis/{id}` | AI analysis for one stock |
| POST | `/api/analysis/portfolio/all` | AI analysis of full portfolio |

Interactive docs: `http://localhost:8000/docs`

---

## Seeded Holdings

| Ticker | Company | Qty | Buy Price |
|--------|---------|-----|-----------|
| RELIANCE.NS | Reliance Industries Ltd | 50 | ₹2,750 |
| TCS.NS | Tata Consultancy Services Ltd | 30 | ₹3,480 |
| INFY.NS | Infosys Ltd | 80 | ₹1,420 |
| HDFCBANK.NS | HDFC Bank Ltd | 60 | ₹1,575 |
| WIPRO.NS | Wipro Ltd | 120 | ₹445 |

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend API | FastAPI + Uvicorn |
| Database | SQLite via SQLAlchemy |
| Price Data | yfinance (Yahoo Finance) |
| AI Analysis | Anthropic Claude claude-sonnet-4-6 |
| Frontend | Pure HTML / CSS / JavaScript (XMLHttpRequest) |

---

## Assignment Alignment

| Assignment | Coverage |
|-----------|----------|
| Assignment 1 | `style.css` — custom CSS, layout, responsive design |
| Assignment 2 | `index.html` — semantic HTML, forms, tables, modals |
| Assignment 3 | `dashboard.js` — XMLHttpRequest AJAX, DOM manipulation |
| Claude API | `analysis.py` — Anthropic SDK with prompt caching |
