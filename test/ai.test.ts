import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { alignLines, alignSuggestions, matchFile } from '../src/ai/aligner';
import { CliCancelledError, runAiCli } from '../src/ai/cliRunner';
import { buildAlignPrompt, buildReviewPrompt, PromptContext } from '../src/ai/prompts';
import { parseFrontmatter, scanSkills } from '../src/ai/skills';
import { AiSuggestion, parseSuggestions, tryParseSuggestions } from '../src/ai/suggestionParser';

function suggestion(overrides: Partial<AiSuggestion>): AiSuggestion {
  return { file: 'a.ts', startLine: 1, endLine: 1, title: 'T', comment: 'C', codeSnippet: null, ...overrides };
}

describe('parseSuggestions', () => {
  const item = { file: 'a.ts', startLine: 2, endLine: 3, title: 'T', comment: 'C', codeSnippet: 'x' };

  it('parses bare JSON, fenced JSON and JSON surrounded by prose', () => {
    const json = JSON.stringify([item]);
    for (const text of [json, `Here:\n\`\`\`json\n${json}\n\`\`\`\nDone.`, `Result: ${json} — end`, JSON.stringify({ suggestions: [item] })]) {
      expect(parseSuggestions(text)).toEqual([item]);
    }
  });

  it('normalizes loose items and drops empty ones', () => {
    const parsed = parseSuggestions(
      JSON.stringify([
        { file: 'a.ts', line: '7', body: 'From body' },
        { file: '', startLine: 9, endLine: 4, title: 'Swapped' },
        { file: 'a.ts', startLine: 0, comment: 'Bad line' },
        { file: 'a.ts' },
        'not an object',
      ]),
    );

    expect(parsed).toEqual([
      { file: 'a.ts', startLine: 7, endLine: 7, title: '', comment: 'From body', codeSnippet: null },
      { file: null, startLine: 4, endLine: 9, title: 'Swapped', comment: '', codeSnippet: null },
      { file: 'a.ts', startLine: null, endLine: null, title: '', comment: 'Bad line', codeSnippet: null },
    ]);
  });

  it('rejects answers without a JSON array', () => {
    expect(() => parseSuggestions('I found nothing to report.')).toThrow(/JSON array/);
    expect(tryParseSuggestions('# Report\n- point')).toBeUndefined();
    expect(parseSuggestions('[]')).toEqual([]);
  });
});

describe('matchFile', () => {
  const paths = ['src/a.ts', 'src/util/a.ts', 'README.md'];

  it('matches exact paths and tolerates prefixes', () => {
    expect(matchFile('README.md', paths)).toBe('README.md');
    expect(matchFile('./README.md', paths)).toBe('README.md');
    expect(matchFile('b/src/util/a.ts', paths)).toBe('src/util/a.ts');
    expect(matchFile('/repo/root/README.md', paths)).toBe('README.md');
  });

  it('does not guess between ambiguous or unknown files', () => {
    expect(matchFile('a.ts', paths)).toBeUndefined();
    expect(matchFile('other.ts', paths)).toBeUndefined();
  });
});

describe('alignLines', () => {
  const file = ['function a() {', '  return 1;', '}', '', 'function b() {', '  const total = items.reduce(sum, 0);', '  return 1;', '}', ''];

  it('keeps correct line numbers', () => {
    expect(alignLines(suggestion({ startLine: 6, endLine: 6, codeSnippet: 'const total = items.reduce(sum, 0);' }), file)).toEqual({
      startLine: 6,
      endLine: 6,
      corrected: false,
    });
  });

  it('corrects an offset using the snippet and keeps the span', () => {
    expect(alignLines(suggestion({ startLine: 2, endLine: 3, codeSnippet: '  const total = items.reduce(sum, 0);' }), file)).toEqual({
      startLine: 6,
      endLine: 7,
      corrected: true,
    });
  });

  it('picks the match closest to the reported line', () => {
    expect(alignLines(suggestion({ startLine: 8, endLine: 8, codeSnippet: 'return 1;' }), file)).toMatchObject({ startLine: 7 });
    expect(alignLines(suggestion({ startLine: 1, endLine: 1, codeSnippet: 'return 1;' }), file)).toMatchObject({ startLine: 2 });
  });

  it('matches multi-line snippets, diff markers and partial lines', () => {
    expect(alignLines(suggestion({ startLine: 1, endLine: 1, codeSnippet: '+function b() {\n+  const total = items.reduce(sum, 0);' }), file)).toEqual({
      startLine: 5,
      endLine: 6,
      corrected: true,
    });
    expect(alignLines(suggestion({ startLine: 1, endLine: 1, codeSnippet: 'items.reduce(sum, 0)' }), file)).toMatchObject({ startLine: 6 });
  });

  it('falls back to the reported lines when the snippet is not found, if they exist', () => {
    expect(alignLines(suggestion({ startLine: 3, endLine: 3, codeSnippet: 'paraphrased code' }), file)).toEqual({
      startLine: 3,
      endLine: 3,
      corrected: false,
    });
    expect(alignLines(suggestion({ startLine: 40, endLine: 41, codeSnippet: 'paraphrased code' }), file)).toBeUndefined();
    expect(alignLines(suggestion({ startLine: null, endLine: null }), file)).toBeUndefined();
  });
});

describe('alignSuggestions', () => {
  it('anchors what it can and moves the rest to General without losing it', async () => {
    const aligned = await alignSuggestions(
      [
        suggestion({ file: 'src/a.ts', startLine: 9, endLine: 9, codeSnippet: 'two' }),
        suggestion({ file: 'gone.ts', startLine: 3, endLine: 3, comment: 'Unknown file' }),
        suggestion({ file: null, startLine: null, endLine: null, comment: 'Overall' }),
      ],
      ['src/a.ts'],
      async () => 'one\ntwo\nthree\n',
    );

    expect(aligned).toEqual([
      { file: 'src/a.ts', startLine: 2, endLine: 2, title: 'T', comment: 'C', codeSnippet: 'two', corrected: true },
      { file: null, startLine: null, endLine: null, title: 'T', comment: '(`gone.ts:3`) Unknown file', codeSnippet: null, corrected: false },
      { file: null, startLine: null, endLine: null, title: 'T', comment: 'Overall', codeSnippet: null, corrected: false },
    ]);
  });
});

describe('scanSkills', () => {
  it('finds SKILL.md folders and Markdown files in the configured directories', async () => {
    const root = mkdtempSync(join(tmpdir(), 'slime-skills-'));
    try {
      mkdirSync(join(root, '.claude/skills/code-review'), { recursive: true });
      mkdirSync(join(root, '.claude/skills/empty'), { recursive: true });
      mkdirSync(join(root, 'docs/prompts'), { recursive: true });
      writeFileSync(join(root, '.claude/skills/code-review/SKILL.md'), '---\nname: team-review\ndescription: "Team rules"\n---\nBody');
      writeFileSync(join(root, 'docs/prompts/security.md'), 'No frontmatter');
      writeFileSync(join(root, 'docs/prompts/notes.txt'), 'ignored');

      const skills = await scanSkills(root, ['.claude/skills', '.codex/skills', 'docs/prompts']);

      expect(skills).toEqual([
        { name: 'team-review', description: 'Team rules', path: join(root, '.claude/skills/code-review/SKILL.md'), source: '.claude/skills' },
        { name: 'security', description: undefined, path: join(root, 'docs/prompts/security.md'), source: 'docs/prompts' },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads frontmatter fields', () => {
    expect(parseFrontmatter("---\nname: 'x'\ndescription: y: z\n---\n")).toEqual({ name: 'x', description: 'y: z' });
    expect(parseFrontmatter('# Title')).toEqual({});
  });
});

describe('prompts', () => {
  const context: PromptContext = {
    draft: {
      version: 1,
      mode: 'commits',
      baseBranch: null,
      targetBranch: null,
      baseCommit: null,
      headCommit: 'abc1234def',
      commits: [{ hash: 'abc1234def', author: 'Alice', message: 'feat: x', date: '2026-12-07T10:00:00Z' }],
      checkoutState: { didCheckout: false, originalBranch: null, stashed: false },
      viewedFiles: [],
      comments: [],
    },
    files: [{ path: 'src/a.ts', status: 'M', fallback: false }],
    diff: 'diff --git a/src/a.ts b/src/a.ts\n+new line\n',
    headRef: 'abc1234def',
    workingTreeMatches: false,
  };

  it('includes the skill, scope, files, diff and output contract in the review prompt', () => {
    const prompt = buildReviewPrompt(context, { name: 'team-review', content: 'Check null handling.' });

    expect(prompt).toContain('skill "team-review"');
    expect(prompt).toContain('Check null handling.');
    expect(prompt).toContain('- abc1234 feat: x (Alice)');
    expect(prompt).toContain('git show abc1234def:<path>');
    expect(prompt).toContain('M src/a.ts');
    expect(prompt).toContain('```diff\ndiff --git a/src/a.ts b/src/a.ts\n+new line\n```');
    expect(prompt).toMatch(/Reply with ONLY a JSON array/);
    expect(buildReviewPrompt({ ...context, workingTreeMatches: true })).toContain('checked out at the reviewed version');
  });

  it('embeds the report in the alignment prompt', () => {
    const prompt = buildAlignPrompt(context, '# Report\n```ts\ncode\n```');

    expect(prompt).toContain('````markdown\n# Report\n```ts\ncode\n```\n````');
    expect(prompt).toContain('Do not add findings of your own');
  });
});

describe('runAiCli', () => {
  const fixtures = resolve(__dirname, 'fixtures');
  const run = (cli: 'claude' | 'codex', prompt: string, extra: { signal?: AbortSignal; timeoutSeconds?: number; path?: string } = {}) => {
    const log: string[] = [];
    const result = runAiCli({
      cli,
      prompt,
      cwd: fixtures,
      override: { path: extra.path ?? join(fixtures, `fake-${cli}.mjs`), args: ['--model', 'x'], timeoutSeconds: extra.timeoutSeconds },
      onLog: (text) => log.push(text),
      signal: extra.signal,
    });
    return { result, log };
  };

  it('streams Claude Code events to the log and returns the final result', async () => {
    const { result, log } = run('claude', 'review please');

    const suggestions = parseSuggestions(await result);
    expect(suggestions.map((s) => s.title)).toEqual(['Magic value', 'Unknown file', 'Overall']);
    const output = log.join('');
    expect(output).toContain('-p --output-format stream-json --verbose --model x');
    expect(output).toContain('fake claude starting');
    expect(output).toContain('[session] model fake-model');
    expect(output).toContain('[tool] Read {"file_path":"a.ts"}');
    expect(output).toContain('[done] success');
  });

  it('reads the Codex answer from the last-message file', async () => {
    const { result, log } = run('codex', 'hello');

    expect(parseSuggestions(await result)).toEqual([
      { file: null, startLine: null, endLine: null, title: 'From codex', comment: 'prompt had 5 chars', codeSnippet: null },
    ]);
    expect(log.join('')).toContain('codex is thinking');
  });

  it('reports failures, missing executables, timeouts and cancellation', async () => {
    await expect(run('claude', 'FAKE_FAIL').result).rejects.toThrow(/exited with code 3\. .*fake failure/s);
    await expect(run('claude', 'x', { path: '/nonexistent/claude' }).result).rejects.toThrow(/was not found/);
    await expect(run('codex', 'FAKE_HANG', { timeoutSeconds: 1 }).result).rejects.toThrow(/did not finish within 1 seconds/);

    const controller = new AbortController();
    const cancelled = run('codex', 'FAKE_HANG', { signal: controller.signal });
    setTimeout(() => controller.abort(), 300);
    await expect(cancelled.result).rejects.toBeInstanceOf(CliCancelledError);
  });
});
