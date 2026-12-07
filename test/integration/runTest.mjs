// Launches a real VS Code instance against a throwaway git repository and runs suite.cjs inside it.
import { runTests } from '@vscode/test-electron';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extensionDevelopmentPath = resolve(here, '../..');
const repo = realpathSync(mkdtempSync(join(tmpdir(), 'slime-it-')));

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const lines = (overrides = {}) =>
  Array.from({ length: 30 }, (_, i) => overrides[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';
const commit = (author, message, files) => {
  for (const [path, content] of Object.entries(files)) {
    writeFileSync(join(repo, path), content);
    git('add', path);
  }
  git('-c', `user.name=${author}`, '-c', `user.email=${author}@example.com`, 'commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
};

git('init', '-q', '-b', 'main');
commit('alice', 'init', { 'a.ts': lines(), 'b.ts': 'b\n', '.gitignore': '.vscode/\n' });
const c1 = commit('alice', 'alice edits line 2', { 'a.ts': lines({ 2: 'alice 2' }) });
commit('bob', 'bob edits line 25', { 'a.ts': lines({ 2: 'alice 2', 25: 'bob 25' }), 'b.ts': 'bob\n' });
const c3 = commit('alice', 'alice edits line 12', {
  'a.ts': lines({ 2: 'alice 2', 12: 'alice 12', 25: 'bob 25' }),
  'c.ts': 'c\n',
});

// A draft written by a previous session: the extension must restore it on startup.
mkdirSync(join(repo, '.vscode'));
writeFileSync(
  join(repo, '.vscode/code-review-draft.json'),
  JSON.stringify({
    version: 1,
    mode: 'commits',
    baseBranch: null,
    targetBranch: null,
    baseCommit: null,
    headCommit: c3,
    commits: [
      { hash: c3, author: 'alice', message: 'alice edits line 12', date: '2026-12-07T10:00:00Z' },
      { hash: c1, author: 'alice', message: 'alice edits line 2', date: '2026-12-07T09:00:00Z' },
    ],
    checkoutState: { didCheckout: false, originalBranch: null, stashed: false },
    viewedFiles: [],
    comments: [
      {
        id: 'general-1',
        file: null,
        startLine: null,
        endLine: null,
        source: 'human',
        status: 'approved',
        body: 'Looks good overall',
        createdAt: '2026-12-07T10:05:00Z',
      },
    ],
  }),
);

// AI runs go through a fake CLI; the prompt it receives is written to FAKE_PROMPT_OUT.
const fakeClaude = resolve(here, '../fixtures/fake-claude.mjs');
writeFileSync(
  join(repo, '.vscode/settings.json'),
  JSON.stringify({ 'codeReview.cliCommandOverrides': { claude: { path: fakeClaude } } }),
);
mkdirSync(join(repo, '.claude/skills/team-review'), { recursive: true });
writeFileSync(join(repo, '.claude/skills/team-review/SKILL.md'), '---\nname: team-review\n---\nAlways check null handling.\n');
const promptOut = join(repo, '.vscode/fake-prompt.txt');

try {
  await runTests({
    extensionDevelopmentPath,
    extensionTestsPath: resolve(here, 'suite.cjs'),
    launchArgs: [repo, '--disable-extensions', '--disable-workspace-trust'],
    extensionTestsEnv: { SLIME_TEST_REPO: repo, FAKE_PROMPT_OUT: promptOut },
  });
} finally {
  rmSync(repo, { recursive: true, force: true });
}
