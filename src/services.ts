import * as vscode from 'vscode';
import { ReviewCommentController } from './comments/commentController';
import { GitService } from './git/gitService';
import { ChangedFilesTree, FileTreeNode } from './providers/changedFilesTree';
import { CommentsTree, CommentTreeNode } from './providers/commentsTree';
import { ReviewSession } from './session/reviewSession';

export interface Services {
  context: vscode.ExtensionContext;
  git: GitService;
  session: ReviewSession;
  comments: ReviewCommentController;
  filesTree: ChangedFilesTree;
  filesView: vscode.TreeView<FileTreeNode>;
  commentsTree: CommentsTree;
  commentsView: vscode.TreeView<CommentTreeNode>;
  /** The "Code Review AI" output panel. */
  aiOutput: vscode.OutputChannel;
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
