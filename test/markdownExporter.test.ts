import { describe, expect, it } from 'vitest';
import { buildReviewMarkdown, numberedSnippet } from '../src/export/markdownExporter';
import { ReviewComment, ReviewDraft } from '../src/types';

function comment(overrides: Partial<ReviewComment>): ReviewComment {
  return {
    id: 'id',
    file: null,
    startLine: null,
    endLine: null,
    source: 'human',
    status: 'approved',
    body: 'body',
    createdAt: '2026-12-07T10:00:00Z',
    ...overrides,
  };
}

function draft(overrides: Partial<ReviewDraft>): ReviewDraft {
  return {
    version: 1,
    mode: 'commits',
    baseBranch: null,
    targetBranch: null,
    baseCommit: null,
    headCommit: 'abc1234def',
    commits: [{ hash: 'abc1234def', author: 'Alice', message: 'feat: add order check', date: '2026-12-07T10:00:00Z' }],
    checkoutState: { didCheckout: false, originalBranch: null, stashed: false },
    viewedFiles: [],
    comments: [],
    ...overrides,
  };
}

const source = Array.from({ length: 10 }, (_, i) => `code ${i + 1}`).join('\n') + '\n';

describe('numberedSnippet', () => {
  it('marks the commented lines and clamps context to the file', () => {
    expect(numberedSnippet(source.split('\n'), 9, 10, 2)).toBe(
      ['   7 | code 7', '   8 | code 8', '>  9 | code 9', '> 10 | code 10'].join('\n'),
    );
  });
});

describe('buildReviewMarkdown', () => {
  it('exports prompt, scope, general and per-file comments', async () => {
    const result = await buildReviewMarkdown({
      promptTemplate: 'Polish this.',
      contextLines: 1,
      draft: draft({
        comments: [
          comment({ id: '1', file: 'src/b.ts', startLine: 4, endLine: 5, body: 'Second file' }),
          comment({ id: '2', body: 'Overall looks fine' }),
          comment({ id: '3', file: 'src/a.ts', startLine: 2, endLine: 2, body: 'Rename this' }),
        ],
      }),
      files: [
        { path: 'src/a.ts', status: 'M', fallback: false },
        { path: 'src/b.ts', status: 'M', fallback: false },
      ],
      readFile: async () => source,
    });

    expect(result.commentCount).toBe(3);
    expect(result.markdown).toBe(`Polish this.

## Review Scope

- \`abc1234\` feat: add order check (Alice)

## General Comments

- Overall looks fine

## File Comments

### src/a.ts

#### \`src/a.ts:2\`

\`\`\`ts
  1 | code 1
> 2 | code 2
  3 | code 3
\`\`\`

Rename this

### src/b.ts

#### \`src/b.ts:4-5\`

\`\`\`ts
  3 | code 3
> 4 | code 4
> 5 | code 5
  6 | code 6
\`\`\`

Second file
`);
  });

  it('leaves out pending and dismissed AI suggestions but keeps approved ones', async () => {
    const result = await buildReviewMarkdown({
      promptTemplate: '',
      contextLines: 0,
      draft: draft({
        mode: 'branch',
        baseBranch: 'main',
        targetBranch: 'feature/x',
        commits: [],
        comments: [
          comment({ id: '1', source: 'ai', status: 'pending', body: 'pending' }),
          comment({ id: '2', source: 'ai', status: 'dismissed', body: 'dismissed' }),
          comment({ id: '3', source: 'ai', status: 'approved', title: 'Null check', body: 'approved' }),
        ],
      }),
      files: [],
      readFile: async () => undefined,
    });

    expect(result.commentCount).toBe(1);
    expect(result.markdown).toBe(`## Review Scope

- Branch: \`feature/x\` compared against \`main\` (\`main...feature/x\`)

## General Comments

- **Null check**
  approved
`);
  });

  it('falls back to the stored snippet and widens the fence around backticks', async () => {
    const result = await buildReviewMarkdown({
      promptTemplate: '',
      contextLines: 3,
      draft: draft({
        comments: [comment({ file: 'README.md', startLine: 3, endLine: 3, body: 'Typo', codeSnippet: '```js' })],
      }),
      files: [],
      readFile: async () => undefined,
    });

    expect(result.markdown).toContain('````md\n```js\n````');
  });
});
