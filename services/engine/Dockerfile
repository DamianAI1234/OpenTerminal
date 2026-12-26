FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    OPEN_TERMINAL_GATEWAY_MODE=true \
    OPEN_TERMINAL_DATA_DIR=/data \
    OPEN_TERMINAL_VAULT_PATH=/data/keys.env \
    OPEN_TERMINAL_PREFS_PATH=/data/admin_preferences.json \
    OPEN_TERMINAL_PORTFOLIO_PATH=/data/admin_portfolio.json \
    PORT=8765

WORKDIR /app

# Install minimal native build tools only if needed by wheels
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml ./
COPY app ./app

RUN pip install --no-cache-dir --upgrade pip && pip install --no-cache-dir .

RUN mkdir -p /data

EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/health || exit 1

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8765}"]
