// PR test gate: fail only on NEW failures (not in the checked-in baseline)
// and on deleted test files. Usage:
//   node .github/scripts/check-baseline.mjs <test-results.json> <baseline.json>
// Env: BASE_SHA, HEAD_SHA (git SHAs for the deleted-test diff; skipped if unset).
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { isTestFile } from './merge-test-shards.mjs';

const [resultsPath, baselinePath] = process.argv.slice(2);
if (!resultsPath || !baselinePath) {
  console.error('usage: check-baseline.mjs <test-results.json> <baseline.json>');
  process.exit(1);
}

function parseJson(text) {
  // Strip ANSI colour codes (CI logs and some reporters emit them).
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '');
  try {
    return JSON.parse(clean);
  } catch {
    const start = clean.indexOf('{');
    const end = clean.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(clean.slice(start, end + 1));
    throw new Error('no JSON object found');
  }
}

let results;
try {
  const raw = readFileSync(resultsPath, 'utf8');
  console.log(`test-results.json: ${raw.length} bytes`);
  results = parseJson(raw);
} catch (e) {
  console.error(`Cannot parse test results (${resultsPath}): ${e.message}`);
  try {
    const raw = readFileSync(resultsPath, 'utf8');
    console.error('--- first 800 chars of the file ---');
    console.error(raw.slice(0, 800).replace(/\x1b\[[0-9;]*m/g, ''));
  } catch {
    console.error('(file unreadable)');
  }
  console.error('The test run produced no usable JSON report; failing the gate.');
  process.exit(1);
}

console.log(
  `vitest summary: total=${results.numTotalTests ?? '?'} failed=${results.numFailedTests ?? '?'} suites failed=${results.numFailedTestSuites ?? '?'}`,
);

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const baselineSet = new Set(baseline);

// Collect failing tests as "relative/path.test.ts > full test name".
const cwd = process.cwd();
const rel = (p) => {
  let s = String(p ?? '');
  if (s.startsWith(cwd)) s = s.slice(cwd.length).replace(/^\//, '');
  return s;
};

const failing = [];
for (const file of results.testResults ?? []) {
  const asserts = file.assertionResults ?? [];
  const failedAsserts = asserts.filter((a) => a.status === 'failed');
  if (failedAsserts.length > 0) {
    for (const a of failedAsserts) {
      failing.push(`${rel(file.name)} > ${a.fullName ?? a.title}`);
    }
  } else if (file.status === 'failed') {
    failing.push(`${rel(file.name)} > (suite failed to run)`);
  }
}

// Fail safe: if vitest reports failures but the parser found none, the
// parser is wrong about the JSON shape — do not silently pass.
if ((results.numFailedTests ?? 0) > 0 && failing.length === 0) {
  console.error(
    'Parser mismatch: vitest reports failures but no failing test was extracted. Fix the parser, do not pass the gate.',
  );
  process.exit(1);
}

const newFailures = failing.filter((f) => !baselineSet.has(f));
const newlyPassing = [...baselineSet].filter((b) => !failing.includes(b));
console.log(
  `Failing tests: ${failing.length} (baseline: ${baseline.length}, new: ${newFailures.length}, newly passing: ${newlyPassing.length})`,
);
if (newFailures.length > 0) {
  console.log('NEW FAILURES (not in baseline):');
  for (const f of newFailures) console.log(` - ${f}`);
}
if (newlyPassing.length > 0) {
  console.log('Newly passing (baseline can be pruned in a follow-up):');
  for (const f of newlyPassing) console.log(` - ${f}`);
}

// Deleted test files in this PR.
const base = process.env.BASE_SHA;
const head = process.env.HEAD_SHA;
let deleted = [];
if (base && head && !/^0+$/.test(base)) {
  try {
    // -z: paths arrive verbatim, not quoted or escaped.
    const out = execSync(`git diff -z --name-only --diff-filter=D ${base} ${head}`, {
      encoding: 'utf8',
    });
    deleted = out
      .split('\0')
      // isTestFile adds what Vitest runs under other names (art/**/*-qa.ts).
      .filter((p) => /\.test\.(ts|tsx|js|jsx)$/.test(p) || isTestFile(p));
  } catch (e) {
    console.error(`git diff for deleted tests failed: ${e.message}`);
    process.exit(1);
  }
} else {
  console.log('BASE_SHA/HEAD_SHA not set; skipping deleted-test check.');
}
if (deleted.length > 0) {
  console.log('DELETED TEST FILES:');
  for (const f of deleted) console.log(` - ${f}`);
}

if (newFailures.length > 0 || deleted.length > 0) process.exit(1);
console.log('OK: no new failures, no deleted tests.');
