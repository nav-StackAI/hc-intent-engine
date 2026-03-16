#!/usr/bin/env node

/**
 * HumanContext Intent Engine CLI
 *
 * Usage:
 *   hc-intent <session.jsonl>              Full analysis, human-readable
 *   hc-intent <session.jsonl> --json       Full analysis, JSON output
 *   hc-intent <session.jsonl> --layer 1    Only Layer 1 (classification)
 *   hc-intent <session.jsonl> --layer 2    Only Layer 2 (phases)
 *   hc-intent <session.jsonl> --layer 3    Only Layer 3 (narrative)
 *   hc-intent <session.jsonl> --layer 4    Only Layer 4 (decisions)
 *   hc-intent <session.jsonl> --summary    One-line summary only
 */

import { existsSync } from 'fs';
import { resolve } from 'path';
import { analyzeSession } from './index.js';

const args = process.argv.slice(2);

// Help
if (args.includes('--help') || args.includes('-h') || args.length === 0) {
  console.log(`
  HumanContext Intent Engine v0.1
  Human-intent extraction from AI coding sessions

  Usage:
    hc-intent <session.jsonl>              Full analysis
    hc-intent <session.jsonl> --json       JSON output
    hc-intent <session.jsonl> --layer <N>  Single layer (1-4)
    hc-intent <session.jsonl> --summary    One-line summary
    hc-intent <session.jsonl> --stats      Quick stats only

  Layers:
    1  Activity Classification (navigation/editing/comprehension/other)
    2  Phase Detection (cognitive workflow stages)
    3  Intent Narrative (human-readable story of the session)
    4  Decision Capture (AI suggestion acceptance/rejection)
`);
  process.exit(0);
}

// Parse args
const filePath = args.find(a => !a.startsWith('--'));
const jsonOutput = args.includes('--json');
const summaryOnly = args.includes('--summary');
const statsOnly = args.includes('--stats');
const layerIdx = args.indexOf('--layer');
const layerNum = layerIdx >= 0 ? parseInt(args[layerIdx + 1]) : null;

if (!filePath) {
  console.error('Error: Please provide a session JSONL file path');
  process.exit(1);
}

const resolvedPath = resolve(filePath);
if (!existsSync(resolvedPath)) {
  console.error(`Error: File not found: ${resolvedPath}`);
  process.exit(1);
}

// Run analysis
try {
  const result = analyzeSession(resolvedPath);

  if (jsonOutput) {
    // JSON mode — output specific layer or full result
    if (layerNum) {
      console.log(JSON.stringify(result[`layer${layerNum}`], null, 2));
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
    process.exit(0);
  }

  if (summaryOnly) {
    console.log(result.layer3?.summary || 'No summary available');
    process.exit(0);
  }

  if (statsOnly) {
    printStats(result);
    process.exit(0);
  }

  // Human-readable output
  if (layerNum) {
    printLayer(result, layerNum);
  } else {
    printFull(result);
  }

} catch (err) {
  console.error(`Error analyzing session: ${err.message}`);
  if (args.includes('--debug')) console.error(err.stack);
  process.exit(1);
}

// ─── Output Formatters ───

function printFull(result) {
  const m = result.metadata;
  console.log('');
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  HumanContext Intent Analysis');
  console.log('═══════════════════════════════════════════════════════════');
  console.log('');
  console.log(`  Session:    ${m.sessionId || 'unknown'}`);
  console.log(`  Events:     ${m.eventCount} (from ${m.rawLineCount} raw lines)`);
  console.log(`  Duration:   ${formatDuration(m.durationMs)}`);
  console.log(`  Analyzed:   ${m.processingMs}ms`);
  console.log('');

  printLayer(result, 1);
  printLayer(result, 2);
  printLayer(result, 3);
  printLayer(result, 4);

  console.log('═══════════════════════════════════════════════════════════');
  console.log('');
}

function printLayer(result, num) {
  switch (num) {
    case 1: {
      const l = result.layer1;
      if (!l) return;
      console.log('── Layer 1: Activity Classification ──');
      console.log('');
      const d = l.distribution;
      const total = d.total || 1;
      console.log(`  Navigation:     ${d.navigation} (${pct(d.navigation, total)})`);
      console.log(`  Editing:        ${d.editing} (${pct(d.editing, total)})`);
      console.log(`  Comprehension:  ${d.comprehension} (${pct(d.comprehension, total)})`);
      console.log(`  Other:          ${d.other} (${pct(d.other, total)})`);
      console.log(`  Avg confidence: ${(l.averageConfidence * 100).toFixed(1)}%`);
      console.log('');
      break;
    }
    case 2: {
      const l = result.layer2;
      if (!l) return;
      console.log('── Layer 2: Cognitive Phases ──');
      console.log('');
      console.log(`  Phase transitions: ${l.transitions}`);
      console.log(`  Phase segments:    ${l.segments}`);
      console.log(`  Iteration cycles:  ${l.iterationCycles}`);
      console.log(`  Dominant phase:    ${l.dominantPhase || 'N/A'}`);
      if (l.segmentDetails?.length > 0) {
        console.log('');
        console.log('  Top segments:');
        for (const seg of l.segmentDetails.slice(0, 8)) {
          console.log(`    ${seg.label} (${seg.eventCount} events, ${formatDuration(seg.durationMs)})`);
        }
      }
      console.log('');
      break;
    }
    case 3: {
      const l = result.layer3;
      if (!l) return;
      console.log('── Layer 3: Intent Narrative ──');
      console.log('');
      console.log(`  Summary: ${l.summary}`);
      console.log('');
      if (l.narrative) {
        for (const line of l.narrative.split('\n')) {
          console.log(`  ${line}`);
        }
      }
      if (l.approaches?.length > 0) {
        console.log('');
        console.log(`  Approaches detected: ${l.approachCount}`);
        for (const a of l.approaches) {
          const status = a.rejected ? `REJECTED (${a.rejectionReason})` : a.chosen ? 'CHOSEN' : 'explored';
          console.log(`    ${a.name}: ${a.description || 'unnamed'} → ${status}`);
        }
      }
      console.log('');
      console.log(`  Files: ${l.filesInvolved?.slice(0, 5).join(', ') || 'none'}`);
      console.log(`  Tools: ${l.toolsUsed?.join(', ') || 'none'}`);
      console.log('');
      break;
    }
    case 4: {
      const l = result.layer4;
      if (!l) return;
      console.log('── Layer 4: Decision Capture ──');
      console.log('');
      console.log(`  Total decisions:    ${l.totalDecisions}`);
      console.log(`  Rejected:           ${l.rejected}`);
      console.log(`  Accepted:           ${l.accepted}`);
      console.log(`  Avg confidence:     ${(l.averageConfidence * 100).toFixed(1)}%`);
      if (l.topRejectionReason) {
        console.log(`  Top rejection:      ${l.topRejectionReason}`);
      }
      if (l.decisions?.length > 0) {
        console.log('');
        console.log('  Decisions:');
        for (const d of l.decisions.slice(0, 10)) {
          const icon = d.type === 'rejected_suggestion' ? '✗' : '✓';
          console.log(`    ${icon} [${d.rationaleCategory}] ${d.rationale?.slice(0, 80) || 'N/A'} (${(d.confidence * 100).toFixed(0)}%)`);
        }
      }
      console.log('');
      break;
    }
    default:
      console.error(`Unknown layer: ${num}. Use 1-4.`);
  }
}

function printStats(result) {
  const m = result.metadata;
  const l1 = result.layer1;
  const l2 = result.layer2;
  const l4 = result.layer4;

  console.log(`${m.eventCount} events | ${formatDuration(m.durationMs)} | nav:${l1?.distribution.navigation || 0} edit:${l1?.distribution.editing || 0} comp:${l1?.distribution.comprehension || 0} | ${l2?.transitions || 0} transitions | ${l4?.totalDecisions || 0} decisions (${l4?.rejected || 0} rejections) | ${m.processingMs}ms`);
}

function pct(n, total) {
  return `${Math.round((n / total) * 100)}%`;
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
