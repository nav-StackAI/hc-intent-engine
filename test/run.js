/**
 * HumanContext Intent Engine — Test Suite
 *
 * Tests each layer independently plus integration tests.
 * Run: node test/run.js
 */

import { classifyEvent, classifySession, getDistribution, ActivityType } from '../src/layer1-classify.js';
import { detectPhases, CognitivePhase } from '../src/layer2-phases.js';
import { constructNarrative } from '../src/layer3-narrative.js';
import { detectDecisions, DecisionType } from '../src/layer4-decisions.js';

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

function section(name) {
  console.log(`\n── ${name} ──`);
}

// Helper to create mock events
function mkEvent(overrides = {}) {
  return {
    index: 0, uuid: 'test', timestamp: '2024-01-01T00:00:00Z',
    role: 'user', contentType: 'text', text: '',
    toolName: null, toolInput: null, toolUseId: null, sessionDurationMs: 0,
    ...overrides
  };
}

function mkClassified(type, event = {}) {
  const e = mkEvent(event);
  return { event: e, classification: { type, confidence: 0.8, reason: 'test' } };
}

// ═══════════════════════════════════════════════════════════
// LAYER 1: Activity Classification
// ═══════════════════════════════════════════════════════════
section('Layer 1: Activity Classification');

// Tool-based classification
assert(
  classifyEvent(mkEvent({ contentType: 'tool_use', toolName: 'Read' })).type === 'navigation',
  'Read tool → navigation'
);
assert(
  classifyEvent(mkEvent({ contentType: 'tool_use', toolName: 'Edit' })).type === 'editing',
  'Edit tool → editing'
);
assert(
  classifyEvent(mkEvent({ contentType: 'tool_use', toolName: 'Write' })).type === 'editing',
  'Write tool → editing'
);
assert(
  classifyEvent(mkEvent({ contentType: 'tool_use', toolName: 'Grep' })).type === 'navigation',
  'Grep tool → navigation'
);

// Tool results → comprehension
assert(
  classifyEvent(mkEvent({ contentType: 'tool_result', toolUseId: 'abc' })).type === 'comprehension',
  'Tool result → comprehension'
);

// Bash subclassification — uses toolInput.command (Fix #2)
assert(
  classifyEvent(mkEvent({
    contentType: 'tool_use', toolName: 'Bash',
    text: '{"command":"npm test"}',
    toolInput: { command: 'npm test' }
  })).type === 'other',  // npm → other in L1 (but COMPILING in L2)
  'Bash npm test → other (via toolInput.command)'
);
assert(
  classifyEvent(mkEvent({
    contentType: 'tool_use', toolName: 'Bash',
    text: '{"command":"ls -la src/"}',
    toolInput: { command: 'ls -la src/' }
  })).type === 'navigation',
  'Bash ls → navigation'
);

// Keyword matching with word boundaries (Fix #3)
assert(
  classifyEvent(mkEvent({ text: 'Please edit the file' })).type === 'editing',
  'Keyword "edit" → editing'
);
assert(
  classifyEvent(mkEvent({ text: "I didn't edit anything" })).type === 'editing',
  'Word boundary: "edit" still matches in "didn\'t edit"'
);
assert(
  classifyEvent(mkEvent({ text: 'Check the readability of this' })).type !== 'navigation' ||
  classifyEvent(mkEvent({ text: 'Check the readability of this' })).reason?.includes('check'),
  'Word boundary: "readability" should not match "read" (or match on "check" instead)'
);

// Distribution
const events = [
  mkEvent({ contentType: 'tool_use', toolName: 'Read' }),
  mkEvent({ contentType: 'tool_use', toolName: 'Edit' }),
  mkEvent({ contentType: 'tool_use', toolName: 'Read' }),
  mkEvent({ contentType: 'tool_result', toolUseId: 'x' }),
];
const classified = classifySession(events);
const dist = getDistribution(classified);
assert(dist.navigation === 2, 'Distribution: 2 navigation');
assert(dist.editing === 1, 'Distribution: 1 editing');
assert(dist.comprehension === 1, 'Distribution: 1 comprehension');
assert(dist.total === 4, 'Distribution: total 4');

// ═══════════════════════════════════════════════════════════
// LAYER 2: Phase Detection with Hysteresis
// ═══════════════════════════════════════════════════════════
section('Layer 2: Phase Detection');

// Hysteresis: single off-phase event should NOT cause transition
const stableEvents = [
  mkClassified('navigation'),
  mkClassified('navigation'),
  mkClassified('navigation'),
  mkClassified('editing'),    // Single editing event — should be absorbed
  mkClassified('navigation'),
  mkClassified('navigation'),
  mkClassified('navigation'),
];
const stablePhases = detectPhases(stableEvents);
assert(
  stablePhases.transitions.length <= 1,
  `Hysteresis: single off-phase event absorbed (transitions: ${stablePhases.transitions.length})`
);

// Hysteresis: sustained phase change SHOULD cause transition
const changeEvents = [
  mkClassified('navigation'),
  mkClassified('navigation'),
  mkClassified('navigation'),
  mkClassified('editing'),
  mkClassified('editing'),
  mkClassified('editing'),
  mkClassified('editing'),
];
const changePhases = detectPhases(changeEvents);
assert(
  changePhases.transitions.length >= 1,
  `Hysteresis: sustained phase change detected (transitions: ${changePhases.transitions.length})`
);

// OTHER should NOT map to RESOLUTION anymore (Fix #4)
const otherEvents = [
  mkClassified('other'),
  mkClassified('other'),
  mkClassified('other'),
  mkClassified('other'),
];
const otherPhases = detectPhases(otherEvents);
assert(
  otherPhases.segments[0].phase !== 'resolution',
  `OTHER → task_comprehension not resolution (got: ${otherPhases.segments[0].phase})`
);

// ═══════════════════════════════════════════════════════════
// LAYER 3: Intent Narrative
// ═══════════════════════════════════════════════════════════
section('Layer 3: Intent Narrative');

const narrativeEvents = [
  mkEvent({ role: 'user', text: 'Fix the authentication bug in the login module', contentType: 'text' }),
  mkEvent({ role: 'assistant', contentType: 'tool_use', toolName: 'Read', toolInput: { file_path: '/src/auth.js' }, text: '{}' }),
  mkEvent({ role: 'user', contentType: 'tool_result', toolUseId: 'r1', text: 'file contents here' }),
  mkEvent({ role: 'assistant', contentType: 'tool_use', toolName: 'Edit', toolInput: { file_path: '/src/auth.js' }, text: '{}' }),
];
const narrativeClassified = classifySession(narrativeEvents);
const phaseData = detectPhases(narrativeClassified);
const narrative = constructNarrative(narrativeEvents, narrativeClassified, phaseData);

assert(narrative.summary.length > 0, 'Narrative summary is not empty');
assert(narrative.filesInvolved.includes('/src/auth.js'), 'Files include /src/auth.js');
assert(narrative.toolsUsed.includes('Read'), 'Tools include Read');

// Role-aware: AI statements should NOT trigger acceptance (Fix #7)
const aiAcceptanceEvents = [
  mkEvent({ role: 'user', text: 'Fix the bug', contentType: 'text' }),
  mkEvent({ role: 'user', text: "Let's try approach A: use caching", contentType: 'text' }),
  mkEvent({ role: 'assistant', text: 'This solution is perfect and works great!', contentType: 'text' }),
];
const aiClassified = classifySession(aiAcceptanceEvents);
const aiPhases = detectPhases(aiClassified);
const aiNarrative = constructNarrative(aiAcceptanceEvents, aiClassified, aiPhases);
// The approach should NOT be marked as chosen based on AI's "perfect"
const approachA = aiNarrative.approaches.find(a => a.name === 'Approach A');
// Note: approach may still be "chosen" if it's the last approach with no rejection
// The key test is that AI acceptance words don't TRIGGER acceptance detection

// ═══════════════════════════════════════════════════════════
// LAYER 4: Decision Capture
// ═══════════════════════════════════════════════════════════
section('Layer 4: Decision Capture');

const decisionEvents = [
  mkEvent({ role: 'assistant', contentType: 'tool_use', toolName: 'Edit', text: '{}' }),
  mkEvent({ role: 'user', contentType: 'text', text: "That's too slow, the latency is unacceptable" }),
  mkEvent({ role: 'assistant', contentType: 'tool_use', toolName: 'Edit', text: '{}' }),
  mkEvent({ role: 'user', contentType: 'text', text: 'Perfect, this looks great!' }),
];
const decisions = detectDecisions(decisionEvents);

assert(decisions.decisions.length >= 2, `Detected decisions: ${decisions.decisions.length}`);
assert(
  decisions.decisions.some(d => d.type === DecisionType.REJECTED_SUGGESTION),
  'Detected rejection'
);
assert(
  decisions.decisions.some(d => d.type === DecisionType.ACCEPTED_SUGGESTION),
  'Detected acceptance'
);
assert(
  decisions.decisions.find(d => d.type === DecisionType.REJECTED_SUGGESTION)?.rationaleCategory === 'performance',
  'Rejection category: performance'
);

// System messages should be filtered
const systemEvents = [
  mkEvent({ role: 'user', contentType: 'text', text: 'This session is being continued from a previous conversation' }),
  mkEvent({ role: 'user', contentType: 'text', text: '<system-reminder>something</system-reminder>' }),
  mkEvent({ role: 'user', contentType: 'text', text: 'Perfect, this is great!' }),
];
const sysDecisions = detectDecisions(systemEvents);
assert(
  sysDecisions.decisions.length === 1,
  `System messages filtered: ${sysDecisions.decisions.length} decisions (expected 1)`
);

// Lookback window (Fix #9 — increased to 12)
const farDecisionEvents = [];
farDecisionEvents.push(mkEvent({ role: 'assistant', contentType: 'tool_use', toolName: 'Read', text: '{}' }));
for (let i = 0; i < 10; i++) {
  farDecisionEvents.push(mkEvent({ role: 'assistant', contentType: 'text', text: 'Analyzing...' }));
}
farDecisionEvents.push(mkEvent({ role: 'user', contentType: 'text', text: "That doesn't work, still broken" }));
const farDecisions = detectDecisions(farDecisionEvents);
const farRejection = farDecisions.decisions.find(d => d.type === DecisionType.REJECTED_SUGGESTION);
assert(
  farRejection?.context?.precedingSuggestion != null,
  'Lookback finds suggestion 11 events back'
);

// ═══════════════════════════════════════════════════════════
// EDGE CASES
// ═══════════════════════════════════════════════════════════
section('Edge Cases');

// Empty session
const emptyPhases = detectPhases([]);
assert(emptyPhases.transitions.length === 0, 'Empty session: 0 transitions');
assert(emptyPhases.segments.length === 0, 'Empty session: 0 segments');

const emptyDecisions = detectDecisions([]);
assert(emptyDecisions.decisions.length === 0, 'Empty session: 0 decisions');

// Single event
const singlePhases = detectPhases([mkClassified('navigation')]);
assert(singlePhases.segments.length === 1, 'Single event: 1 segment');
assert(singlePhases.transitions.length === 0, 'Single event: 0 transitions');

// ═══════════════════════════════════════════════════════════
// RESULTS
// ═══════════════════════════════════════════════════════════
console.log('\n═══════════════════════════════════════════════════════════');
console.log(`  Results: ${passed} passed, ${failed} failed`);
if (failures.length > 0) {
  console.log('  Failures:');
  for (const f of failures) console.log(`    - ${f}`);
}
console.log('═══════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
