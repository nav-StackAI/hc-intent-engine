#!/usr/bin/env node

/**
 * HumanContext Intent Engine — MCP Server
 *
 * Exposes human-intent extraction as MCP tools for any AI coding assistant.
 * Add to Claude Code, Cursor, Windsurf, or any MCP-compatible tool.
 *
 * Setup (claude_desktop_config.json or .mcp.json):
 *   {
 *     "mcpServers": {
 *       "hc-intent": {
 *         "command": "npx",
 *         "args": ["-y", "@humancontext/intent-engine", "mcp"]
 *       }
 *     }
 *   }
 *
 * Or run directly:
 *   npx @humancontext/intent-engine mcp
 *   hc-intent-mcp
 *
 * Tools exposed:
 *   - analyze_session: Run full 4-layer intent analysis on a session file
 *   - get_context: "Where did I leave off?" — analyzes the most recent session
 *   - list_sessions: Discover AI coding sessions on this machine
 *
 * @module mcp-server
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from '@modelcontextprotocol/sdk/types.js';

import { existsSync } from 'fs';
import { isAbsolute, resolve, normalize } from 'path';
import { homedir } from 'os';
import { analyzeSession, analyzeSessionAsync } from './index.js';
import { discoverSessions, getLatestSessions, formatSize } from './discover.js';

/**
 * Validate a file path for safety.
 * Rejects relative paths, non-existent files, and paths outside user home.
 */
function validateFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return { valid: false, error: 'file_path is required and must be a string' };
  }
  if (!isAbsolute(filePath)) {
    return { valid: false, error: 'file_path must be an absolute path' };
  }
  // Normalize to resolve .. and . segments
  const normalized = normalize(filePath);
  const home = homedir();
  if (!normalized.startsWith(home) && !normalized.startsWith('/tmp')) {
    return { valid: false, error: 'file_path must be under your home directory' };
  }
  if (!existsSync(normalized)) {
    return { valid: false, error: `File not found: ${normalized}` };
  }
  return { valid: true, path: normalized };
}

const server = new Server(
  {
    name: 'hc-intent-engine',
    version: '0.1.0'
  },
  {
    capabilities: {
      tools: {}
    }
  }
);

// ─── Tool Definitions ───

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'analyze_session',
      description:
        'Run full 4-layer human-intent analysis on an AI coding session file. ' +
        'Accepts Claude Code JSONL, CASS JSON/JSONL, or Agentlytics JSON/SQLite. ' +
        'Returns: activity classification, cognitive phases, intent narrative, and decision capture. ' +
        'Use this when you want to understand what a developer was doing and why.',
      inputSchema: {
        type: 'object',
        properties: {
          file_path: {
            type: 'string',
            description: 'Absolute path to the session file to analyze'
          },
          layer: {
            type: 'number',
            description: 'Optional: return only a specific layer (1=classification, 2=phases, 3=narrative, 4=decisions)',
            enum: [1, 2, 3, 4]
          },
          summary_only: {
            type: 'boolean',
            description: 'If true, return only the one-line summary from Layer 3'
          }
        },
        required: ['file_path']
      }
    },
    {
      name: 'get_context',
      description:
        'Get context about where you left off. Auto-discovers the most recent AI coding session ' +
        'on this machine and runs intent analysis on it. Returns a human-readable summary of ' +
        'what you were doing, what approach you took, what decisions were made, and where things stand. ' +
        'Use this at the start of a new session to restore context.',
      inputSchema: {
        type: 'object',
        properties: {
          tool: {
            type: 'string',
            description: 'Optional: filter to a specific tool (claude_code, cursor, cass)',
            enum: ['claude_code', 'cursor', 'cass']
          },
          session_path: {
            type: 'string',
            description: 'Optional: path to a specific session directory to search in'
          }
        }
      }
    },
    {
      name: 'list_sessions',
      description:
        'Discover AI coding sessions on this machine. Scans known locations for Claude Code, ' +
        'Cursor, CASS, and Agentlytics session files. Returns a list of sessions sorted by ' +
        'recency with file paths, sizes, and tools.',
      inputSchema: {
        type: 'object',
        properties: {
          tool: {
            type: 'string',
            description: 'Optional: filter to a specific tool',
            enum: ['claude_code', 'cursor', 'cass']
          },
          max_age_days: {
            type: 'number',
            description: 'Optional: max age in days (default: 30)'
          },
          limit: {
            type: 'number',
            description: 'Optional: max results to return (default: 20)'
          }
        }
      }
    }
  ]
}));

// ─── Tool Handlers ───

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'analyze_session':
        return await handleAnalyzeSession(args || {});
      case 'get_context':
        return await handleGetContext(args || {});
      case 'list_sessions':
        return handleListSessions(args || {});
      default:
        return errorResult(`Unknown tool: ${name}`);
    }
  } catch (err) {
    return errorResult(`Error in ${name}: ${err.message}`);
  }
});

// ─── Handlers ───

async function handleAnalyzeSession(args) {
  const { file_path, layer, summary_only } = args || {};

  // P0 security: validate path before passing to analysis engine
  const pathCheck = validateFilePath(file_path);
  if (!pathCheck.valid) {
    return errorResult(pathCheck.error);
  }

  // Use async version (supports SQLite)
  let result;
  try {
    result = await analyzeSessionAsync(pathCheck.path);
  } catch {
    // Fall back to sync (no SQLite dep)
    result = analyzeSession(pathCheck.path);
  }

  if (result.metadata?.error) {
    return errorResult(`Analysis failed: ${result.metadata.error}`);
  }

  // Summary-only mode
  if (summary_only) {
    return textResult(
      `**Session Summary**\n\n${result.layer3?.summary || 'No summary available'}\n\n` +
      `Events: ${result.metadata.eventCount} | ` +
      `Duration: ${formatDuration(result.metadata.durationMs)} | ` +
      `Analyzed in: ${result.metadata.processingMs}ms`
    );
  }

  // Single layer mode
  if (layer) {
    const layerData = result[`layer${layer}`];
    if (!layerData) {
      return errorResult(`Layer ${layer} returned no data`);
    }
    return textResult(formatLayer(layer, layerData, result.metadata));
  }

  // Full analysis
  return textResult(formatFullResult(result));
}

async function handleGetContext(args) {
  const { tool, session_path } = args || {};

  const options = {};
  if (tool) options.tools = [tool];
  if (session_path) {
    // Validate session_path is under home directory
    const normalized = normalize(resolve(session_path));
    const home = homedir();
    if (normalized.startsWith(home) || normalized.startsWith('/tmp')) {
      options.additionalPaths = [normalized];
    }
    // Silently ignore unsafe paths — discovery still runs on default locations
  }

  const latest = getLatestSessions(options);

  if (latest.length === 0) {
    return textResult(
      '**No recent sessions found.**\n\n' +
      'I searched for AI coding sessions from Claude Code, Cursor, and CASS but didn\'t find any. ' +
      'This could mean:\n' +
      '- No sessions in the last 30 days\n' +
      '- Session files are in a non-standard location\n\n' +
      'Try providing a specific path with the `session_path` parameter.'
    );
  }

  // Analyze the most recent session
  const newest = latest[0];
  let result;
  try {
    result = await analyzeSessionAsync(newest.path);
  } catch {
    result = analyzeSession(newest.path);
  }

  if (result.metadata?.error) {
    return textResult(
      `**Found session but analysis failed**\n\n` +
      `File: ${newest.path}\n` +
      `Tool: ${newest.label}\n` +
      `Error: ${result.metadata.error}`
    );
  }

  const contextBlock = [
    `**Where You Left Off** (${newest.label})`,
    '',
    `📁 Session: \`${newest.path}\``,
    `📅 Last modified: ${newest.modified.toLocaleString()}`,
    `📊 ${result.metadata.eventCount} events over ${formatDuration(result.metadata.durationMs)}`,
    '',
    '---',
    '',
    `**Summary:** ${result.layer3?.summary || 'No summary available'}`,
    ''
  ];

  // Add narrative if available
  if (result.layer3?.narrative) {
    contextBlock.push('**What happened:**', '', result.layer3.narrative, '');
  }

  // Add approaches
  if (result.layer3?.approaches?.length > 0) {
    contextBlock.push('**Approaches tried:**', '');
    for (const a of result.layer3.approaches) {
      const status = a.rejected ? `❌ REJECTED (${a.rejectionReason || 'unknown reason'})` :
                     a.chosen ? '✅ CHOSEN' : '🔍 explored';
      contextBlock.push(`- ${a.name || 'unnamed'}: ${a.description || ''} → ${status}`);
    }
    contextBlock.push('');
  }

  // Add key decisions
  if (result.layer4?.decisions?.length > 0) {
    contextBlock.push('**Key decisions:**', '');
    for (const d of result.layer4.decisions.slice(0, 5)) {
      const icon = d.type === 'rejected_suggestion' ? '✗' : '✓';
      contextBlock.push(`- ${icon} [${d.rationaleCategory}] ${d.rationale || 'N/A'}`);
    }
    contextBlock.push('');
  }

  // Add files involved
  if (result.layer3?.filesInvolved?.length > 0) {
    contextBlock.push(`**Files touched:** ${result.layer3.filesInvolved.slice(0, 10).join(', ')}`, '');
  }

  // Activity breakdown
  if (result.layer1?.distribution) {
    const d = result.layer1.distribution;
    const total = d.total || 1;
    contextBlock.push(
      `**Activity:** navigation ${pct(d.navigation, total)} | editing ${pct(d.editing, total)} | comprehension ${pct(d.comprehension, total)}`,
      ''
    );
  }

  // Other recent sessions
  if (latest.length > 1) {
    contextBlock.push('---', '', '**Other recent sessions:**', '');
    for (const s of latest.slice(1)) {
      contextBlock.push(`- ${s.label}: \`${s.path}\` (${formatSize(s.size)}, ${s.modified.toLocaleDateString()})`);
    }
  }

  return textResult(contextBlock.join('\n'));
}

function handleListSessions(args) {
  const { tool, max_age_days, limit } = args || {};

  const options = {
    limit: limit || 20,
    maxAge: (max_age_days || 30) * 24 * 60 * 60 * 1000
  };
  if (tool) options.tools = [tool];

  const sessions = discoverSessions(options);

  if (sessions.length === 0) {
    return textResult(
      '**No sessions found.**\n\n' +
      'Searched: ~/.claude/projects, ~/.cass/conversations, Cursor workspace storage\n' +
      `Filter: ${tool || 'all tools'}, last ${max_age_days || 30} days`
    );
  }

  const lines = [
    `**Found ${sessions.length} session${sessions.length === 1 ? '' : 's'}:**`,
    ''
  ];

  for (const s of sessions) {
    const age = timeSince(s.modified);
    lines.push(`- **${s.label}** | ${formatSize(s.size)} | ${age} ago`);
    lines.push(`  \`${s.path}\``);
  }

  return textResult(lines.join('\n'));
}

// ─── Formatters ───

function formatFullResult(result) {
  const m = result.metadata;
  const lines = [
    '# HumanContext Intent Analysis',
    '',
    `**Session:** ${m.sessionId || 'unknown'}`,
    `**Events:** ${m.eventCount} | **Duration:** ${formatDuration(m.durationMs)} | **Analyzed in:** ${m.processingMs}ms`,
    ''
  ];

  if (result.layer3?.summary) {
    lines.push(`**Summary:** ${result.layer3.summary}`, '');
  }

  lines.push(formatLayer(1, result.layer1, m));
  lines.push(formatLayer(2, result.layer2, m));
  lines.push(formatLayer(3, result.layer3, m));
  lines.push(formatLayer(4, result.layer4, m));

  return lines.join('\n');
}

function formatLayer(num, data, metadata) {
  if (!data) return '';

  switch (num) {
    case 1: {
      const d = data.distribution;
      const total = d.total || 1;
      return [
        '## Layer 1: Activity Classification',
        '',
        `Navigation: ${d.navigation} (${pct(d.navigation, total)}) | ` +
        `Editing: ${d.editing} (${pct(d.editing, total)}) | ` +
        `Comprehension: ${d.comprehension} (${pct(d.comprehension, total)}) | ` +
        `Other: ${d.other} (${pct(d.other, total)})`,
        `Average confidence: ${(data.averageConfidence * 100).toFixed(1)}%`,
        ''
      ].join('\n');
    }
    case 2: {
      const lines = [
        '## Layer 2: Cognitive Phases',
        '',
        `${data.transitions} transitions | ${data.segments} segments | ${data.iterationCycles} iteration cycles`,
        `Dominant phase: ${data.dominantPhase || 'N/A'}`,
      ];
      if (data.segmentDetails?.length > 0) {
        lines.push('', 'Top segments:');
        for (const seg of data.segmentDetails.slice(0, 6)) {
          lines.push(`- ${seg.label} (${seg.eventCount} events, ${formatDuration(seg.durationMs)})`);
        }
      }
      lines.push('');
      return lines.join('\n');
    }
    case 3: {
      const lines = [
        '## Layer 3: Intent Narrative',
        '',
        `**Summary:** ${data.summary || 'N/A'}`,
        ''
      ];
      if (data.narrative) {
        lines.push(data.narrative, '');
      }
      if (data.approaches?.length > 0) {
        lines.push(`**Approaches (${data.approachCount}):**`);
        for (const a of data.approaches) {
          const status = a.rejected ? `REJECTED (${a.rejectionReason})` : a.chosen ? 'CHOSEN' : 'explored';
          lines.push(`- ${a.name}: ${a.description || ''} → ${status}`);
        }
        lines.push('');
      }
      if (data.filesInvolved?.length > 0) {
        lines.push(`**Files:** ${data.filesInvolved.join(', ')}`, '');
      }
      return lines.join('\n');
    }
    case 4: {
      const lines = [
        '## Layer 4: Decision Capture',
        '',
        `${data.totalDecisions} decisions | ${data.rejected} rejected | ${data.accepted} accepted | ` +
        `${(data.averageConfidence * 100).toFixed(1)}% avg confidence`,
      ];
      if (data.topRejectionReason) {
        lines.push(`Top rejection reason: ${data.topRejectionReason}`);
      }
      if (data.decisions?.length > 0) {
        lines.push('', 'Key decisions:');
        for (const d of data.decisions.slice(0, 8)) {
          const icon = d.type === 'rejected_suggestion' ? '✗' : '✓';
          lines.push(`- ${icon} [${d.rationaleCategory}] ${d.rationale || 'N/A'} (${(d.confidence * 100).toFixed(0)}%)`);
        }
      }
      lines.push('');
      return lines.join('\n');
    }
    default:
      return '';
  }
}

function textResult(text) {
  return { content: [{ type: 'text', text }] };
}

function errorResult(message) {
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

function formatDuration(ms) {
  if (!ms || ms === 0) return '0s';
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  if (m < 60) return `${m}m ${rem}s`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}h ${remM}m`;
}

function pct(n, total) {
  return `${Math.round((n / total) * 100)}%`;
}

function timeSince(date) {
  const ms = Date.now() - date.getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}

// ─── Start ───

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('MCP Server error:', err);
  process.exit(1);
});
