import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';

const toPosix = (p: string) => p.replace(/\\/g, '/');
const script = toPosix(path.resolve(__dirname, 'agent-env.sh'));
const node = toPosix(process.execPath);

// Windows 直接 spawn 'bash' 會先找到 System32 的 WSL，要指到 Git 自帶的 bash。
const bash =
  process.platform === 'win32'
    ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe')
    : 'bash';

const run = (...args: string[]) =>
  spawnSync(bash, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '1', GCM_INTERACTIVE: 'auto', GH_PROMPT_DISABLED: '' },
  });

describe('agent-env.sh', () => {
  it('覆蓋互動設定，參數原樣傳給命令', () => {
    const code =
      'const e = process.env; console.log(JSON.stringify([e.GIT_TERMINAL_PROMPT, e.GCM_INTERACTIVE, e.GH_PROMPT_DISABLED, process.argv.slice(1)]))';
    const result = run(node, '-e', code, 'two words', '$HOME');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(['0', 'never', '1', ['two words', '$HOME']]);
  });

  it('保留命令的結束碼', () => {
    expect(run(node, '-e', 'process.exit(7)').status).toBe(7);
  });

  it('沒給命令時回傳 2', () => {
    const result = run();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('usage:');
  });
});
