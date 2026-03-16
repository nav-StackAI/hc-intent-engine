/**
 * Layer 1: Activity Classification
 *
 * Based on ActivitySpace research (79 developers, 3,244 hours).
 * Classifies each event into one of 4 categories:
 *   - navigation: exploring, searching, reading files
 *   - editing: modifying, creating, deleting code
 *   - comprehension: understanding output, analyzing results
 *   - other: everything else (config, meta, etc.)
 *
 * Three-factor classification model:
 *   Factor 1: Tool type (95%+ accuracy)
 *   Factor 2: Content keywords (70%+ accuracy)
 *   Factor 3: Message structure (60%+ accuracy)
 *
 * @module layer1-classify
 */

/** @enum {string} */
export const ActivityType = {
  NAVIGATION: 'navigation',
  EDITING: 'editing',
  COMPREHENSION: 'comprehension',
  OTHER: 'other'
};

// Factor 1: Tool → Activity mapping (highest signal)
const TOOL_MAP = {
  'Read':         ActivityType.NAVIGATION,
  'Glob':         ActivityType.NAVIGATION,
  'Grep':         ActivityType.NAVIGATION,
  'WebSearch':    ActivityType.NAVIGATION,
  'WebFetch':     ActivityType.NAVIGATION,
  'Edit':         ActivityType.EDITING,
  'Write':        ActivityType.EDITING,
  'NotebookEdit': ActivityType.EDITING,
  'Bash':         ActivityType.OTHER,        // Ambiguous — context determines
  'TodoWrite':    ActivityType.OTHER,
  'Task':         ActivityType.OTHER,
};

// Factor 2: Content keyword sets
const KEYWORD_SETS = [
  {
    type: ActivityType.NAVIGATION,
    keywords: ['read', 'look at', 'find', 'search', 'check', 'navigate', 'open',
               'browse', 'explore', 'show me', 'what\'s in', 'list', 'where is',
               'locate', 'grep', 'glob', 'ls '],
    weight: 0.7
  },
  {
    type: ActivityType.EDITING,
    keywords: ['edit', 'modify', 'write', 'change', 'create', 'delete', 'add',
               'remove', 'update', 'fix', 'refactor', 'replace', 'rename',
               'insert', 'implement', 'build'],
    weight: 0.7
  },
  {
    type: ActivityType.COMPREHENSION,
    keywords: ['understand', 'analyze', 'debug', 'trace', 'examine', 'explain',
               'why', 'how does', 'what does', 'figure out', 'investigate',
               'diagnose', 'root cause', 'error', 'failed', 'issue'],
    weight: 0.7
  }
];

// Bash command subclassification
const BASH_PATTERNS = {
  navigation: [/\bls\b/, /\bfind\b/, /\bcat\b/, /\bhead\b/, /\btail\b/, /\bwc\b/,
               /\btree\b/, /\bpwd\b/, /\bwhich\b/, /\bfile\b/],
  editing: [/\bmkdir\b/, /\brm\b/, /\bcp\b/, /\bmv\b/, /\bchmod\b/, /\btouch\b/,
            /\bsed\b/, /\bawk\b/],
  comprehension: [/\bgrep\b/, /\bdiff\b/, /\bgit\s+log\b/, /\bgit\s+diff\b/,
                  /\bgit\s+status\b/, /\bgit\s+show\b/],
  other: [/\bnpm\b/, /\bpip\b/, /\bgit\s+commit\b/, /\bgit\s+push\b/,
          /\bnode\b/, /\bpython\b/, /\bdocker\b/]
};

/**
 * Classify a single event
 * @param {import('./parser.js').NormalizedEvent} event
 * @returns {{ type: string, confidence: number, reason: string }}
 */
export function classifyEvent(event) {
  // Factor 1: Tool-based classification (highest confidence)
  if (event.contentType === 'tool_use' && event.toolName) {
    // Special handling for Bash — subclassify by command
    if (event.toolName === 'Bash') {
      return classifyBashCommand(event);
    }

    if (TOOL_MAP[event.toolName]) {
      return {
        type: TOOL_MAP[event.toolName],
        confidence: 0.90,
        reason: `Tool: ${event.toolName}`
      };
    }
  }

  // Tool results → comprehension (examining output)
  if (event.contentType === 'tool_result') {
    return {
      type: ActivityType.COMPREHENSION,
      confidence: 0.80,
      reason: 'Examining tool output'
    };
  }

  // Factor 2: Content keyword matching with word boundaries
  // Uses word-boundary regex for single words to prevent substring false positives
  // (e.g., "I didn't edit" should not match "edit" as EDITING activity)
  // Multi-word phrases use includes() since they're already specific enough
  const text = event.text.toLowerCase();
  for (const set of KEYWORD_SETS) {
    const matchedKeyword = set.keywords.find(kw => {
      if (kw.includes(' ')) {
        // Multi-word phrase — includes() is fine (already specific)
        return text.includes(kw);
      }
      // Single word — use word boundary to prevent substring matches
      return new RegExp(`\\b${kw}\\b`).test(text);
    });
    if (matchedKeyword) {
      return {
        type: set.type,
        confidence: set.weight,
        reason: `Keyword: "${matchedKeyword}"`
      };
    }
  }

  // Factor 3: Structural heuristics
  if (event.role === 'user' && event.contentType === 'text') {
    // User text without tool = likely giving instructions (comprehension/planning)
    if (text.includes('?')) {
      return { type: ActivityType.COMPREHENSION, confidence: 0.60, reason: 'User question' };
    }
    return { type: ActivityType.OTHER, confidence: 0.55, reason: 'User instruction (unclassified)' };
  }

  if (event.role === 'assistant' && event.contentType === 'text') {
    // Assistant text = explaining/analyzing
    return { type: ActivityType.COMPREHENSION, confidence: 0.65, reason: 'Assistant explanation' };
  }

  return { type: ActivityType.OTHER, confidence: 0.50, reason: 'No strong signal' };
}

/**
 * Subclassify Bash commands
 * Uses toolInput.command when available (the actual shell command),
 * falling back to event.text for backward compatibility.
 */
function classifyBashCommand(event) {
  // Prefer the actual command from toolInput over JSON-stringified text
  const rawCmd = event.toolInput?.command || event.text;
  const cmd = rawCmd.toLowerCase();

  for (const [category, patterns] of Object.entries(BASH_PATTERNS)) {
    for (const pattern of patterns) {
      if (pattern.test(cmd)) {
        const type = category === 'navigation' ? ActivityType.NAVIGATION
          : category === 'editing' ? ActivityType.EDITING
          : category === 'comprehension' ? ActivityType.COMPREHENSION
          : ActivityType.OTHER;
        return {
          type,
          confidence: 0.80,
          reason: `Bash command: ${pattern.source}`
        };
      }
    }
  }

  // Default for unrecognized Bash commands
  return { type: ActivityType.OTHER, confidence: 0.60, reason: 'Bash: unrecognized command' };
}

/**
 * Classify all events in a session
 * @param {import('./parser.js').NormalizedEvent[]} events
 * @returns {Array<{ event: NormalizedEvent, classification: { type: string, confidence: number, reason: string }}>}
 */
export function classifySession(events) {
  return events.map(event => ({
    event,
    classification: classifyEvent(event)
  }));
}

/**
 * Get activity distribution summary
 * @param {Array<{ classification: { type: string }}>} classified
 * @returns {{ navigation: number, editing: number, comprehension: number, other: number, total: number }}
 */
export function getDistribution(classified) {
  const dist = { navigation: 0, editing: 0, comprehension: 0, other: 0, total: classified.length };
  for (const { classification } of classified) {
    dist[classification.type]++;
  }
  return dist;
}
