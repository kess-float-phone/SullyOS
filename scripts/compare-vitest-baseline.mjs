// Compare a Vitest JSON report with a baseline. Reads only the two given files.
// Baseline: another Vitest JSON report, or a name list such as .github/test-baseline.json.
// Exit: 0 = no new failures, 1 = new failures, 2 = unusable input.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const USAGE =
  'usage: node scripts/compare-vitest-baseline.mjs <baseline.json> <current.json> [--base-root <dir>] [--current-root <dir>]';
const SUITE = '(suite failed to run)';
// Same set as .github/scripts/merge-test-shards.mjs.
const TEST_STATUSES = new Set(['passed', 'failed', 'skipped', 'pending', 'todo']);

const toPosix = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
const isAbsolute = (p) => /^([A-Za-z]:)?\//.test(p);
// Keep absolute roots verbatim so a report from another OS can still be matched.
const toRoot = (dir) => (isAbsolute(toPosix(dir)) ? toPosix(dir) : toPosix(resolve(dir)));

function relativize(name, root) {
  const file = toPosix(name);
  if (!isAbsolute(file)) return file;
  const fold = /^[A-Za-z]:/.test(file) ? (s) => s.toLowerCase() : (s) => s;
  if (fold(file).startsWith(`${fold(root)}/`)) return file.slice(root.length + 1);
  throw new Error(`${file} is outside root ${root}; pass --base-root / --current-root`);
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));

function failuresFromReport(report, root) {
  if (
    !Array.isArray(report?.testResults) ||
    typeof report.success !== 'boolean' ||
    !Number.isInteger(report.numFailedTests)
  ) {
    throw new Error('not a Vitest JSON report');
  }
  const isText = (value) => typeof value === 'string' && value !== '';
  const isFile = (file) =>
    isText(file?.name) &&
    ['passed', 'failed'].includes(file.status) &&
    Array.isArray(file.assertionResults) &&
    file.assertionResults.every((a) => TEST_STATUSES.has(a?.status) && isText(a.fullName ?? a.title));
  if (!report.testResults.every(isFile)) {
    throw new Error('report has a malformed test file entry');
  }
  const ran = (a) => a.status === 'passed' || a.status === 'failed';
  if (!report.testResults.some((file) => file.assertionResults.some(ran))) {
    throw new Error('report contains no executed tests');
  }
  const failures = [];
  for (const file of report.testResults) {
    const path = relativize(file.name, root);
    const failed = file.assertionResults.filter((a) => a.status === 'failed');
    for (const a of failed) {
      failures.push({ type: 'test', key: `${path} > ${a.fullName ?? a.title}` });
    }
    // A file-level message means the suite itself errored, even if tests also failed.
    if (file.status === 'failed' && (failed.length === 0 || file.message)) {
      failures.push({ type: 'suite', key: `${path} > ${SUITE}` });
    }
  }
  const testCount = failures.filter((f) => f.type === 'test').length;
  if (testCount !== report.numFailedTests || report.success !== (failures.length === 0)) {
    throw new Error('report summary does not match the failures it lists');
  }
  return failures;
}

function failuresFromList(list) {
  if (!list.every((entry) => typeof entry === 'string')) {
    throw new Error('baseline list must contain only strings');
  }
  return list.map((key) => ({ type: key.endsWith(`> ${SUITE}`) ? 'suite' : 'test', key }));
}

// Entries of `from` not matched one-for-one in `against` (duplicate names count).
function subtract(from, against) {
  const left = new Map();
  for (const { key } of against) left.set(key, (left.get(key) ?? 0) + 1);
  return from.filter(({ key }) => {
    const n = left.get(key) ?? 0;
    if (n > 0) left.set(key, n - 1);
    return n === 0;
  });
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'base-root': { type: 'string' }, 'current-root': { type: 'string' } },
  });
  if (positionals.length !== 2) throw new Error(USAGE);
  const [basePath, currentPath] = positionals;

  const baseData = readJson(basePath);
  const base = Array.isArray(baseData)
    ? failuresFromList(baseData)
    : failuresFromReport(baseData, toRoot(values['base-root'] ?? process.cwd()));
  const current = failuresFromReport(readJson(currentPath), toRoot(values['current-root'] ?? process.cwd()));

  const added = subtract(current, base);
  const gone = subtract(base, current);
  const count = (list, type) => list.filter((f) => f.type === type).length;
  const summary = (list) => `${count(list, 'test')} test, ${count(list, 'suite')} suite`;

  console.log(`baseline: ${summary(base)}`);
  console.log(`current:  ${summary(current)}`);
  console.log(`new:      ${summary(added)}`);
  console.log(`no longer failing (fixed, skipped or not run): ${gone.length}`);
  for (const f of added) console.log(`NEW [${f.type}] ${f.key}`);
  process.exitCode = added.length > 0 ? 1 : 0;
} catch (error) {
  console.error(`compare-vitest-baseline: ${error.message}`);
  process.exitCode = 2;
}
