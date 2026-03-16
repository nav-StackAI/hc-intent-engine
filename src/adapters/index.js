/**
 * Unified Ingestion — auto-detects source format and produces NormalizedEvents
 *
 * Supports:
 *   - Claude Code JSONL (native parser)
 *   - CASS JSON/JSONL exports (13+ AI coding tools)
 *   - Agentlytics JSON exports or SQLite database (16 editors)
 *
 * The auto-detect logic examines file extension and content structure
 * to route to the correct adapter without user configuration.
 *
 * @module adapters
 */

import { readFileSync } from 'fs';
import { parseSession, parseSessionAsync } from '../parser.js';
import { parseCassConversation, parseCassJsonFile, parseCassJsonlFile } from './cass.js';
import { parseAgentlyticsChat, parseAgentlyticsJsonFile, parseAgentlyticsDb } from './agentlytics.js';

/**
 * Source format identifiers
 */
export const SourceFormat = {
  CLAUDE_CODE_JSONL: 'claude_code_jsonl',
  CASS_JSON: 'cass_json',
  CASS_JSONL: 'cass_jsonl',
  AGENTLYTICS_JSON: 'agentlytics_json',
  AGENTLYTICS_DB: 'agentlytics_db',
  UNKNOWN: 'unknown'
};

/**
 * Detect the source format of a file by examining extension and content.
 *
 * @param {string} filePath - Path to the file
 * @returns {string} One of SourceFormat values
 */
export function detectFormat(filePath) {
  const ext = filePath.split('.').pop().toLowerCase();

  // SQLite database — Agentlytics
  if (ext === 'db' || ext === 'sqlite' || ext === 'sqlite3') {
    return SourceFormat.AGENTLYTICS_DB;
  }

  // JSONL — could be Claude Code or CASS
  if (ext === 'jsonl') {
    return detectJsonlFormat(filePath);
  }

  // JSON — could be CASS or Agentlytics
  if (ext === 'json') {
    return detectJsonFormat(filePath);
  }

  // Try JSONL detection for unknown extensions
  return detectJsonlFormat(filePath);
}

/**
 * Detect JSONL format by examining first few lines
 */
function detectJsonlFormat(filePath) {
  let sample;
  try {
    // Read first 4KB to detect format
    const raw = readFileSync(filePath, 'utf-8');
    sample = raw.slice(0, 4096);
  } catch {
    return SourceFormat.UNKNOWN;
  }

  const firstLine = sample.split('\n').find(l => l.trim());
  if (!firstLine) return SourceFormat.UNKNOWN;

  try {
    const obj = JSON.parse(firstLine);

    // Claude Code JSONL: has message.role, uuid/parentUuid, type
    if (obj.message && obj.message.role && (obj.uuid || obj.parentUuid || obj.type)) {
      return SourceFormat.CLAUDE_CODE_JSONL;
    }

    // CASS conversation in JSONL: has agent_slug + messages array
    if (obj.agent_slug && obj.messages) {
      return SourceFormat.CASS_JSONL;
    }

    // If it has message.role but no uuid, could still be Claude Code variant
    if (obj.message && obj.message.role) {
      return SourceFormat.CLAUDE_CODE_JSONL;
    }

    return SourceFormat.UNKNOWN;
  } catch {
    return SourceFormat.UNKNOWN;
  }
}

/**
 * Detect JSON format by examining structure
 */
function detectJsonFormat(filePath) {
  let data;
  try {
    const raw = readFileSync(filePath, 'utf-8');
    data = JSON.parse(raw);
  } catch {
    return SourceFormat.UNKNOWN;
  }

  // CASS single conversation: has agent_slug + messages with idx/role
  if (data.agent_slug && data.messages) {
    return SourceFormat.CASS_JSON;
  }

  // CASS array of conversations
  if (Array.isArray(data) && data.length > 0 && data[0].agent_slug) {
    return SourceFormat.CASS_JSON;
  }

  // CASS search results — not directly parseable, return UNKNOWN
  // (parseCassJsonFile throws a helpful error if user tries anyway)
  if (data.hits && Array.isArray(data.hits)) {
    return SourceFormat.UNKNOWN;
  }

  // Agentlytics chat: has source + messages with seq/role
  if (data.source && data.messages && (data.id || data.name)) {
    return SourceFormat.AGENTLYTICS_JSON;
  }

  // Agentlytics array of chats
  if (Array.isArray(data) && data.length > 0 && data[0].source && data[0].messages) {
    return SourceFormat.AGENTLYTICS_JSON;
  }

  return SourceFormat.UNKNOWN;
}

/**
 * Parse any supported session file into NormalizedEvents.
 * Auto-detects format and routes to correct adapter.
 *
 * @param {string} filePath - Path to session file
 * @param {Object} [options] - Optional configuration
 * @param {string} [options.format] - Force specific format (skip auto-detect)
 * @param {string} [options.chatId] - Specific chat ID (for Agentlytics DB)
 * @param {boolean} [options.async] - Use async parser for Claude Code (default: true)
 * @returns {Promise<{ events: NormalizedEvent[], metadata: Object }>}
 */
export async function ingest(filePath, options = {}) {
  const format = options.format || detectFormat(filePath);

  switch (format) {
    case SourceFormat.CLAUDE_CODE_JSONL: {
      const useAsync = options.async !== false;
      const result = useAsync
        ? await parseSessionAsync(filePath)
        : parseSession(filePath);
      result.metadata.source = 'claude_code';
      return result;
    }

    case SourceFormat.CASS_JSON:
      return parseCassJsonFile(filePath);

    case SourceFormat.CASS_JSONL:
      return parseCassJsonlFile(filePath);

    case SourceFormat.AGENTLYTICS_JSON:
      return parseAgentlyticsJsonFile(filePath);

    case SourceFormat.AGENTLYTICS_DB:
      return parseAgentlyticsDb(filePath, options.chatId || null);

    default:
      throw new Error(
        `Unknown session format for: ${filePath}\n` +
        `Supported formats: Claude Code JSONL, CASS JSON/JSONL, Agentlytics JSON/SQLite\n` +
        `Use options.format to specify explicitly.`
      );
  }
}

/**
 * Parse any supported format synchronously (where possible).
 * Falls back to throwing for formats that require async (Agentlytics DB).
 *
 * @param {string} filePath - Path to session file
 * @param {Object} [options] - Optional configuration
 * @returns {{ events: NormalizedEvent[], metadata: Object }}
 */
export function ingestSync(filePath, options = {}) {
  const format = options.format || detectFormat(filePath);

  switch (format) {
    case SourceFormat.CLAUDE_CODE_JSONL: {
      const result = parseSession(filePath);
      return { ...result, metadata: { ...result.metadata, source: 'claude_code' } };
    }

    case SourceFormat.CASS_JSON:
      return parseCassJsonFile(filePath);

    case SourceFormat.CASS_JSONL:
      return parseCassJsonlFile(filePath);

    case SourceFormat.AGENTLYTICS_JSON:
      return parseAgentlyticsJsonFile(filePath);

    case SourceFormat.AGENTLYTICS_DB:
      throw new Error('Agentlytics SQLite requires async parsing. Use ingest() instead of ingestSync().');

    default:
      throw new Error(`Unknown session format for: ${filePath}`);
  }
}

// Re-export individual adapters for direct use
export { parseCassConversation, parseCassJsonFile, parseCassJsonlFile } from './cass.js';
export { parseAgentlyticsChat, parseAgentlyticsJsonFile, parseAgentlyticsDb } from './agentlytics.js';
