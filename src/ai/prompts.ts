import { ChangedFile, ReviewDraft } from '../types';

export interface PromptContext {
  draft: ReviewDraft;
  files: readonly ChangedFile[];
  diff: string;
  /** Commit whose content is the reviewed (new) version of every file. */
  headRef: string;
  /** Whether the working directory is checked out at `headRef`. */
  workingTreeMatches: boolean;
}

export const MAX_DIFF_CHARS = 400_000;

const OUTPUT_CONTRACT = `## Output format

Reply with ONLY a JSON array, without any prose and without a Markdown code fence. This overrides any other
output format requested above. Each element describes one suggestion:

[
  {
    "file": "src/services/order.ts",
    "startLine": 42,
    "endLine": 50,
    "title": "Short summary of the issue",
    "comment": "What is wrong and how to fix it.",
    "codeSnippet": "const total = order.items.reduce(...)"
  }
]

Rules:
- "file" is the repository-relative path exactly as written in the changed file list.
- "startLine" and "endLine" are 1-based line numbers in the NEW version of the file.
- "codeSnippet" is a verbatim copy of the line at "startLine" in the new version (at most 3 lines, without
  diff markers). It is used to correct line numbers, so copy it exactly.
- For feedback that is not about a specific line (overall design, cross-file concerns), set "file",
  "startLine", "endLine" and "codeSnippet" to null.
- Reply with [] when there is nothing to report.`;

const DEFAULT_REVIEW_GUIDANCE = `Review the change for correctness bugs, unhandled edge cases, security problems, and maintainability issues
that matter. Do not comment on formatting or on code that the change did not touch. Prefer a few well-founded
findings over many speculative ones.`;

/** Prompt for a fresh AI review of the selected range (F1). */
export function buildReviewPrompt(context: PromptContext, skill?: { name: string; content: string }): string {
  const instructions = skill
    ? `Follow these review instructions (skill "${skill.name}"):\n\n${skill.content.trim()}`
    : DEFAULT_REVIEW_GUIDANCE;
  return [
    'You are reviewing a code change. Do not modify any files.',
    instructions,
    ...changeSections(context),
    OUTPUT_CONTRACT,
  ].join('\n\n');
}

/** Prompt that converts an existing free-form review report into anchored suggestions (F2). */
export function buildAlignPrompt(context: PromptContext, report: string): string {
  return [
    'Below is a code review report that was written for the change described afterwards. Convert it into structured suggestions. Do not modify any files.',
    'Keep every point of the report: one suggestion per point, preserving its meaning and wording. Do not add findings of your own and do not drop any. Work out the file and lines each point refers to from the diff.',
    `## Review report\n\n${fenced(report.trim(), 'markdown')}`,
    ...changeSections(context),
    OUTPUT_CONTRACT,
  ].join('\n\n');
}

function changeSections(context: PromptContext): string[] {
  const { draft, files, headRef } = context;
  const scope =
    draft.mode === 'branch'
      ? [`Branch \`${draft.targetBranch}\` compared against \`${draft.baseBranch}\`.`]
      : [
          'Only these commits are under review; other commits in between are not part of the change:',
          ...draft.commits.map((c) => `- ${c.hash.slice(0, 7)} ${c.message} (${c.author})`),
        ];
  const fullFiles = context.workingTreeMatches
    ? 'The working directory is checked out at the reviewed version, so you can read the full files for context.'
    : `The working directory may differ from the reviewed version. To read a full file as reviewed, run \`git show ${headRef}:<path>\`.`;

  let diff = context.diff;
  let truncated = '';
  if (diff.length > MAX_DIFF_CHARS) {
    diff = diff.slice(0, MAX_DIFF_CHARS);
    truncated = '\n\nThe diff was truncated because of its size. Read the remaining files yourself as described above.';
  }

  return [
    `## Review scope\n\n${scope.join('\n')}\n\n${fullFiles}`,
    `## Changed files\n\n${files.map((f) => `${f.status} ${f.path}`).join('\n')}`,
    `## Diff\n\n${fenced(diff.trimEnd(), 'diff')}${truncated}`,
  ];
}

function fenced(text: string, language: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}
