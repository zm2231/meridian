# Meridian Agent Service

Python FastAPI service implementing a dual-agent architecture for conversational AI with Composio integrations.

## Architecture

```
                    ┌─────────────────────────────────────┐
                    │      Nuxt Frontend (Full Parity)    │
                    │  - Brief viewing & interaction      │
                    │  - Settings & preferences           │
                    │  - Composio connection management   │
                    └──────────────────┬──────────────────┘
                                       │
┌──────────────────────────────────────┼──────────────────────────────────────┐
│                                      ▼                                       │
│  ┌─────────────────────────────────────────────────────────────────────┐    │
│  │            Python Agent Service (FastAPI) - PRIMARY BACKEND          │    │
│  │  ┌─────────────────────────────────────────────────────────────┐   │    │
│  │  │  InteractionAgent (Front-facing Persona)                     │   │    │
│  │  │  - Handles all user conversations                            │   │    │
│  │  │  - Routes to ExecutionAgents                                 │   │    │
│  │  │  - Synthesizes responses                                     │   │    │
│  │  └─────────────────────────────────────────────────────────────┘   │    │
│  │  ┌─────────────────────────────────────────────────────────────┐   │    │
│  │  │  ExecutionBatchManager (Parallel Coordination)               │   │    │
│  │  │  - Runs multiple agents concurrently                         │   │    │
│  │  │  - Aggregates results                                        │   │    │
│  │  └─────────────────────────────────────────────────────────────┘   │    │
│  │  ┌─────────────────────────────────────────────────────────────┐   │    │
│  │  │  ExecutionAgents (Specialists)                               │   │    │
│  │  │  - BriefAgent (generate, fetch, summarize)                  │   │    │
│  │  │  - EmailAgent (Gmail via Composio)                          │   │    │
│  │  │  - CalendarAgent (Calendar via Composio)                    │   │    │
│  │  │  - WhatsAppAgent (messaging via Twilio)                     │   │    │
│  │  └─────────────────────────────────────────────────────────────┘   │    │
│  │                                                                     │    │
│  │  [Composio Integration Layer] - All OAuth, tool execution           │    │
│  │  [Redis Queue] - Async message processing                           │    │
│  │  [Scheduler] - Proactive brief delivery                            │    │
│  └─────────────────────────────────────────────────────────────────────┘    │
│                         │                    │                               │
│                         ▼                    ▼                               │
│  ┌─────────────────────────────┐  ┌─────────────────────────────┐          │
│  │    PostgreSQL (Shared)      │  │   Trigger.dev Tasks         │          │
│  │  - Users, profiles          │  │  - Brief generation         │          │
│  │  - Agent conversations      │  │  - Article processing       │          │
│  │  - Reports/briefs           │  │  - Exa research             │          │
│  └─────────────────────────────┘  └─────────────────────────────┘          │
│                                                                              │
│  ┌─────────────────────────────┐                                            │
│  │  Cloudflare Workers (Thin)  │  ← Retained only for:                      │
│  │  - R2 storage operations    │    - Durable Objects (RSS ingestion)       │
│  │  - Durable Objects          │    - R2 article storage                    │
│  │  - Queue processing         │    - Edge-optimized operations             │
│  └─────────────────────────────┘                                            │
└──────────────────────────────────────────────────────────────────────────────┘
                                       │
                    ┌──────────────────┴──────────────────┐
                    │     WhatsApp / Twilio Webhooks      │
                    │  - Incoming messages                │
                    │  - Proactive brief delivery         │
                    └─────────────────────────────────────┘
```

## Features

- **Dual-Agent Architecture**: InteractionAgent (front-facing) + ExecutionAgents (specialists)
- **Phone-based Auth**: Primary authentication via WhatsApp/SMS
- **Composio Integration**: OAuth for Gmail, Google Calendar, WhatsApp
- **LangGraph Orchestration**: State machine for conversation flow
- **Parallel Execution**: ExecutionBatchManager runs multiple agents concurrently
- **Async Processing**: Redis queue for WhatsApp/SMS message handling

## Quick Start

### Prerequisites

- Python 3.11+
- PostgreSQL
- Redis

### Environment Variables

```bash
# Required
DATABASE_URL=postgresql+asyncpg://user:pass@localhost:5432/meridian
REDIS_URL=redis://localhost:6379
ANTHROPIC_API_KEY=sk-ant-...
COMPOSIO_API_KEY=...

# Optional (for messaging)
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_WHATSAPP_NUMBER=+1234567890
```

### Installation

```bash
cd services/meridian-agent-service

# Install dependencies
pip install -e .

# Run API server
uvicorn src.meridian_agent.main:app --reload --port 8080

# Run message worker (separate terminal)
python -m src.meridian_agent.queue.worker
```

### API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check |
| `/auth/phone` | POST | Request phone verification |
| `/auth/verify` | POST | Verify phone code |
| `/conversations/{user_id}/message` | POST | Send message to agent |
| `/webhooks/twilio/whatsapp` | POST | WhatsApp webhook |

## Project Structure

```
src/meridian_agent/
├── main.py                 # FastAPI app entry
├── config.py               # Settings management
├── api/routers/            # API endpoints
│   ├── auth.py             # Phone auth
│   ├── conversation.py     # Agent conversations
│   └── webhooks.py         # Twilio webhooks
├── agents/                 # Agent implementations
│   ├── base.py             # BaseExecutionAgent
│   ├── interaction_agent.py # LangGraph orchestration
│   ├── batch_manager.py    # Parallel execution
│   └── specialists/        # BriefAgent, EmailAgent, CalendarAgent
├── composio/               # Composio integration
├── queue/                  # Redis message queue
├── services/               # Business logic
└── db/                     # SQLAlchemy models
```

## Deployment

### Docker

```bash
docker build -t meridian-agent-service .
docker run -p 8080:8080 --env-file .env meridian-agent-service
```

### Fly.io

```bash
flyctl deploy
```
