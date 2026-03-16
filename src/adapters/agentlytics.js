/**
 * Agentlytics Adapter — translates Agentlytics SQLite/API data to NormalizedEvent
 *
 * Agentlytics (https://github.com/f/agentlytics)
 * normalizes sessions from 16 AI coding editors into a SQLite cache:
 *
 * SQLite schema (cache.db):
 *   chats: id, source, name, mode, folder, created_at, last_updated_at, bubble_count, _meta
 *   messages: id, chat_id, seq, role, content, model, input_tokens, output_tokens, cache_read, cache_write
 *   tool_calls: id, chat_id, tool_name, args_json, source, folder, timestamp
 *   chat_stats: chat_id, total_messages, user_messages, assistant_messages, tool_messages, ...
 *
 * REST API (when Agentlytics is running):
 *   GET /api/chats/:id → { id, source, name, messages: [{ role, content, model }], stats }
 *
 * Usage:
 *   import { parseAgentlyticsDb, parseAgentlyticsJson } from './adapters/agentlytics.js';
 *   const { events, metadata } = await parseAgentlyticsDb('~/.agentlytics/cache.db', chatId);
 *   const { events, metadata } = parseAgentlyticsJson(apiResponseObject);
 *
 * @module adapters/agentlytics
 */

import { readFileSync } from 'fs';

/**
 * Map Agentlytics role to our format
 */
function mapRole(role) {
  if (!role) return 'assistant';
  const r = role.toLowerCase();
  if (r === 'user' || r === 'human') return 'user';
  if (r === 'assistant' || r === 'ai' || r === 'bot') return 'assistant';
  if (r === 'tool') return 'assistant';
  if (r === 'system') return 'assistant';
  return 'assistant';
}

/**
 * Convert Agentlytics timestamp (ms since epoch) to ISO 8601
 */
function msToIso(ms) {
  if (!ms) return null;
  const d = new Date(ms);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Parse an Agentlytics API response (GET /api/chats/:id) into NormalizedEvents.
 *
 * Expected shape:
 * {
 *   id: string, source: string, name: string, mode: string,
 *   folder: string, createdAt: number, lastUpdatedAt: number,
 *   messages: [{ role: string, content: string, model?: string }],
 *   toolCalls?: [{ tool_name: string, args_json: string, timestamp?: number }]
 * }
 *
 * @param {Object} chatData - Agentlytics chat API response
 * @param {Array} [toolCalls] - Optional tool_calls array (from separate query or enrichment)
 * @returns {{ events: NormalizedEvent[], metadata: Object }}
 */
export function parseAgentlyticsChat(chatData, toolCalls = []) {
  if (!chatData || !chatData.messages) {
    return { events: [], metadata: { source: 'agentlytics', editor: null, eventCount: 0, durationMs: 0 } };
  }

  const messages = chatData.messages;
  const editor = chatData.source || 'unknown';
  const chatStart = chatData.createdAt || chatData.created_at || null;
  const chatId = chatData.id || 'unknown';

  // Index tool calls by approximate position if timestamps available
  const toolCallMap = new Map();
  if (toolCalls && toolCalls.length > 0) {
    for (const tc of toolCalls) {
      if (tc.chat_id === chatId || !tc.chat_id) {
        // Group by timestamp bucket or sequential order
        const key = tc.timestamp || toolCallMap.size;
        if (!toolCallMap.has(key)) toolCallMap.set(key, []);
        toolCallMap.get(key).push(tc);
      }
    }
  }

  const events = [];
  let toolCallIdx = 0;
  const toolCallList = [...toolCallMap.values()].flat();

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const role = mapRole(msg.role);

    // Estimate timestamp from chat start + position ratio
    // Per-message timestamps not available from Agentlytics — flag as estimated
    const estimatedMs = chatStart && chatData.lastUpdatedAt
      ? chatStart + ((chatData.lastUpdatedAt - chatStart) * (i / Math.max(messages.length - 1, 1)))
      : chatStart || null;
    const timestamp = msToIso(estimatedMs);
    const timestampEstimated = !!(chatStart && chatData.lastUpdatedAt && messages.length > 1);
    const sessionDurationMs = (chatStart && estimatedMs) ? estimatedMs - chatStart : 0;

    // Check if this message position has associated tool calls
    let contentType = 'text';
    let toolName = null;
    let toolInput = null;
    let toolUseId = null;

    // For assistant messages, check if there's a tool call nearby
    if (role === 'assistant' && toolCallIdx < toolCallList.length) {
      const tc = toolCallList[toolCallIdx];
      // Heuristic: assign tool calls to assistant messages sequentially
      // Use word-boundary match for short tool names to avoid false positives
      const namePattern = tc.tool_name && tc.tool_name.length <= 5
        ? new RegExp(`\\b${tc.tool_name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
        : null;
      const nameMatches = msg.content && tc.tool_name && (
        namePattern ? namePattern.test(msg.content) : msg.content.includes(tc.tool_name)
      );
      if (nameMatches) {
        contentType = 'tool_use';
        toolName = tc.tool_name;
        try {
          toolInput = typeof tc.args_json === 'string' ? JSON.parse(tc.args_json) : tc.args_json;
        } catch {
          toolInput = { raw: tc.args_json };
        }
        toolUseId = `agl_tc_${tc.id || toolCallIdx}`;
        toolCallIdx++;
      }
    }

    // For tool role messages, mark as tool_result
    if (msg.role && msg.role.toLowerCase() === 'tool') {
      contentType = 'tool_result';
    }

    const rawText = msg.content || '';
    const truncated = rawText.length > 50000;
    events.push({
      index: events.length,
      uuid: `agl_${chatId}_${msg.seq || msg.id || i}`,
      timestamp,
      role,
      contentType,
      text: truncated ? rawText.slice(0, 50000) : rawText,
      truncated,
      timestampEstimated,
      toolName,
      toolInput,
      toolUseId,
      sessionDurationMs: Math.max(0, sessionDurationMs)
    });
  }

  // Append remaining tool calls as separate events if not matched to messages
  while (toolCallIdx < toolCallList.length) {
    const tc = toolCallList[toolCallIdx];
    let parsedArgs;
    try {
      parsedArgs = typeof tc.args_json === 'string' ? JSON.parse(tc.args_json) : tc.args_json;
    } catch {
      parsedArgs = { raw: tc.args_json };
    }

    events.push({
      index: events.length,
      uuid: `agl_tc_${chatId}_${tc.id || toolCallIdx}`,
      timestamp: msToIso(tc.timestamp) || events[events.length - 1]?.timestamp || null,
      role: 'assistant',
      contentType: 'tool_use',
      text: `${tc.tool_name}(${tc.args_json || ''})`,
      toolName: tc.tool_name,
      toolInput: parsedArgs,
      toolUseId: `agl_tc_${tc.id || toolCallIdx}`,
      sessionDurationMs: events[events.length - 1]?.sessionDurationMs || 0
    });
    toolCallIdx++;
  }

  return {
    events,
    metadata: {
      source: 'agentlytics',
      editor,
      title: chatData.name || null,
      workspace: chatData.folder || null,
      mode: chatData.mode || null,
      eventCount: events.length,
      durationMs: events.length > 0 ? events[events.length - 1].sessionDurationMs : 0,
      firstTimestamp: events[0]?.timestamp || null,
      lastTimestamp: events[events.length - 1]?.timestamp || null,
      toolCallCount: toolCallList.length
    }
  };
}

/**
 * Parse an Agentlytics JSON export file.
 * Handles single chat or array of chats.
 *
 * @param {string} filePath - Path to JSON file
 * @returns {{ events: NormalizedEvent[], metadata: Object }}
 */
export function parseAgentlyticsJsonFile(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Failed to parse Agentlytics JSON: ${e.message}`);
  }

  // Single chat
  if (data.messages && !Array.isArray(data[0])) {
    const toolCalls = data.toolCalls || data.tool_calls || [];
    return parseAgentlyticsChat(data, toolCalls);
  }

  // Array of chats
  if (Array.isArray(data)) {
    const allEvents = [];
    const editors = new Set();
    for (const chat of data) {
      const toolCalls = chat.toolCalls || chat.tool_calls || [];
      const { events } = parseAgentlyticsChat(chat, toolCalls);
      for (const evt of events) {
        evt.index = allEvents.length;
        allEvents.push(evt);
      }
      if (chat.source) editors.add(chat.source);
    }
    return {
      events: allEvents,
      metadata: {
        source: 'agentlytics',
        editor: [...editors].join('+'),
        eventCount: allEvents.length,
        chatCount: data.length,
        durationMs: allEvents.length > 0 ? allEvents[allEvents.length - 1].sessionDurationMs : 0,
        firstTimestamp: allEvents[0]?.timestamp || null,
        lastTimestamp: allEvents[allEvents.length - 1]?.timestamp || null
      }
    };
  }

  throw new Error('Unrecognized Agentlytics export format.');
}

/**
 * Parse Agentlytics SQLite database directly (requires better-sqlite3).
 * Dynamically imports better-sqlite3 to avoid hard dependency.
 *
 * @param {string} dbPath - Path to cache.db
 * @param {string} [chatId] - Specific chat ID (optional, all chats if omitted)
 * @returns {Promise<{ events: NormalizedEvent[], metadata: Object }>}
 */
export async function parseAgentlyticsDb(dbPath, chatId = null) {
  let Database;
  try {
    const mod = await import('better-sqlite3');
    Database = mod.default || mod;
  } catch {
    throw new Error('better-sqlite3 not installed. Install with: npm install better-sqlite3\nOr export from Agentlytics as JSON instead.');
  }

  const db = new Database(dbPath, { readonly: true });

  try {
    const chatQuery = chatId
      ? db.prepare('SELECT * FROM chats WHERE id = ?')
      : db.prepare('SELECT * FROM chats ORDER BY created_at DESC');

    const chats = chatId ? [chatQuery.get(chatId)] : chatQuery.all();
    const msgStmt = db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY seq ASC');
    const tcStmt = db.prepare('SELECT * FROM tool_calls WHERE chat_id = ? ORDER BY timestamp ASC');

    const allEvents = [];
    const editors = new Set();

    for (const chat of chats) {
      if (!chat) continue;
      const messages = msgStmt.all(chat.id);
      const toolCalls = tcStmt.all(chat.id);

      const chatData = {
        ...chat,
        createdAt: chat.created_at,
        lastUpdatedAt: chat.last_updated_at,
        messages: messages.map(m => ({
          id: m.id,
          seq: m.seq,
          role: m.role,
          content: m.content,
          model: m.model
        }))
      };

      const { events } = parseAgentlyticsChat(chatData, toolCalls);
      for (const evt of events) {
        evt.index = allEvents.length;
        allEvents.push(evt);
      }
      if (chat.source) editors.add(chat.source);
    }

    return {
      events: allEvents,
      metadata: {
        source: 'agentlytics',
        editor: [...editors].join('+'),
        eventCount: allEvents.length,
        chatCount: chats.filter(Boolean).length,
        durationMs: allEvents.length > 0 ? allEvents[allEvents.length - 1].sessionDurationMs : 0,
        firstTimestamp: allEvents[0]?.timestamp || null,
        lastTimestamp: allEvents[allEvents.length - 1]?.timestamp || null
      }
    };
  } finally {
    db.close();
  }
}
