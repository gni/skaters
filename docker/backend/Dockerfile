FROM python:3.15.2-alpine3.24 AS base
RUN apk add --no-cache libstdc++ libpq
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

FROM base AS builder
COPY requirements.lock .
RUN python -m pip wheel --no-cache-dir --only-binary=:all: --require-hashes --wheel-dir /app/wheels -r requirements.lock


FROM base AS runtime

RUN addgroup -S app && adduser -S -D -H -G app app

COPY --from=builder /app/wheels /wheels
COPY --from=builder /app/requirements.lock .
RUN python -m pip install --no-index --find-links=/wheels --no-cache-dir --require-hashes -r requirements.lock && python -m pip check

COPY app/ ./app/
COPY alembic/ ./alembic/
COPY alembic.ini ./alembic.ini

RUN chmod -R go-w /app

USER app

# Fail at image build time if the system-linked PostgreSQL driver cannot load.
# Normal deployments retain their existing Psycopg implementation selection.
RUN PSYCOPG_IMPL=python PYTHONPATH=/app/app/shared/db/system_libpq python -c 'from psycopg import pq; assert pq.__impl__ == "python"; assert pq.version() >= 180000; print("System libpq:", pq.version())'

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log", "--ws", "websockets", "--ws-max-size", "1024", "--ws-max-queue", "4", "--ws-per-message-deflate", "false"]