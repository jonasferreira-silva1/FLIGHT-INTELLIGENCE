# ==============================================================================
# Stage 1: Builder — instala dependências e treina os modelos com checksums
# ==============================================================================
FROM python:3.11-slim AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /build

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app/ ./app/
COPY model/ ./model/

# Treina os modelos na fase de build e gera model/checksums.json (SHA-256)
RUN python model/train.py

# ==============================================================================
# Stage 2: Runner — execução não-privilegiada (UID 1001) e somente leitura
# ==============================================================================
FROM python:3.11-slim AS runner

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH="/app" \
    PATH="/opt/venv/bin:$PATH"

WORKDIR /app

# Cria grupo e usuário dedicados sem privilégios e sem shell interativo
RUN groupadd --system --gid 1001 mlgroup && \
    useradd --system --uid 1001 --gid mlgroup --no-create-home --shell /sbin/nologin appuser

# Copia dependências, código e modelos treinados pertencentes a root:mlgroup
COPY --from=builder --chown=root:mlgroup /opt/venv /opt/venv
COPY --from=builder --chown=root:mlgroup /build/app ./app
COPY --from=builder --chown=root:mlgroup /build/model ./model

# Least Privilege: define dono root:mlgroup no /app inteiro e remove escrita em runtime
RUN chown -R root:mlgroup /app && \
    chmod -R a-w,u=rX,g=rX,o= /app

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)" || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
