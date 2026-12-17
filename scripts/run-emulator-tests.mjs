#!/usr/bin/env node
/**
 * Firestore Emulator Rules Test Runner — AL EQFAL | الإقفال
 * ---------------------------------------------------------
 * Runs every Firestore Emulator test suite without aborting on the first failure,
 * verifies exact expected suite counts (1 candidate + 23 existing = 24 total),
 * prints per-suite PASS/FAIL results with failure tails, and appends a Markdown
 * summary table to $GITHUB_STEP_SUMMARY when running inside GitHub Actions.
 *
 * Usage:
 *   node scripts/run-emulator-tests.mjs --list
 *   node scripts/run-emulator-tests.mjs candidate
 *   node scripts/run-emulator-tests.mjs existing
 *   node scripts/run-emulator-tests.mjs all
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const TESTS_DIR = path.resolve(process.cwd(), 'src/tests');
const CANDIDATE_FILE = 'src/tests/archiveEngineEmulatorRules.test.ts';
const EXPECTED_CANDIDATE_COUNT = 1;
const EXPECTED_EXISTING_COUNT = 23;
const SUITE_TIMEOUT_MS = 180_000;
const FAILURE_TAIL_LINES = 60;

function discoverEmulatorSuites() {
  if (!fs.existsSync(TESTS_DIR)) {
    throw new Error(`Tests directory not found: ${TESTS_DIR}`);
  }
  const all = fs
    .readdirSync(TESTS_DIR)
    .filter((name) => name.endsWith('.test.ts') && name.toLowerCase().includes('emulator'))
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((name) => `src/tests/${name}`);

  const candidate = all.filter((rel) => rel === CANDIDATE_FILE);
  const existing = all.filter((rel) => rel !== CANDIDATE_FILE);
  return { all, candidate, existing };
}

function extractSummaryHint(output) {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (/(summary|passed|failed|total)/i.test(line) && /\d/.test(line)) {
      return line.replace(/\|/g, '/').slice(0, 140);
    }
  }
  return '';
}

function appendStepSummary(title, rows, expectedCount, foundCount, passedCount, failedCount) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  const lines = [
    `### ${title}`,
    '',
    `- **Expected suites:** ${expectedCount} | **Discovered:** ${foundCount} | **Passed:** ${passedCount} | **Failed:** ${failedCount}`,
    `- **Emulator host:** \`${process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8088'}\``,
    '',
    '| # | Suite | Result | Duration | Note |',
    '|---:|---|---|---:|---|',
    ...rows.map(
      (r, idx) =>
        `| ${idx + 1} | \`${r.file}\` | ${r.ok ? 'PASS' : `FAIL (exit ${r.exitCode})`} | ${r.durationSec.toFixed(1)}s | ${r.note || '—'} |`
    ),
    '',
  ];
  fs.appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8');
}

function main() {
  const mode = process.argv[2];
  const { all, candidate, existing } = discoverEmulatorSuites();

  if (mode === '--list') {
    console.log(`Candidate suites (${candidate.length}/${EXPECTED_CANDIDATE_COUNT}):`);
    candidate.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
    console.log(`Existing suites (${existing.length}/${EXPECTED_EXISTING_COUNT}):`);
    existing.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
    console.log(`Total: ${all.length}/${EXPECTED_CANDIDATE_COUNT + EXPECTED_EXISTING_COUNT}`);
    if (candidate.length !== EXPECTED_CANDIDATE_COUNT || existing.length !== EXPECTED_EXISTING_COUNT) {
      console.error('ERROR: Emulator suite count mismatch.');
      process.exit(1);
    }
    process.exit(0);
  }

  let suites;
  let expectedCount;
  let title;

  if (mode === 'candidate') {
    suites = candidate;
    expectedCount = EXPECTED_CANDIDATE_COUNT;
    title = 'Central Archive Engine Candidate Rules Emulator Suite (1)';
  } else if (mode === 'existing') {
    suites = existing;
    expectedCount = EXPECTED_EXISTING_COUNT;
    title = 'Existing Firestore Rules Emulator Suites (23)';
  } else if (mode === 'all') {
    suites = all;
    expectedCount = EXPECTED_CANDIDATE_COUNT + EXPECTED_EXISTING_COUNT;
    title = 'All Firestore Rules Emulator Suites (24)';
  } else {
    console.error('Usage: node scripts/run-emulator-tests.mjs [--list | candidate | existing | all]');
    process.exit(2);
  }

  console.log(`\n========================================================================`);
  console.log(`  ${title}`);
  console.log(`  FIRESTORE_EMULATOR_HOST=${process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8088'}`);
  console.log(`  Discovered: ${suites.length} (expected ${expectedCount})`);
  console.log(`========================================================================\n`);

  const env = {
    ...process.env,
    FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8088',
  };

  const results = [];
  for (let i = 0; i < suites.length; i += 1) {
    const file = suites[i];
    const label = `[${String(i + 1).padStart(2, '0')}/${String(suites.length).padStart(2, '0')}] ${file}`;
    console.log(`>>> START ${label}`);
    const started = Date.now();
    const child = spawnSync('npx', ['--no-install', 'tsx', file], {
      cwd: process.cwd(),
      env,
      encoding: 'utf8',
      timeout: SUITE_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    const durationSec = (Date.now() - started) / 1000;
    const combined = `${child.stdout || ''}\n${child.stderr || ''}`.trim();
    const timedOut = Boolean(child.error && child.error.code === 'ETIMEDOUT');
    const exitCode = timedOut ? 124 : (child.status ?? 1);
    const ok = exitCode === 0 && !child.error;
    const note = timedOut
      ? `Timed out after ${SUITE_TIMEOUT_MS / 1000}s`
      : child.error
        ? child.error.message
        : extractSummaryHint(combined);

    results.push({ file, ok, exitCode, durationSec, note, combined });

    if (ok) {
      console.log(`<<< PASS  ${label} (${durationSec.toFixed(1)}s)${note ? ` — ${note}` : ''}\n`);
    } else {
      console.error(`<<< FAIL  ${label} (exit ${exitCode}, ${durationSec.toFixed(1)}s)`);
      const tail = combined.split(/\r?\n/).slice(-FAILURE_TAIL_LINES).join('\n');
      if (tail) {
        console.error('--- Last output lines ---');
        console.error(tail);
        console.error('-------------------------');
      }
      if (child.error) {
        console.error(`Spawn error: ${child.error.message}`);
      }
      console.error('');
    }
  }

  const passedCount = results.filter((r) => r.ok).length;
  const failedCount = results.filter((r) => !r.ok).length;

  console.log(`\n========================================================================`);
  console.log(`  SUMMARY: ${title}`);
  console.log(`  Expected: ${expectedCount} | Discovered: ${suites.length} | Passed: ${passedCount} | Failed: ${failedCount}`);
  if (failedCount > 0) {
    console.log('  Failed suites:');
    for (const r of results.filter((x) => !x.ok)) {
      console.log(`    - ${r.file} (exit ${r.exitCode}, ${r.durationSec.toFixed(1)}s)`);
    }
  }
  console.log(`========================================================================\n`);

  appendStepSummary(title, results, expectedCount, suites.length, passedCount, failedCount);

  if (suites.length !== expectedCount) {
    console.error(`ERROR: Expected ${expectedCount} suites, discovered ${suites.length}.`);
    process.exit(1);
  }
  if (failedCount > 0) {
    process.exit(1);
  }
}

main();
