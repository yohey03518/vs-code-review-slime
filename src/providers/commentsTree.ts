import * as vscode from 'vscode';
import { ReviewSession } from '../session/reviewSession';
import { ReviewComment } from '../types';

export type CommentFilter = 'all' | 'pendingAi' | 'accepted';

export const COMMENT_FILTER_LABELS: Record<CommentFilter, string> = {
  all: 'All',
  pendingAi: 'Pending AI suggestions',
  accepted: 'Accepted AI suggestions and human comments',
};

export type CommentTreeNode =
  | { kind: 'general' }
  | { kind: 'file'; path: string }
  | { kind: 'comment'; comment: ReviewComment };

export class CommentsTree implements vscode.TreeDataProvider<CommentTreeNode> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  filter: CommentFilter = 'all';

  constructor(private readonly session: ReviewSession) {}

  refresh(): void {
    this.emitter.fire();
  }

  getChildren(node?: CommentTreeNode): CommentTreeNode[] {
    if (!this.session.isActive) {
      return [];
    }
    if (!node) {
      const order = this.session.files.map((f) => f.path);
      const paths = [...new Set(this.filtered().flatMap((c) => (c.file === null ? [] : [c.file])))];
      paths.sort((a, b) => rank(order, a) - rank(order, b) || a.localeCompare(b));
      return [{ kind: 'general' }, ...paths.map((path): CommentTreeNode => ({ kind: 'file', path }))];
    }
    if (node.kind === 'comment') {
      return [];
    }
    const file = node.kind === 'general' ? null : node.path;
    return this.filtered()
      .filter((c) => c.file === file)
      .sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0))
      .map((comment) => ({ kind: 'comment', comment }));
  }

  getTreeItem(node: CommentTreeNode): vscode.TreeItem {
    if (node.kind === 'general') {
      const item = new vscode.TreeItem('General', vscode.TreeItemCollapsibleState.Expanded);
      item.id = 'general';
      item.iconPath = new vscode.ThemeIcon('globe');
      item.description = countLabel(this.getChildren(node).length);
      item.contextValue = 'generalGroup';
      item.tooltip = 'Comments that are not tied to a specific line';
      return item;
    }
    if (node.kind === 'file') {
      const item = new vscode.TreeItem(node.path, vscode.TreeItemCollapsibleState.Expanded);
      item.id = `file:${node.path}`;
      item.resourceUri = vscode.Uri.file(`${this.session.git.root}/${node.path}`);
      item.iconPath = vscode.ThemeIcon.File;
      item.description = countLabel(this.getChildren(node).length);
      item.contextValue = 'fileGroup';
      return item;
    }

    const { comment } = node;
    const item = new vscode.TreeItem(summary(comment), vscode.TreeItemCollapsibleState.None);
    item.id = `comment:${comment.id}`;
    item.description = [lineLabel(comment), statusLabel(comment)].filter(Boolean).join(' · ');
    item.iconPath = commentIcon(comment);
    item.contextValue = commentContext(comment);
    item.tooltip = new vscode.MarkdownString(comment.title ? `**${comment.title}**\n\n${comment.body}` : comment.body);
    if (comment.file !== null) {
      item.command = { command: 'codeReview.revealComment', title: 'Reveal Comment', arguments: [comment] };
    }
    return item;
  }

  private filtered(): ReviewComment[] {
    return this.session.comments.filter((c) => {
      if (c.status === 'dismissed') {
        return false;
      }
      switch (this.filter) {
        case 'pendingAi':
          return c.source === 'ai' && c.status === 'pending';
        case 'accepted':
          return c.source === 'human' || c.status === 'approved';
        default:
          return true;
      }
    });
  }
}

/** `comment` for human comments, `comment.ai.pending` / `comment.ai.approved` for AI suggestions. */
export function commentContext(comment: ReviewComment): string {
  return comment.source === 'ai' ? `comment.ai.${comment.status}` : 'comment';
}

function summary(comment: ReviewComment): string {
  return comment.title || comment.body.split('\n')[0];
}

function lineLabel(comment: ReviewComment): string | undefined {
  if (comment.startLine === null) {
    return undefined;
  }
  return comment.endLine !== null && comment.endLine !== comment.startLine
    ? `L${comment.startLine}-${comment.endLine}`
    : `L${comment.startLine}`;
}

function statusLabel(comment: ReviewComment): string | undefined {
  if (comment.source !== 'ai') {
    return undefined;
  }
  return comment.status === 'pending' ? 'AI · pending' : 'AI · accepted';
}

function commentIcon(comment: ReviewComment): vscode.ThemeIcon {
  if (comment.source !== 'ai') {
    return new vscode.ThemeIcon('comment');
  }
  return comment.status === 'pending'
    ? new vscode.ThemeIcon('sparkle', new vscode.ThemeColor('editorWarning.foreground'))
    : new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
}

function countLabel(count: number): string {
  return count === 0 ? '' : String(count);
}

function rank(order: readonly string[], path: string): number {
  const index = order.indexOf(path);
  return index === -1 ? order.length : index;
}
