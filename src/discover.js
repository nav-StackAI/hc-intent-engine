/**
 * Session Auto-Discovery
 *
 * Finds AI coding sessions on disk from:
 * - Claude Code: ~/.claude/projects/
 * - Cursor: ~/.cursor/
 * - CASS: ~/.cass/
 * - Agentlytics: various paths
 *
 * @module discover
 */

import { readdirSync, statSync, existsSync, readFileSync } from 'fs';
import { join, basename, resolve } from 'path';
import { homedir } from 'os';
import { detectFormat, SourceFormat } from './adapters/index.js';

/**
 * Known session directories by tool.
 * Each entry: { tool, pathFn() → absolute path, glob pattern }
 */
const SESSION_SOURCES = [
  {
    tool: 'claude_code',
    label: 'Claude Code',
    getPath: () => join(homedir(), '.claude', 'projects'),
    recursive: true,
    extensions: ['.jsonl']
  },
  {
    tool: 'cass',
    label: 'CASS',
    getPath: () => join(homedir(), '.cass', 'conversations'),
    recursive: true,
    extensions: ['.json', '.jsonl']
  },
  {
    tool: 'agentlytics',
    label: 'Agentlytics',
    getPath: () => {
      const platform = process.platform;
      if (platform === 'darwin') return join(homedir(), '.agentlytics');
      if (platform === 'win32') return join(homedir(), 'AppData', 'Roaming', 'agentlytics');
      return join(homedir(), '.agentlytics');
    },
    recursive: true,
    extensions: ['.json']
  },
  {
    tool: 'cursor',
    label: 'Cursor',
    getPath: () => {
      const platform = process.platform;
      if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Cursor', 'User', 'workspaceStorage');
      if (platform === 'win32') return join(homedir(), 'AppData', 'Roaming', 'Cursor', 'User', 'workspaceStorage');
      return join(homedir(), '.config', 'Cursor', 'User', 'workspaceStorage');
    },
    recursive: true,
    extensions: ['.json']
  }
];

/**
 * Discover all session files on disk.
 *
 * @param {Object} [options]
 * @param {string[]} [options.tools] - Filter to specific tools (e.g., ['claude_code'])
 * @param {number} [options.maxAge] - Max age in ms (default: 30 days)
 * @param {number} [options.limit] - Max files to return (default: 50)
 * @param {string[]} [options.additionalPaths] - Extra directories to scan
 * @returns {Array<{path: string, tool: string, size: number, modified: Date, format: string}>}
 */
export function discoverSessions(options = {}) {
  const {
    tools,
    maxAge = 30 * 24 * 60 * 60 * 1000, // 30 days
    limit = 50,
    additionalPaths = []
  } = options;

  const sessions = [];
  const cutoff = Date.now() - maxAge;

  // Scan known sources
  for (const source of SESSION_SOURCES) {
    if (tools && !tools.includes(source.tool)) continue;

    try {
      const basePath = source.getPath();
      if (!existsSync(basePath)) continue;

      const files = walkDir(basePath, source.extensions, 3); // max 3 levels deep
      for (const filePath of files) {
        try {
          const stat = statSync(filePath);
          if (stat.mtimeMs < cutoff) continue;
          if (stat.size < 100) continue; // skip tiny files

          // Quick format check
          const format = detectFormat(filePath);
          if (format === SourceFormat.UNKNOWN) continue;

          sessions.push({
            path: filePath,
            tool: source.tool,
            label: source.label,
            size: stat.size,
            modified: stat.mtime,
            format: format
          });
        } catch {
          // Skip files we can't stat
        }
      }
    } catch {
      // Source dir doesn't exist or not readable
    }
  }

  // Scan additional paths
  for (const dirPath of additionalPaths) {
    try {
      const resolved = resolve(dirPath);
      if (!existsSync(resolved)) continue;

      const files = walkDir(resolved, ['.jsonl', '.json', '.sqlite', '.db'], 2);
      for (const filePath of files) {
        try {
          const stat = statSync(filePath);
          if (stat.mtimeMs < cutoff) continue;
          if (stat.size < 100) continue;

          const format = detectFormat(filePath);
          if (format === SourceFormat.UNKNOWN) continue;

          sessions.push({
            path: filePath,
            tool: 'custom',
            label: basename(dirPath),
            size: stat.size,
            modified: stat.mtime,
            format: format
          });
        } catch {
          // skip
        }
      }
    } catch {
      // skip
    }
  }

  // Sort by modified time (newest first), limit
  sessions.sort((a, b) => b.modified - a.modified);
  return sessions.slice(0, limit);
}

/**
 * Get the most recent session file for each tool.
 *
 * @param {Object} [options] - Same as discoverSessions
 * @returns {Array<{path: string, tool: string, size: number, modified: Date, format: string}>}
 */
export function getLatestSessions(options = {}) {
  const all = discoverSessions({ ...options, limit: 500 });
  const byTool = new Map();

  for (const session of all) {
    if (!byTool.has(session.tool) || session.modified > byTool.get(session.tool).modified) {
      byTool.set(session.tool, session);
    }
  }

  return Array.from(byTool.values());
}

/**
 * Walk a directory recursively, collecting files matching extensions.
 *
 * @param {string} dir - Directory to walk
 * @param {string[]} extensions - File extensions to match
 * @param {number} maxDepth - Maximum recursion depth
 * @returns {string[]}
 */
function walkDir(dir, extensions, maxDepth, currentDepth = 0) {
  if (currentDepth >= maxDepth) return [];

  const results = [];
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      // Skip hidden dirs (except .claude, .cass)
      if (entry.isDirectory() && entry.name.startsWith('.') &&
          !['claude', '.cass'].some(k => entry.name.includes(k))) {
        continue;
      }

      const fullPath = join(dir, entry.name);

      if (entry.isDirectory()) {
        results.push(...walkDir(fullPath, extensions, maxDepth, currentDepth + 1));
      } else if (entry.isFile()) {
        const ext = entry.name.substring(entry.name.lastIndexOf('.'));
        if (extensions.includes(ext)) {
          results.push(fullPath);
        }
      }
    }
  } catch {
    // Permission denied or other fs error
  }
  return results;
}

/**
 * Format file size for human display.
 */
export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}
