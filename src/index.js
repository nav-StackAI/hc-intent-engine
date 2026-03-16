/**
 * HumanContext Intent Engine v0.1
 *
 * Human-intent extraction from AI coding sessions.
 * The brain of HumanContext.ai.
 *
 * Usage as library:
 *   import { analyzeSession } from '@humancontext/intent-engine';
 *   const result = analyzeSession('./session.jsonl');
 *
 * Usage as CLI:
 *   hc-intent ./session.jsonl
 *   hc-intent ./session.jsonl --json
 *   hc-intent ./session.jsonl --layer 1
 *
 * @module @humancontext/intent-engine
 */

import { parseSession } from './parser.js';
import { ingest, ingestSync, detectFormat, SourceFormat } from './adapters/index.js';
import { classifySession, getDistribution } from './layer1-classify.js';
import { detectPhases } from './layer2-phases.js';
import { constructNarrative } from './layer3-narrative.js';
import { detectDecisions } from './layer4-decisions.js';

/**
 * @typedef {Object} AnalysisResult
 * @property {Object} metadata - Session metadata
 * @property {Object} layer1 - Activity classification
 * @property {Object} layer2 - Phase detection
 * @property {Object} layer3 - Intent narrative
 * @property {Object} layer4 - Decision capture
 * @property {number} processingMs - Time to analyze
 */

/**
 * Run full 4-layer analysis on a session file.
 * Accepts any supported format: Claude Code JSONL, CASS JSON/JSONL, Agentlytics JSON/SQLite.
 *
 * @param {string} filePath - Path to session file (any supported format)
 * @param {Object} [options] - Optional { format, chatId }
 * @returns {AnalysisResult}
 */
export function analyzeSession(filePath, options = {}) {
  const startTime = performance.now();

  // Parse — auto-detects format via unified ingestion
  const { events, metadata } = ingestSync(filePath, options);

  if (events.length === 0) {
    return {
      metadata: { ...metadata, error: 'No events found' },
      layer1: null,
      layer2: null,
      layer3: null,
      layer4: null,
      processingMs: performance.now() - startTime
    };
  }

  // Layer 1: Classify activities
  const classified = classifySession(events);
  const distribution = getDistribution(classified);

  // Layer 2: Detect phases
  const phaseData = detectPhases(classified);

  // Layer 3: Construct narrative
  const narrative = constructNarrative(events, classified, phaseData);

  // Layer 4: Detect decisions
  const decisionData = detectDecisions(events);

  const processingMs = performance.now() - startTime;

  return {
    metadata: {
      ...metadata,
      processingMs: Math.round(processingMs * 100) / 100
    },
    layer1: {
      distribution,
      classifiedCount: classified.length,
      averageConfidence: classified.reduce((s, c) => s + c.classification.confidence, 0) / classified.length,
      // Don't include full classified array in output — too large
      // Consumers can call classifySession directly if they need event-level detail
    },
    layer2: {
      transitions: phaseData.transitions.length,
      segments: phaseData.segments.length,
      iterationCycles: phaseData.summary.iterationCycles,
      dominantPhase: phaseData.summary.dominantPhase,
      phaseDurations: phaseData.summary.phaseDurations,
      // Include first 20 segments for inspection
      segmentDetails: phaseData.segments.slice(0, 20).map(s => ({
        phase: s.phase,
        label: s.label,
        eventCount: s.eventCount,
        durationMs: s.durationMs
      }))
    },
    layer3: {
      summary: narrative.summary,
      narrative: narrative.narrative,
      primaryIntent: narrative.primaryIntent,
      filesInvolved: narrative.filesInvolved.slice(0, 20),
      toolsUsed: narrative.toolsUsed,
      approachCount: narrative.approaches.length,
      approaches: narrative.approaches.map(a => ({
        name: a.name,
        description: a.description,
        rejected: a.rejected,
        chosen: a.chosen,
        rejectionReason: a.rejectionReason
      })),
      debuggingDimensions: narrative.debuggingDimensions
    },
    layer4: {
      ...decisionData.summary,
      decisions: decisionData.decisions.map(d => ({
        type: d.type,
        eventIndex: d.eventIndex,
        timestamp: d.timestamp,
        rationaleCategory: d.rationaleCategory,
        confidence: Math.round(d.confidence * 100) / 100,
        rationale: d.rationale?.slice(0, 100)
      }))
    }
  };
}

/**
 * Async version of analyzeSession — supports all formats including Agentlytics SQLite.
 *
 * @param {string} filePath - Path to session file (any supported format)
 * @param {Object} [options] - Optional { format, chatId }
 * @returns {Promise<AnalysisResult>}
 */
export async function analyzeSessionAsync(filePath, options = {}) {
  const startTime = performance.now();

  const { events, metadata } = await ingest(filePath, options);

  if (events.length === 0) {
    return {
      metadata: { ...metadata, error: 'No events found' },
      layer1: null,
      layer2: null,
      layer3: null,
      layer4: null,
      processingMs: performance.now() - startTime
    };
  }

  const classified = classifySession(events);
  const distribution = getDistribution(classified);
  const phaseData = detectPhases(classified);
  const narrative = constructNarrative(events, classified, phaseData);
  const decisionData = detectDecisions(events);
  const processingMs = performance.now() - startTime;

  return {
    metadata: {
      ...metadata,
      processingMs: Math.round(processingMs * 100) / 100
    },
    layer1: {
      distribution,
      classifiedCount: classified.length,
      averageConfidence: classified.reduce((s, c) => s + c.classification.confidence, 0) / classified.length,
    },
    layer2: {
      transitions: phaseData.transitions.length,
      segments: phaseData.segments.length,
      iterationCycles: phaseData.summary.iterationCycles,
      dominantPhase: phaseData.summary.dominantPhase,
      phaseDurations: phaseData.summary.phaseDurations,
      segmentDetails: phaseData.segments.slice(0, 20).map(s => ({
        phase: s.phase,
        label: s.label,
        eventCount: s.eventCount,
        durationMs: s.durationMs
      }))
    },
    layer3: {
      summary: narrative.summary,
      narrative: narrative.narrative,
      primaryIntent: narrative.primaryIntent,
      filesInvolved: narrative.filesInvolved.slice(0, 20),
      toolsUsed: narrative.toolsUsed,
      approachCount: narrative.approaches.length,
      approaches: narrative.approaches.map(a => ({
        name: a.name,
        description: a.description,
        rejected: a.rejected,
        chosen: a.chosen,
        rejectionReason: a.rejectionReason
      })),
      debuggingDimensions: narrative.debuggingDimensions
    },
    layer4: {
      ...decisionData.summary,
      decisions: decisionData.decisions.map(d => ({
        type: d.type,
        eventIndex: d.eventIndex,
        timestamp: d.timestamp,
        rationaleCategory: d.rationaleCategory,
        confidence: Math.round(d.confidence * 100) / 100,
        rationale: d.rationale?.slice(0, 100)
      }))
    }
  };
}

// Re-export individual layers for granular access
export { parseSession, parseSessionAsync } from './parser.js';
export { classifySession, classifyEvent, getDistribution, ActivityType } from './layer1-classify.js';
export { detectPhases, CognitivePhase, PHASE_LABELS } from './layer2-phases.js';
export { constructNarrative } from './layer3-narrative.js';
export { detectDecisions, DecisionType } from './layer4-decisions.js';
export { ingest, ingestSync, detectFormat, SourceFormat } from './adapters/index.js';
