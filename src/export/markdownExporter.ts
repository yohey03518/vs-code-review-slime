import { extname } from 'path';
import { ChangedFile, ReviewComment, ReviewDraft } from '../types';

export interface ExportInput {
  promptTemplate: string;
  contextLines: number;
  draft: ReviewDraft;
  files: readonly ChangedFile[];
  /** Content of the reviewed version of a file, or undefined when unavailable. */
  readFile(path: string): Promise<string | undefined>;
}

export interface ExportResult {
  markdown: string;
  commentCount: number;
}

/** Human comments and approved AI suggestions; pending and dismissed AI suggestions are left out. */
export function isExportable(comment: ReviewComment): boolean {
  return comment.source === 'human' || comment.status === 'approved';
}

export async function buildReviewMarkdown(input: ExportInput): Promise<ExportResult> {
  const { draft } = input;
  const comments = draft.comments.filter(isExportable);
  const general = comments.filter((c) => c.file === null);
  const sections: string[] = [];

  if (input.promptTemplate.trim()) {
    sections.push(input.promptTemplate.trim());
  }
  sections.push(['## Review Scope', '', ...scopeLines(draft)].join('\n'));

  if (general.length > 0) {
    sections.push(['## General Comments', '', ...general.map((c) => `- ${commentText(c).replace(/\n/g, '\n  ')}`)].join('\n'));
  }

  const byFile = new Map<string, ReviewComment[]>();
  for (const comment of comments) {
    if (comment.file !== null) {
      byFile.set(comment.file, [...(byFile.get(comment.file) ?? []), comment]);
    }
  }
  const order = input.files.map((f) => f.path);
  const paths = [...byFile.keys()].sort((a, b) => rank(order, a) - rank(order, b) || a.localeCompare(b));

  if (paths.length > 0) {
    const parts = ['## File Comments'];
    for (const path of paths) {
      const lines = (await input.readFile(path))?.split('\n');
      parts.push(`### ${path}`);
      const sorted = byFile.get(path)!.sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0));
      for (const comment of sorted) {
        parts.push(fileCommentBlock(path, comment, lines, input.contextLines));
      }
    }
    sections.push(parts.join('\n\n'));
  }

  return { markdown: sections.join('\n\n') + '\n', commentCount: comments.length };
}

function scopeLines(draft: ReviewDraft): string[] {
  if (draft.mode === 'branch') {
    return [`- Branch: \`${draft.targetBranch}\` compared against \`${draft.baseBranch}\` (\`${draft.baseBranch}...${draft.targetBranch}\`)`];
  }
  return draft.commits.map((c) => `- \`${c.hash.slice(0, 7)}\` ${c.message} (${c.author})`);
}

function commentText(comment: ReviewComment): string {
  return comment.title ? `**${comment.title}**\n${comment.body}` : comment.body;
}

function fileCommentBlock(path: string, comment: ReviewComment, lines: string[] | undefined, contextLines: number): string {
  const start = comment.startLine ?? 1;
  const end = comment.endLine ?? start;
  const location = start === end ? `${path}:${start}` : `${path}:${start}-${end}`;
  const parts = [`#### \`${location}\``];

  const snippet = lines ? numberedSnippet(lines, start, end, contextLines) : comment.codeSnippet;
  if (snippet) {
    const fence = '`'.repeat(Math.max(3, longestBacktickRun(snippet) + 1));
    parts.push(`${fence}${extname(path).slice(1)}\n${snippet}\n${fence}`);
  }
  parts.push(commentText(comment));
  return parts.join('\n\n');
}

/** Lines `start`–`end` (1-based) with context; commented lines are marked with `>`. */
export function numberedSnippet(lines: readonly string[], start: number, end: number, contextLines: number): string | undefined {
  const lineCount = lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
  const from = Math.max(1, start - contextLines);
  const to = Math.min(lineCount, end + contextLines);
  if (from > to) {
    return undefined;
  }
  const width = String(to).length;
  const out: string[] = [];
  for (let n = from; n <= to; n++) {
    const marker = n >= start && n <= end ? '>' : ' ';
    out.push(`${marker} ${String(n).padStart(width)} | ${lines[n - 1]}`.trimEnd());
  }
  return out.join('\n');
}

function longestBacktickRun(text: string): number {
  return Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
}

function rank(order: readonly string[], path: string): number {
  const index = order.indexOf(path);
  return index === -1 ? order.length : index;
}
