/**
 * HumanContext Intent Engine — Adapter Test Suite
 *
 * Tests CASS adapter, Agentlytics adapter, and unified ingestion.
 * Run: node test/adapters.test.js
 */

import { parseCassConversation, parseCassJsonFile, parseCassJsonlFile } from '../src/adapters/cass.js';
import { parseAgentlyticsChat, parseAgentlyticsJsonFile } from '../src/adapters/agentlytics.js';
import { detectFormat, ingestSync, SourceFormat } from '../src/adapters/index.js';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixtures = join(__dirname, 'fixtures');

let passed = 0;
let failed = 0;
const failures = [];

function assert(condition, name) {
  if (condition) {
    passed++;
  } else {
    failed++;
    failures.push(name);
    console.error(`  ✗ ${name}`);
  }
}

function assertEq(actual, expected, name) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    failures.push(`${name} (got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)})`);
    console.error(`  ✗ ${name} — got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
}

function section(name) {
  console.log(`\n── ${name} ──`);
}

// ═══════════════════════════════════════════════════════════
// CASS Adapter
// ═══════════════════════════════════════════════════════════
section('CASS: parseCassConversation');

// Basic parsing
const cassConv = {
  agent_slug: 'claude',
  workspace: '/home/user/project',
  title: 'Fix auth',
  started_at: 1700000000000,
  ended_at: 1700003600000,
  messages: [
    { idx: 0, role: 'User', content: 'Fix the login bug', created_at: 1700000000000, extra_json: null, snippets: [] },
    { idx: 1, role: 'Agent', content: 'Reading the file.', created_at: 1700000060000, extra_json: { tool_name: 'Read', input: { file_path: '/src/login.js' }, tool_use_id: 'tu_1' }, snippets: [] },
    { idx: 2, role: 'Tool', content: 'file contents', created_at: 1700000061000, extra_json: null, snippets: [{ file_path: '/src/login.js', start_line: 1, end_line: 10, language: 'js', snippet_text: 'const x = 1;' }] },
    { idx: 3, role: 'System', content: 'System prompt', created_at: 1700000000000, extra_json: null, snippets: [] },
  ]
};

const cassResult = parseCassConversation(cassConv);

assertEq(cassResult.events.length, 4, 'CASS: 4 events parsed');
assertEq(cassResult.metadata.source, 'cass', 'CASS: metadata.source = cass');
assertEq(cassResult.metadata.agent, 'claude', 'CASS: metadata.agent = claude');
assertEq(cassResult.metadata.title, 'Fix auth', 'CASS: metadata.title preserved');
assertEq(cassResult.metadata.workspace, '/home/user/project', 'CASS: metadata.workspace preserved');

// Role mapping
assertEq(cassResult.events[0].role, 'user', 'CASS: User → user');
assertEq(cassResult.events[1].role, 'assistant', 'CASS: Agent → assistant');
assertEq(cassResult.events[2].role, 'assistant', 'CASS: Tool → assistant');
assertEq(cassResult.events[3].role, 'assistant', 'CASS: System → assistant');

// Content type detection
assertEq(cassResult.events[0].contentType, 'text', 'CASS: User msg → text');
assertEq(cassResult.events[1].contentType, 'tool_use', 'CASS: Agent with tool_name → tool_use');
assertEq(cassResult.events[2].contentType, 'tool_result', 'CASS: Tool role → tool_result');

// Tool info extraction
assertEq(cassResult.events[1].toolName, 'Read', 'CASS: toolName extracted');
assert(cassResult.events[1].toolInput?.file_path === '/src/login.js', 'CASS: toolInput extracted');
assertEq(cassResult.events[1].toolUseId, 'tu_1', 'CASS: toolUseId extracted');

// Snippet appended to tool_result
assert(cassResult.events[2].text.includes('/src/login.js'), 'CASS: snippet file_path in tool_result text');
assert(cassResult.events[2].text.includes('const x = 1;'), 'CASS: snippet content in tool_result text');

// Timestamp handling
assert(cassResult.events[0].timestamp !== null, 'CASS: timestamp parsed (ms)');
assert(cassResult.events[0].timestamp.includes('2023-11-14'), 'CASS: timestamp correct date');

// Session duration tracking
assertEq(cassResult.events[0].sessionDurationMs, 0, 'CASS: first event duration = 0');
assert(cassResult.events[1].sessionDurationMs > 0, 'CASS: later events have duration > 0');

// UUID generation
assert(cassResult.events[0].uuid.startsWith('cass_claude_'), 'CASS: uuid has prefix cass_{agent}');

// Empty conversation
const emptyResult = parseCassConversation(null);
assertEq(emptyResult.events.length, 0, 'CASS: null conversation → 0 events');
const emptyResult2 = parseCassConversation({ messages: null });
assertEq(emptyResult2.events.length, 0, 'CASS: null messages → 0 events');

// ───────────────────────────────────────────────────────────
section('CASS: parseCassJsonFile');

const cassJsonResult = parseCassJsonFile(join(fixtures, 'cass-single.json'));
assertEq(cassJsonResult.events.length, 5, 'CASS JSON: 5 events from fixture');
assertEq(cassJsonResult.metadata.agent, 'claude', 'CASS JSON: agent = claude');
assert(cassJsonResult.events[0].text.includes('Fix the authentication bug'), 'CASS JSON: first user message preserved');

// ───────────────────────────────────────────────────────────
section('CASS: parseCassJsonlFile');

const cassJsonlResult = parseCassJsonlFile(join(fixtures, 'cass-multi.jsonl'));
assertEq(cassJsonlResult.events.length, 4, 'CASS JSONL: 4 events from 2 conversations');
assertEq(cassJsonlResult.metadata.conversationCount, 2, 'CASS JSONL: 2 conversations');
assert(cassJsonlResult.metadata.agent.includes('cursor'), 'CASS JSONL: agents include cursor');
assert(cassJsonlResult.metadata.agent.includes('copilot'), 'CASS JSONL: agents include copilot');

// Timestamp with seconds (not ms) — CASS uses i64, could be seconds
const cassConvSeconds = {
  agent_slug: 'cursor',
  started_at: 1700000000,  // seconds, not ms
  ended_at: 1700003600,
  messages: [
    { idx: 0, role: 'User', content: 'Hello', created_at: 1700000000 }
  ]
};
const secResult = parseCassConversation(cassConvSeconds);
assert(secResult.events[0].timestamp !== null, 'CASS: seconds timestamp auto-detected');
assert(secResult.events[0].timestamp.includes('2023-11-14'), 'CASS: seconds timestamp correct date');

// ═══════════════════════════════════════════════════════════
// Agentlytics Adapter
// ═══════════════════════════════════════════════════════════
section('Agentlytics: parseAgentlyticsChat');

const aglChat = {
  id: 'chat_001',
  source: 'windsurf',
  name: 'Debug API',
  mode: 'agent',
  folder: '/home/user/api',
  createdAt: 1700000000000,
  lastUpdatedAt: 1700003600000,
  messages: [
    { id: 'm1', seq: 0, role: 'user', content: 'The API is broken' },
    { id: 'm2', seq: 1, role: 'assistant', content: 'Let me check.' },
    { id: 'm3', seq: 2, role: 'tool', content: 'route handler code' },
    { id: 'm4', seq: 3, role: 'ai', content: 'Found the issue.' },
    { id: 'm5', seq: 4, role: 'bot', content: 'Fixed.' },
    { id: 'm6', seq: 5, role: 'human', content: 'Thanks!' },
  ]
};

const aglResult = parseAgentlyticsChat(aglChat);

assertEq(aglResult.events.length, 6, 'AGL: 6 events parsed');
assertEq(aglResult.metadata.source, 'agentlytics', 'AGL: metadata.source = agentlytics');
assertEq(aglResult.metadata.editor, 'windsurf', 'AGL: metadata.editor = windsurf');
assertEq(aglResult.metadata.title, 'Debug API', 'AGL: metadata.title preserved');
assertEq(aglResult.metadata.workspace, '/home/user/api', 'AGL: metadata.workspace preserved');

// Role mapping
assertEq(aglResult.events[0].role, 'user', 'AGL: user → user');
assertEq(aglResult.events[1].role, 'assistant', 'AGL: assistant → assistant');
assertEq(aglResult.events[2].role, 'assistant', 'AGL: tool → assistant');
assertEq(aglResult.events[3].role, 'assistant', 'AGL: ai → assistant');
assertEq(aglResult.events[4].role, 'assistant', 'AGL: bot → assistant');
assertEq(aglResult.events[5].role, 'user', 'AGL: human → user');

// Content type for tool role
assertEq(aglResult.events[2].contentType, 'tool_result', 'AGL: tool role → tool_result');

// Timestamps estimated from position ratio
assert(aglResult.events[0].timestamp !== null, 'AGL: timestamp estimated');
assert(aglResult.events[0].sessionDurationMs === 0, 'AGL: first event duration = 0');
assert(aglResult.events[5].sessionDurationMs > 0, 'AGL: last event duration > 0');

// UUID generation
assert(aglResult.events[0].uuid.startsWith('agl_chat_001'), 'AGL: uuid has prefix agl_{chatId}');

// Tool call correlation
const aglChatWithTc = {
  id: 'chat_002',
  source: 'cursor',
  name: 'Build feature',
  createdAt: 1700000000000,
  lastUpdatedAt: 1700001000000,
  messages: [
    { id: 'm1', seq: 0, role: 'user', content: 'Add a search feature' },
    { id: 'm2', seq: 1, role: 'assistant', content: 'I will use Edit to modify the file.' },
  ]
};
const toolCalls = [
  { id: 'tc1', chat_id: 'chat_002', tool_name: 'Edit', args_json: '{"file":"/src/search.js"}', timestamp: 1700000500000 }
];
const tcResult = parseAgentlyticsChat(aglChatWithTc, toolCalls);
// The tool call matches because the message content contains 'Edit'
assert(tcResult.events.some(e => e.toolName === 'Edit'), 'AGL: tool call correlated to message');

// Empty chat
const emptyAgl = parseAgentlyticsChat(null);
assertEq(emptyAgl.events.length, 0, 'AGL: null chat → 0 events');

// ───────────────────────────────────────────────────────────
section('Agentlytics: parseAgentlyticsJsonFile');

const aglJsonResult = parseAgentlyticsJsonFile(join(fixtures, 'agentlytics-single.json'));
assertEq(aglJsonResult.events.length, 4, 'AGL JSON single: 4 events');
assertEq(aglJsonResult.metadata.editor, 'windsurf', 'AGL JSON single: editor = windsurf');

const aglMultiResult = parseAgentlyticsJsonFile(join(fixtures, 'agentlytics-multi.json'));
assertEq(aglMultiResult.events.length, 4, 'AGL JSON multi: 4 events from 2 chats');
assert(aglMultiResult.metadata.editor.includes('cursor'), 'AGL JSON multi: editors include cursor');
assert(aglMultiResult.metadata.editor.includes('windsurf'), 'AGL JSON multi: editors include windsurf');
assertEq(aglMultiResult.metadata.chatCount, 2, 'AGL JSON multi: chatCount = 2');

// ═══════════════════════════════════════════════════════════
// Unified Ingestion — Format Detection
// ═══════════════════════════════════════════════════════════
section('Unified: detectFormat');

assertEq(detectFormat('session.db'), SourceFormat.AGENTLYTICS_DB, 'Detect: .db → AGENTLYTICS_DB');
assertEq(detectFormat('cache.sqlite'), SourceFormat.AGENTLYTICS_DB, 'Detect: .sqlite → AGENTLYTICS_DB');
assertEq(detectFormat('cache.sqlite3'), SourceFormat.AGENTLYTICS_DB, 'Detect: .sqlite3 → AGENTLYTICS_DB');

// CASS JSON detection
assertEq(detectFormat(join(fixtures, 'cass-single.json')), SourceFormat.CASS_JSON, 'Detect: CASS JSON → CASS_JSON');

// Agentlytics JSON detection
assertEq(detectFormat(join(fixtures, 'agentlytics-single.json')), SourceFormat.AGENTLYTICS_JSON, 'Detect: Agentlytics JSON → AGENTLYTICS_JSON');
assertEq(detectFormat(join(fixtures, 'agentlytics-multi.json')), SourceFormat.AGENTLYTICS_JSON, 'Detect: Agentlytics multi JSON → AGENTLYTICS_JSON');

// CASS JSONL detection
assertEq(detectFormat(join(fixtures, 'cass-multi.jsonl')), SourceFormat.CASS_JSONL, 'Detect: CASS JSONL → CASS_JSONL');

// ───────────────────────────────────────────────────────────
section('Unified: ingestSync');

// CASS JSON via ingestSync
const ingestCass = ingestSync(join(fixtures, 'cass-single.json'));
assertEq(ingestCass.events.length, 5, 'ingestSync CASS: 5 events');
assertEq(ingestCass.metadata.source, 'cass', 'ingestSync CASS: source = cass');

// Agentlytics JSON via ingestSync
const ingestAgl = ingestSync(join(fixtures, 'agentlytics-single.json'));
assertEq(ingestAgl.events.length, 4, 'ingestSync AGL: 4 events');
assertEq(ingestAgl.metadata.source, 'agentlytics', 'ingestSync AGL: source = agentlytics');

// CASS JSONL via ingestSync
const ingestCassJsonl = ingestSync(join(fixtures, 'cass-multi.jsonl'));
assertEq(ingestCassJsonl.events.length, 4, 'ingestSync CASS JSONL: 4 events');

// Force format override
const forcedResult = ingestSync(join(fixtures, 'cass-single.json'), { format: SourceFormat.CASS_JSON });
assertEq(forcedResult.events.length, 5, 'ingestSync forced format: 5 events');

// Unknown format should throw
let unknownThrew = false;
try {
  ingestSync('/nonexistent/file.xyz');
} catch {
  unknownThrew = true;
}
assert(unknownThrew, 'ingestSync: unknown format throws');

// ═══════════════════════════════════════════════════════════
// NormalizedEvent shape validation
// ═══════════════════════════════════════════════════════════
section('NormalizedEvent shape');

const requiredFields = ['index', 'uuid', 'timestamp', 'role', 'contentType', 'text', 'toolName', 'toolInput', 'toolUseId', 'sessionDurationMs'];

// Check CASS events have all fields
const cassEvt = cassResult.events[0];
for (const field of requiredFields) {
  assert(field in cassEvt, `CASS event has field: ${field}`);
}

// Check Agentlytics events have all fields
const aglEvt = aglResult.events[0];
for (const field of requiredFields) {
  assert(field in aglEvt, `AGL event has field: ${field}`);
}

// Index is sequential
const indices = cassResult.events.map(e => e.index);
assertEq(JSON.stringify(indices), JSON.stringify([0, 1, 2, 3]), 'CASS: indices are sequential');

// ═══════════════════════════════════════════════════════════
// Edge cases
// ═══════════════════════════════════════════════════════════
section('Edge Cases');

// CASS: generic tool_calls in extra_json
const genericToolConv = {
  agent_slug: 'copilot',
  started_at: 1700000000000,
  messages: [{
    idx: 0, role: 'Agent', content: 'Calling API',
    extra_json: { tool_calls: [{ name: 'search', arguments: '{"q":"test"}', id: 'tc_99' }] }
  }]
};
const genericResult = parseCassConversation(genericToolConv);
assertEq(genericResult.events[0].toolName, 'search', 'CASS: generic tool_calls extraction');
assertEq(genericResult.events[0].toolUseId, 'tc_99', 'CASS: generic tool_calls id');

// CASS: malformed extra_json (string tool input)
const stringInputConv = {
  agent_slug: 'cursor',
  started_at: 1700000000000,
  messages: [{
    idx: 0, role: 'Agent', content: 'Running',
    extra_json: { tool_name: 'Bash', input: 'npm test' }
  }]
};
const strResult = parseCassConversation(stringInputConv);
assertEq(strResult.events[0].toolName, 'Bash', 'CASS: string toolInput accepted');

// Agentlytics: unmatched tool calls become extra events
const unmatched = parseAgentlyticsChat(
  { id: 'c1', source: 'vscode', createdAt: 1700000000000, lastUpdatedAt: 1700001000000,
    messages: [{ id: 'm1', seq: 0, role: 'user', content: 'hello' }] },
  [{ id: 'tc1', tool_name: 'Grep', args_json: '{"pattern":"test"}' }]
);
assert(unmatched.events.length > 1, 'AGL: unmatched tool call added as extra event');
assert(unmatched.events.some(e => e.toolName === 'Grep'), 'AGL: unmatched tool call has correct toolName');

// Very long content is truncated
const longConv = {
  agent_slug: 'claude',
  messages: [{ idx: 0, role: 'Agent', content: 'x'.repeat(60000) }]
};
const longResult = parseCassConversation(longConv);
assert(longResult.events[0].text.length <= 50000, 'CASS: long content truncated to 50K');

// ═══════════════════════════════════════════════════════════
// RESULTS
// ═══════════════════════════════════════════════════════════
console.log('\n═══════════════════════════════════════════════════════════');
console.log(`  Adapter Tests: ${passed} passed, ${failed} failed`);
if (failures.length > 0) {
  console.log('  Failures:');
  for (const f of failures) console.log(`    - ${f}`);
}
console.log('═══════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
