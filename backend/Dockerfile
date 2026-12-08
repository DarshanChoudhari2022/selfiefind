FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    MODELS_DIR=/models MEDIA_ROOT=/data/media

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY scripts/download_models.sh /tmp/download_models.sh
RUN sh /tmp/download_models.sh /models

COPY . .
RUN useradd -m -u 1000 app && mkdir -p /data/media && chown -R app /data /app
USER app

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD curl -fs http://localhost:${PORT:-8000}/api/health || exit 1
CMD ["sh", "scripts/start.sh"]
