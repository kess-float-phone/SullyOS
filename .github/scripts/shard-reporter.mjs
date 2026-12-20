// Vitest reporter used next to the JSON reporter in each CI shard.
// The JSON report does not carry unhandled errors, and this file only exists
// when the run reached onFinished, so merge-test-shards.mjs requires both.
import { writeFileSync } from 'node:fs';

export default class ShardReporter {
  onFinished(files, errors) {
    writeFileSync(
      process.env.SHARD_RUN_FILE,
      JSON.stringify({
        files: Array.isArray(files) ? files.length : null,
        unhandledErrors: Array.isArray(errors) ? errors.length : null,
      }),
    );
  }
}
