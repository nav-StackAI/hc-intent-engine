/**
 * CASS Adapter — translates Coding Agent Session Search output to NormalizedEvent
 *
 * CASS (https://github.com/Dicklesworthstone/coding_agent_session_search)
 * normalizes sessions from 13+ AI coding tools into:
 *   Conversation → Message → Snippet
 *
 * CASS JSON export fields (per message):
 *   idx: number, role: "User"|"Agent"|"Tool"|"System"|Other(string),
 *   content: string, created_at: unix_ms|null, extra_json: object,
 *   snippets: [{ file_path, start_line, end_line, language, snippet_text }]
 *
 * CASS conversation fields:
 *   agent_slug: string (e.g. "claude", "cursor", "codex"),
 *   workspace: string|null, title: string|null,
 *   started_at/ended_at: unix_ms|null, metadata_json: object
 *
 * Usage:
 *   import { parseCassJson, parseCassJsonFile } from './adapters/cass.js';
 *   const { events, metadata } = parseCassJson(conversationObject);
 *   const { events, metadata } = await parseCassJsonFile('./export.json');
 *
 * @module adapters/cass
 */

import { readFileSync } from 'fs';

/**
 * Map CASS MessageRole to our role format
 */
function mapRole(cassRole) {
  if (!cassRole) return 'assistant';
  const r = typeof cassRole === 'string' ? cassRole.toLowerCase() : String(cassRole).toLowerCase();
  if (r === 'user') return 'user';
  if (r === 'agent' || r === 'assistant') return 'assistant';
  if (r === 'tool') return 'assistant'; // tool results come from assistant side
  if (r === 'system') return 'assistant';
  return 'assistant';
}

/**
 * Convert unix timestamp (seconds or ms) to ISO 8601
 */
function unixToIso(ts) {
  if (!ts) return null;
  // CASS uses i64 — could be seconds or milliseconds
  // If < 1e12, assume seconds; otherwise ms
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const d = new Date(ms);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Extract tool information from CASS extra_json field.
 * Different agents store tool data differently in extra_json.
 */
function extractToolInfo(extraJson) {
  if (!extraJson || typeof extraJson !== 'object') return { toolName: null, toolInput: null, toolUseId: null };

  // Claude Code format in extra_json
  if (extraJson.tool_name || extraJson.name) {
    return {
      toolName: extraJson.tool_name || extraJson.name || null,
      toolInput: extraJson.input || extraJson.arguments || extraJson.args || null,
      toolUseId: extraJson.tool_use_id || extraJson.id || null
    };
  }

  // Generic tool call format
  if (extraJson.tool_calls && Array.isArray(extraJson.tool_calls) && extraJson.tool_calls.length > 0) {
    const tc = extraJson.tool_calls[0];
    return {
      toolName: tc.name || tc.function?.name || null,
      toolInput: tc.arguments || tc.input || tc.function?.arguments || null,
      toolUseId: tc.id || null
    };
  }

  return { toolName: null, toolInput: null, toolUseId: null };
}

/**
 * Determine contentType from CASS message role and extra_json
 */
function determineContentType(role, extraJson) {
  const rLower = typeof role === 'string' ? role.toLowerCase() : '';
  if (rLower === 'tool') return 'tool_result';

  const toolInfo = extractToolInfo(extraJson);
  if (toolInfo.toolName) return 'tool_use';

  return 'text';
}

/**
 * Parse a single CASS Conversation object into NormalizedEvents.
 *
 * @param {Object} conversation - CASS Conversation object with messages array
 * @returns {{ events: NormalizedEvent[], metadata: Object }}
 */
export function parseCassConversation(conversation) {
  if (!conversation || !conversation.messages) {
    return { events: [], metadata: { source: 'cass', agent: null, eventCount: 0, durationMs: 0 } };
  }

  const messages = conversation.messages;
  const agentSlug = conversation.agent_slug || 'unknown';
  const convStarted = unixToIso(conversation.started_at);
  const startMs = conversation.started_at
    ? (conversation.started_at < 1e12 ? conversation.started_at * 1000 : conversation.started_at)
    : null;

  const events = [];

  for (const msg of messages) {
    const role = mapRole(msg.role);
    const contentType = determineContentType(msg.role, msg.extra_json);
    const toolInfo = extractToolInfo(msg.extra_json);
    const timestamp = unixToIso(msg.created_at) || convStarted;

    const msgMs = msg.created_at
      ? (msg.created_at < 1e12 ? msg.created_at * 1000 : msg.created_at)
      : null;
    const sessionDurationMs = (startMs && msgMs) ? msgMs - startMs : 0;

    // Main content event
    let text = msg.content || '';

    // For tool messages, append snippet context if available
    if (msg.snippets && msg.snippets.length > 0) {
      const snippetContext = msg.snippets
        .filter(s => s.snippet_text)
        .map(s => {
          const loc = s.file_path ? `[${s.file_path}:${s.start_line || '?'}]` : '';
          return `${loc}\n${s.snippet_text}`;
        })
        .join('\n---\n');
      if (snippetContext && contentType === 'tool_result') {
        text = text ? `${text}\n${snippetContext}` : snippetContext;
      }
    }

    const truncated = text.length > 50000;
    events.push({
      index: events.length,
      uuid: `cass_${agentSlug}_${msg.id || msg.idx || events.length}`,
      timestamp,
      role,
      contentType,
      text: truncated ? text.slice(0, 50000) : text,
      truncated,
      toolName: toolInfo.toolName,
      toolInput: typeof toolInfo.toolInput === 'string'
        ? (() => { try { return JSON.parse(toolInfo.toolInput); } catch { return { raw: toolInfo.toolInput }; } })()
        : toolInfo.toolInput,
      toolUseId: toolInfo.toolUseId,
      sessionDurationMs: Math.max(0, sessionDurationMs)
    });
  }

  return {
    events,
    metadata: {
      source: 'cass',
      agent: agentSlug,
      title: conversation.title || null,
      workspace: conversation.workspace || null,
      eventCount: events.length,
      durationMs: events.length > 0 ? events[events.length - 1].sessionDurationMs : 0,
      firstTimestamp: events[0]?.timestamp || null,
      lastTimestamp: events[events.length - 1]?.timestamp || null
    }
  };
}

/**
 * Parse a CASS JSON export file containing one or more conversations.
 * Handles both single conversation objects and arrays of conversations.
 *
 * @param {string} filePath - Path to CASS JSON export
 * @returns {{ events: NormalizedEvent[], metadata: Object }}
 */
export function parseCassJsonFile(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Failed to parse CASS JSON file: ${e.message}`);
  }

  // Single conversation
  if (data.messages && Array.isArray(data.messages)) {
    return parseCassConversation(data);
  }

  // Array of conversations — merge all events sequentially
  if (Array.isArray(data)) {
    const allEvents = [];
    const agents = new Set();
    for (const conv of data) {
      const { events } = parseCassConversation(conv);
      for (const evt of events) {
        evt.index = allEvents.length;
        allEvents.push(evt);
      }
      if (conv.agent_slug) agents.add(conv.agent_slug);
    }
    return {
      events: allEvents,
      metadata: {
        source: 'cass',
        agent: [...agents].join('+'),
        eventCount: allEvents.length,
        conversationCount: data.length,
        durationMs: allEvents.length > 0 ? allEvents[allEvents.length - 1].sessionDurationMs : 0,
        firstTimestamp: allEvents[0]?.timestamp || null,
        lastTimestamp: allEvents[allEvents.length - 1]?.timestamp || null
      }
    };
  }

  // Search results format (hits array)
  if (data.hits && Array.isArray(data.hits)) {
    throw new Error('CASS search results format not directly parseable. Export full conversations with `cass export --json`.');
  }

  throw new Error('Unrecognized CASS export format. Expected conversation object or array.');
}

/**
 * Parse CASS JSONL output (one conversation per line).
 *
 * @param {string} filePath - Path to CASS JSONL export
 * @returns {{ events: NormalizedEvent[], metadata: Object }}
 */
export function parseCassJsonlFile(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  const allEvents = [];
  const agents = new Set();
  let convCount = 0;

  let start = 0;
  for (let i = 0; i <= raw.length; i++) {
    if (i === raw.length || raw[i] === '\n') {
      if (i > start) {
        const line = raw.slice(start, i).trim();
        if (line) {
          try {
            const conv = JSON.parse(line);
            if (conv.messages) {
              const { events } = parseCassConversation(conv);
              for (const evt of events) {
                evt.index = allEvents.length;
                allEvents.push(evt);
              }
              if (conv.agent_slug) agents.add(conv.agent_slug);
              convCount++;
            }
          } catch { /* skip malformed lines */ }
        }
      }
      start = i + 1;
    }
  }

  return {
    events: allEvents,
    metadata: {
      source: 'cass',
      agent: [...agents].join('+'),
      eventCount: allEvents.length,
      conversationCount: convCount,
      durationMs: allEvents.length > 0 ? allEvents[allEvents.length - 1].sessionDurationMs : 0,
      firstTimestamp: allEvents[0]?.timestamp || null,
      lastTimestamp: allEvents[allEvents.length - 1]?.timestamp || null
    }
  };
}
