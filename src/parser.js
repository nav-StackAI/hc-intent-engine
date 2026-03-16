/**
 * Session Parser — reads Claude Code JSONL files into normalized events
 *
 * Handles the actual Claude Code JSONL format:
 * - Top-level keys: parentUuid, type, message, uuid, timestamp, sessionId, etc.
 * - message.role: "user" | "assistant"
 * - message.content: string (user text) | array of content blocks
 * - Content block types: "text", "tool_use", "tool_result"
 *
 * Two parsing modes:
 *   parseSessionAsync() — streaming, handles large files (recommended)
 *   parseSession()      — synchronous, backward-compatible
 *
 * @module parser
 */

import { readFileSync, createReadStream } from 'fs';
import { createInterface } from 'readline';

/**
 * @typedef {Object} NormalizedEvent
 * @property {number} index - Event position in session
 * @property {string} uuid - Unique event ID
 * @property {string} timestamp - ISO 8601 timestamp
 * @property {string} role - "user" | "assistant"
 * @property {string} contentType - "text" | "tool_use" | "tool_result"
 * @property {string} text - Extracted text content
 * @property {string|null} toolName - Tool name if tool_use (Read, Edit, Bash, etc.)
 * @property {Object|null} toolInput - Tool input parameters if tool_use
 * @property {string|null} toolUseId - Tool use ID for correlating results
 * @property {number} sessionDurationMs - Time since session start
 */

/**
 * Safely parse a timestamp, returning 0 for invalid values
 */
function safeTimestamp(ts) {
  if (!ts) return NaN;
  const ms = new Date(ts).getTime();
  return isNaN(ms) ? NaN : ms;
}

/**
 * Process a single parsed JSONL object into normalized events.
 * Shared logic between sync and async parsers.
 * @param {Object} obj - Parsed JSON line
 * @param {Object} state - Mutable parsing state
 */
function processLine(obj, state) {
  if (!obj.message || !obj.message.role) return;

  if (!state.sessionId) {
    state.sessionId = obj.sessionId || null;
  }

  const timestamp = obj.timestamp || null;
  if (timestamp && isNaN(state.firstTimestamp)) {
    const parsed = safeTimestamp(timestamp);
    if (!isNaN(parsed)) {
      state.firstTimestamp = parsed;
    }
  }

  const role = obj.message.role;
  const content = obj.message.content;

  const durationMs = (ts) => {
    if (!ts || isNaN(state.firstTimestamp)) return 0;
    const parsed = safeTimestamp(ts);
    return isNaN(parsed) ? 0 : parsed - state.firstTimestamp;
  };

  if (typeof content === 'string') {
    state.events.push({
      index: state.events.length,
      uuid: obj.uuid || `evt_${state.events.length}`,
      timestamp, role,
      contentType: 'text',
      text: content,
      toolName: null, toolInput: null, toolUseId: null,
      sessionDurationMs: durationMs(timestamp)
    });
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (block.type === 'text' && block.text) {
        state.events.push({
          index: state.events.length,
          uuid: obj.uuid || `evt_${state.events.length}`,
          timestamp, role,
          contentType: 'text',
          text: block.text,
          toolName: null, toolInput: null, toolUseId: null,
          sessionDurationMs: durationMs(timestamp)
        });
      } else if (block.type === 'tool_use') {
        state.events.push({
          index: state.events.length,
          uuid: obj.uuid || `evt_${state.events.length}`,
          timestamp, role,
          contentType: 'tool_use',
          text: JSON.stringify(block.input || {}),
          toolName: block.name || null,
          toolInput: block.input || null,
          toolUseId: block.id || null,
          sessionDurationMs: durationMs(timestamp)
        });
      } else if (block.type === 'tool_result') {
        const resultText = typeof block.content === 'string'
          ? block.content
          : Array.isArray(block.content)
            ? block.content.map(c => c.text || '').join('\n')
            : '';
        state.events.push({
          index: state.events.length,
          uuid: obj.uuid || `evt_${state.events.length}`,
          timestamp, role,
          contentType: 'tool_result',
          text: resultText.slice(0, 2000),
          toolName: null, toolInput: null,
          toolUseId: block.tool_use_id || null,
          sessionDurationMs: durationMs(timestamp)
        });
      }
    }
  }
}

/**
 * Build metadata from parsing state
 */
function buildMetadata(state) {
  return {
    sessionId: state.sessionId,
    eventCount: state.events.length,
    rawLineCount: state.rawLineCount,
    durationMs: state.events.length > 0
      ? state.events[state.events.length - 1].sessionDurationMs
      : 0,
    firstTimestamp: state.events[0]?.timestamp || null,
    lastTimestamp: state.events[state.events.length - 1]?.timestamp || null
  };
}

function createState() {
  return { events: [], sessionId: null, firstTimestamp: NaN, rawLineCount: 0 };
}

/**
 * Parse a Claude Code JSONL file using streaming (async).
 * Preferred for large files — reads line-by-line without loading entire file.
 * @param {string} filePath - Path to .jsonl file
 * @returns {Promise<{ events: NormalizedEvent[], metadata: Object }>}
 */
export async function parseSessionAsync(filePath) {
  const state = createState();

  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf-8' }),
    crlfDelay: Infinity
  });

  for await (const line of rl) {
    if (!line.trim()) continue;
    state.rawLineCount++;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    processLine(obj, state);
  }

  return { events: state.events, metadata: buildMetadata(state) };
}

/**
 * Parse a Claude Code JSONL file synchronously.
 * Uses readFileSync — for very large files (>50MB), prefer parseSessionAsync.
 * @param {string} filePath - Path to .jsonl file
 * @returns {{ events: NormalizedEvent[], metadata: Object }}
 */
export function parseSession(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  const state = createState();

  // Process line-by-line by scanning for newlines
  // (avoids creating a massive split array for large files)
  let start = 0;
  for (let i = 0; i <= raw.length; i++) {
    if (i === raw.length || raw[i] === '\n') {
      if (i > start) {
        const line = raw.slice(start, i).trim();
        if (line) {
          state.rawLineCount++;
          let obj;
          try {
            obj = JSON.parse(line);
          } catch {
            start = i + 1;
            continue;
          }
          processLine(obj, state);
        }
      }
      start = i + 1;
    }
  }

  return { events: state.events, metadata: buildMetadata(state) };
}
