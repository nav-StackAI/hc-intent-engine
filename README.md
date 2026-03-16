# @humancontext/intent-engine

**Human-intent extraction from AI coding sessions.**

HumanContext reads your AI coding sessions (Claude Code, Cursor, Windsurf, Copilot, and 20+ other tools) and tells you what *you* decided — not what the AI said.

## What It Does

AI coding tools generate thousands of events per session. This engine extracts human intent:

- **Activity Classification** — categorizes every event (navigation, editing, comprehension, communication)
- **Universal Ingestion** — auto-detects and parses sessions from Claude Code, CASS-compatible tools, and Agentlytics-compatible editors
- **Decision Capture** — identifies when developers accepted, rejected, or redirected AI suggestions

## Quick Start

```bash
npm install @humancontext/intent-engine

# Analyze a Claude Code session
npx hc-intent ./session.jsonl

# Works with any supported format — auto-detected
npx hc-intent ./cass-export.json
npx hc-intent ./agentlytics-cache.db
```

## Supported Formats

| Format | Source Tools | Detection |
|--------|------------|-----------|
| Claude Code JSONL | Claude Code | `.jsonl` with `message.role` + `uuid` |
| CASS JSON/JSONL | 13+ agents (Claude Code, Cursor, Windsurf, Aider, etc.) | `agent_slug` + `messages[]` |
| Agentlytics JSON | 16+ editors (Cursor, Windsurf, Copilot, etc.) | `source` + `messages[]` |
| Agentlytics SQLite | Same as above (local cache) | `.db` / `.sqlite` extension |

Format is auto-detected from file extension and content structure. Override with `{ format }` option.

## API

```javascript
import { analyzeSession } from '@humancontext/intent-engine';

// Auto-detects format, returns full analysis
const result = analyzeSession('./session.jsonl');

console.log(result.classification);  // Activity distribution
console.log(result.phases);          // Cognitive phase timeline
console.log(result.narrative);       // What happened, in English
console.log(result.decisions);       // Every accept/reject/redirect
```

### Adapter API (direct access)

```javascript
import { ingest, ingestSync, detectFormat, SourceFormat } from '@humancontext/intent-engine/adapters';

// Auto-detect and parse any format
const { events, metadata } = ingestSync('./session-file');

// Or specify format explicitly
const result = await ingest('./cache.db', { format: SourceFormat.AGENTLYTICS_DB });

// Individual adapters
import { parseCassConversation } from '@humancontext/intent-engine/adapters/cass';
import { parseAgentlyticsChat } from '@humancontext/intent-engine/adapters/agentlytics';
```

## Architecture

This is the **open-source core** of [HumanContext.ai](https://humancontext.ai). The full product adds:

- Phase detection with hysteresis (cognitive workflow timeline)
- Intent narrative construction (natural language session summaries)
- Pattern-based decision analysis (rationale categorization)
- MCP Server, Telegram/Slack bots, HTML dashboard

The open core gives you classification + ingestion + decisions. The closed layers add the intelligence that turns raw signals into actionable developer insights.

## Ingestion Architecture

```
┌─────────────────┐   ┌──────────────────┐   ┌───────────────────┐
│ Claude Code     │   │ CASS (13+ tools) │   │ Agentlytics (16+) │
│ .jsonl          │   │ .json / .jsonl   │   │ .json / .db       │
└────────┬────────┘   └────────┬─────────┘   └────────┬──────────┘
         │                     │                       │
         └─────────┬───────────┴───────────┬───────────┘
                   │                       │
            detectFormat()          ingest() / ingestSync()
                   │                       │
                   └───────────┬───────────┘
                               │
                    ┌──────────▼──────────┐
                    │   NormalizedEvent    │
                    │ (unified schema)    │
                    └─────────────────────┘
```

Every adapter produces the same `NormalizedEvent` objects:

```
{ index, uuid, timestamp, role, contentType, text, toolName, toolInput, toolUseId, sessionDurationMs }
```

## Contributing

We use CASS and Agentlytics for session ingestion. Contributions to those projects directly benefit HumanContext:

- **[CASS](https://github.com/cass-project/cass)** — Add connectors for more AI coding tools
- **[Agentlytics](https://github.com/agentlytics/agentlytics)** — Improve editor integrations

For this repo: PRs welcome for Layer 1 classification improvements, new adapter formats, CLI enhancements, and bug fixes. CLA required (automated via GitHub bot).

## License

Apache 2.0 — see [LICENSE](./LICENSE).

---

Built by [HumanContext.ai](https://humancontext.ai) — Mission control for developers using AI coding tools.
