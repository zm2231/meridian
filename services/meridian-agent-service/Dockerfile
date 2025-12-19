# syntax=docker/dockerfile:1

# --- Builder Stage ---
FROM python:3.11-slim AS builder

# Install uv for fast dependency installation
RUN pip install uv

WORKDIR /app

# Copy only dependency definitions first for better layer caching
COPY pyproject.toml ./

# Install dependencies efficiently
RUN uv pip install --system --no-cache --requirement pyproject.toml && \
    rm -rf /root/.cache /tmp/* /var/tmp/*

# --- Runtime Stage ---
FROM python:3.11-slim

# Install only runtime essentials and clean up in one layer
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
    ca-certificates && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Create a non-root user for security
RUN useradd --create-home --shell /bin/bash appuser
USER appuser
WORKDIR /home/appuser/app

# Copy installed dependencies from the builder stage
COPY --from=builder /usr/local/lib/python3.11/site-packages /usr/local/lib/python3.11/site-packages
COPY --from=builder /usr/local/bin /usr/local/bin

# Copy application code
COPY --chown=appuser:appuser ./src ./src
COPY --chown=appuser:appuser pyproject.toml ./

# Environment variables
ENV PYTHONUNBUFFERED=1 \
    PYTHONPATH=/home/appuser/app:${PYTHONPATH}

# Expose the default port
EXPOSE 8080

# Run the application using uvicorn
CMD ["uvicorn", "src.meridian_agent.main:app", "--host", "0.0.0.0", "--port", "8080"]
