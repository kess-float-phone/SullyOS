// Merge the Vitest JSON reports of all CI shards into one report for
// check-baseline.mjs. Fails closed on anything incomplete or unexplained.
// Usage:
//   node .github/scripts/merge-test-shards.mjs <shards-dir> <shard-total> <manifest> <out.json>
// <manifest> is the output of `git ls-files -z`, written by the caller.
// Env: GITHUB_SHA (when set, every shard must have run that commit).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

// Mirrors `test.include` in vitest.config.ts. If the two drift apart, the
// file-set comparison below fails.
const INCLUDE = [
  /^utils\/(?:.*\/)?[^/]*\.test\.ts$/,
  /^utils\/contractActivity\.test\.tsx$/,
  /^worker\/(?:.*\/)?[^/]*\.test\.ts$/,
  /^scripts\/(?:.*\/)?[^/]*\.test\.ts$/,
  /^art\/(?:.*\/)?[^/]*-qa\.ts$/,
];
const EXCLUDE = /(?:^|\/)node_modules\/|^\.worktrees\/|^dist\//;

// Statuses the Vitest JSON report can carry. Anything else means the report is
// not what this script understands.
const FILE_STATUSES = new Set(['passed', 'failed']);
const TEST_STATUSES = new Set(['passed', 'failed', 'skipped', 'pending', 'todo']);
const NOT_RUN_STATUSES = new Set(['skipped', 'pending', 'todo']);

// The only files allowed to skip every test, keyed by exact repo-relative path.
// Both are opt-in suites that need something CI does not provide.
const FULL_SKIP_ALLOWED = new Set([
  // Manual wardrobe check: runs only when WARDROBE_CHECK_IDS names items.
  'utils/wardrobeAcceptance.test.ts',
  // Needs a PostgreSQL host reachable over SSH: runs only with PRIVACY_TEST_SSH.
  'scripts/privacy-maintenance.integration.test.ts',
]);

export function isTestFile(path) {
  return !EXCLUDE.test(path) && INCLUDE.some((re) => re.test(path));
}

/** Parse `git ls-files -z` output. Throws rather than accept a partial or odd list. */
export function readManifest(path) {
  // fatal: a re-encoded manifest (e.g. UTF-16 from a shell redirect) must not decode.
  const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
  if (text === '') throw new Error('manifest is empty');
  if (!text.endsWith('\0')) throw new Error('manifest is not NUL-terminated');
  const files = text.slice(0, -1).split('\0');
  const seen = new Set();
  for (const file of files) {
    // Git prints repo-relative paths with forward slashes on every platform.
    const bad =
      /[\r\n\\]/.test(file) ||
      /^[A-Za-z]:/.test(file) ||
      file.split('/').some((part) => part === '' || part === '.' || part === '..');
    if (bad) throw new Error(`manifest has an invalid path: ${JSON.stringify(file)}`);
    if (seen.has(file)) throw new Error(`manifest lists a path twice: ${file}`);
    seen.add(file);
  }
  return files;
}

/** Every directory holding a meta.json is one shard result. */
export function readShards(dir) {
  const shards = [];
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name !== 'meta.json') continue;
    const shardDir = entry.parentPath ?? dirname(join(dir, entry.name));
    const read = (name) => {
      try {
        return JSON.parse(readFileSync(join(shardDir, name), 'utf8'));
      } catch {
        return null;
      }
    };
    shards.push({ meta: read('meta.json'), report: read('report.json'), run: read('run.json') });
  }
  return shards;
}

export function mergeShards({ shards, total, expectedFiles, root, sha }) {
  const errors = [];
  const merged = {
    numTotalTests: 0,
    numFailedTests: 0,
    numFailedTestSuites: 0,
    testResults: [],
  };
  const seenShards = new Set();
  const seenFiles = new Map();

  if (!Number.isInteger(total) || total < 1) errors.push(`invalid shard total: ${total}`);
  if (expectedFiles.length === 0) errors.push('no expected test files found');

  for (const { meta, report, run } of shards) {
    const index = meta?.shard;
    if (!Number.isInteger(index) || index < 1 || index > total || meta.total !== total) {
      errors.push(`invalid shard metadata: ${JSON.stringify(meta)}`);
      continue;
    }
    const tag = `shard ${index}/${total}`;
    if (seenShards.has(index)) {
      errors.push(`${tag}: reported more than once`);
      continue;
    }
    seenShards.add(index);
    if (sha && meta.sha !== sha) errors.push(`${tag}: ran commit ${meta.sha}, expected ${sha}`);
    if (!Array.isArray(report?.testResults)) {
      errors.push(`${tag}: missing or unreadable report.json`);
      continue;
    }
    if (!run) errors.push(`${tag}: missing run.json (the run did not finish)`);
    else {
      if (run.unhandledErrors !== 0) errors.push(`${tag}: unhandled errors: ${run.unhandledErrors}`);
      if (run.files !== report.testResults.length) {
        errors.push(`${tag}: ran ${run.files} files but reported ${report.testResults.length}`);
      }
    }

    let assertions = 0;
    let failedFiles = 0;
    for (const file of report.testResults) {
      const name = relative(root, String(file.name)).replace(/\\/g, '/');
      const results = file.assertionResults ?? [];
      assertions += results.length;
      if (!FILE_STATUSES.has(file.status)) {
        errors.push(`${tag}: invalid file status ${JSON.stringify(file.status)}: ${name}`);
      }
      for (const result of results) {
        if (!TEST_STATUSES.has(result?.status)) {
          errors.push(`${tag}: invalid test status ${JSON.stringify(result?.status)}: ${name}`);
        }
      }
      if (file.status === 'failed') failedFiles += 1;
      else if (results.length === 0) errors.push(`${tag}: collected but ran no tests: ${name}`);
      else if (
        results.every((r) => NOT_RUN_STATUSES.has(r?.status)) &&
        !(FULL_SKIP_ALLOWED.has(name) && results.every((r) => r.status === 'skipped'))
      ) {
        errors.push(`${tag}: every test was skipped, pending or todo: ${name}`);
      }
      if (seenFiles.has(name)) errors.push(`${tag}: ${name} also ran in shard ${seenFiles.get(name)}`);
      seenFiles.set(name, index);
      // Repo-relative, so check-baseline.mjs matches the baseline on any platform.
      merged.testResults.push({ ...file, name });
    }
    if (assertions !== report.numTotalTests) {
      errors.push(`${tag}: report lists ${assertions} of ${report.numTotalTests} tests`);
    }

    // Exit 1 is normal while the baseline has entries, but it needs a reason.
    const hasFailure = failedFiles > 0 || report.numFailedTests > 0 || report.numFailedTestSuites > 0;
    if (meta.exitCode !== (hasFailure ? 1 : 0)) {
      errors.push(`${tag}: vitest exit code ${meta.exitCode} does not match its report`);
    }

    merged.numTotalTests += report.numTotalTests ?? 0;
    merged.numFailedTests += report.numFailedTests ?? 0;
    merged.numFailedTestSuites += report.numFailedTestSuites ?? 0;
  }

  for (let i = 1; i <= total; i += 1) {
    if (!seenShards.has(i)) errors.push(`shard ${i}/${total}: no result`);
  }
  const expected = new Set(expectedFiles);
  for (const file of expected) {
    if (!seenFiles.has(file)) errors.push(`test file did not run: ${file}`);
  }
  for (const file of seenFiles.keys()) {
    if (!expected.has(file)) errors.push(`unexpected test file in reports: ${file}`);
  }

  return { errors, merged };
}

function main([shardsDir, total, manifestPath, outPath]) {
  if (!shardsDir || !total || !manifestPath || !outPath) {
    console.error('usage: merge-test-shards.mjs <shards-dir> <shard-total> <manifest> <out.json>');
    process.exit(1);
  }
  const root = process.cwd();
  let expectedFiles;
  try {
    expectedFiles = readManifest(manifestPath).filter(isTestFile);
  } catch (e) {
    console.error(`SHARD MERGE FAILED: cannot use manifest ${manifestPath}: ${e.message}`);
    process.exit(1);
  }
  const shards = readShards(shardsDir);
  const { errors, merged } = mergeShards({
    shards,
    total: Number(total),
    expectedFiles,
    root,
    sha: process.env.GITHUB_SHA,
  });
  writeFileSync(outPath, JSON.stringify(merged));
  console.log(
    `shards: ${shards.length}/${total}, files: ${merged.testResults.length}/${expectedFiles.length}, tests: ${merged.numTotalTests}`,
  );
  if (errors.length > 0) {
    console.error('SHARD MERGE FAILED:');
    for (const e of errors) console.error(` - ${e}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
