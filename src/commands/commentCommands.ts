import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { buildReviewMarkdown } from '../export/markdownExporter';
import { getConfig } from '../config';
import { COMMENT_FILTER_LABELS, CommentFilter, CommentTreeNode } from '../providers/commentsTree';
import { Services } from '../services';
import { ReviewComment } from '../types';

/** Input boxes are single-line; line breaks of an existing body are shown as this marker. */
const LINE_BREAK = ' ⏎ ';

export async function addGeneralComment(services: Services): Promise<void> {
  const body = await vscode.window.showInputBox({
    title: 'Add General Comment',
    prompt: 'A comment about the change as a whole, not tied to a specific line',
    ignoreFocusOut: true,
  });
  if (!body?.trim()) {
    return;
  }
  const comment: ReviewComment = {
    id: randomUUID(),
    file: null,
    startLine: null,
    endLine: null,
    source: 'human',
    status: 'approved',
    body: body.trim(),
    createdAt: new Date().toISOString(),
  };
  await services.session.addComment(comment);
}

/** Edits a comment from the comments view. Saving an edited AI suggestion also accepts it. */
export async function editCommentItem(services: Services, node: CommentTreeNode): Promise<void> {
  if (node.kind !== 'comment') {
    return;
  }
  const { comment } = node;
  const body = await vscode.window.showInputBox({
    title: 'Edit Comment',
    value: comment.body.split('\n').join(LINE_BREAK),
    ignoreFocusOut: true,
  });
  if (!body?.trim()) {
    return;
  }
  await services.session.updateComment(comment.id, { body: body.trim().split(LINE_BREAK).join('\n'), status: 'approved' });
}

export async function deleteCommentItem(services: Services, node: CommentTreeNode): Promise<void> {
  if (node.kind !== 'comment') {
    return;
  }
  const choice = await vscode.window.showWarningMessage('Delete this comment?', { modal: true }, 'Delete');
  if (choice) {
    await services.session.removeComment(node.comment.id);
  }
}

export async function filterComments(services: Services): Promise<void> {
  const { commentsTree, commentsView } = services;
  const filters = Object.keys(COMMENT_FILTER_LABELS) as CommentFilter[];
  const choice = await vscode.window.showQuickPick(
    filters.map((filter) => ({
      label: COMMENT_FILTER_LABELS[filter],
      description: filter === commentsTree.filter ? 'current' : undefined,
      filter,
    })),
    { title: 'Filter Comments' },
  );
  if (!choice) {
    return;
  }
  commentsTree.filter = choice.filter;
  commentsView.description = choice.filter === 'all' ? undefined : choice.label;
  commentsTree.refresh();
}

export async function copyReviewMarkdown(services: Services): Promise<void> {
  const { session } = services;
  const config = getConfig();
  const { markdown, commentCount } = await buildReviewMarkdown({
    promptTemplate: config.exportPromptTemplate,
    contextLines: config.exportContextLines,
    draft: session.draft,
    files: session.files,
    readFile: (path) => session.readReviewedFile(path),
  });
  if (commentCount === 0) {
    void vscode.window.showWarningMessage('There are no comments to export yet.');
    return;
  }
  await vscode.env.clipboard.writeText(markdown);
  void vscode.window.showInformationMessage(
    `Copied the review Markdown (${commentCount} comment${commentCount === 1 ? '' : 's'}) to the clipboard.`,
  );
}
