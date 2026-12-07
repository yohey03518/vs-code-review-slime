import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { commentContext } from '../providers/commentsTree';
import { ReviewSession } from '../session/reviewSession';
import { ReviewComment } from '../types';

const AUTHORS: Record<ReviewComment['source'], vscode.CommentAuthorInformation> = {
  human: { name: 'Reviewer' },
  ai: { name: 'AI Suggestion' },
};

/** A review comment rendered in a native comment thread. Each thread holds exactly one note. */
class ReviewNote implements vscode.Comment {
  body: string | vscode.MarkdownString;
  mode = vscode.CommentMode.Preview;
  author: vscode.CommentAuthorInformation;
  contextValue: string;
  label?: string;
  timestamp: Date;

  constructor(public data: ReviewComment) {
    this.body = displayBody(data);
    this.author = AUTHORS[data.source];
    this.contextValue = commentContext(data);
    this.label = data.source === 'ai' ? (data.status === 'pending' ? 'Pending' : 'Accepted') : undefined;
    this.timestamp = new Date(data.createdAt);
  }

  get id(): string {
    return this.data.id;
  }
}

function displayBody(comment: ReviewComment): vscode.MarkdownString {
  return new vscode.MarkdownString(comment.title ? `**${comment.title}**\n\n${comment.body}` : comment.body);
}

/** Mirrors the session's file comments into native comment threads and handles inline editing. */
export class ReviewCommentController implements vscode.Disposable {
  private readonly controller = vscode.comments.createCommentController('codeReviewSlime', 'Code Review');
  private readonly threads = new Map<string, vscode.CommentThread>();
  private readonly subscription: vscode.Disposable;

  constructor(private readonly session: ReviewSession) {
    this.controller.options = {
      prompt: 'Add a review comment',
      placeHolder: 'Review comment (Markdown supported)',
    };
    this.controller.commentingRangeProvider = {
      provideCommentingRanges: (document) =>
        session.canCommentOn(document.uri) ? [new vscode.Range(0, 0, Math.max(document.lineCount - 1, 0), 0)] : [],
    };
    this.subscription = session.onDidChange((event) => {
      switch (event.type) {
        case 'reset':
          this.rebuild();
          break;
        case 'commentAdded':
          if (!this.threads.has(event.comment.id)) {
            this.createThread(event.comment);
          }
          break;
        case 'commentUpdated':
          this.refreshThread(event.comment);
          break;
        case 'commentRemoved':
          this.disposeThread(event.comment.id);
          break;
      }
    });
    this.rebuild();
  }

  dispose(): void {
    this.subscription.dispose();
    this.controller.dispose();
  }

  /** Handler of the "Add Comment" button of a new thread. */
  async create(reply: vscode.CommentReply): Promise<void> {
    const { thread } = reply;
    const body = reply.text.trim();
    const file = this.session.fileFromUri(thread.uri);
    if (!body || !file) {
      thread.dispose();
      return;
    }
    const range = thread.range ?? new vscode.Range(0, 0, 0, 0);
    const document = await vscode.workspace.openTextDocument(thread.uri);
    const comment: ReviewComment = {
      id: randomUUID(),
      file: file.path,
      startLine: range.start.line + 1,
      endLine: range.end.line + 1,
      source: 'human',
      status: 'approved',
      body,
      codeSnippet: document.getText(new vscode.Range(range.start.line, 0, range.end.line, Number.MAX_SAFE_INTEGER)),
      createdAt: new Date().toISOString(),
    };
    this.adopt(thread, comment);
    await this.session.addComment(comment);
  }

  edit(note: ReviewNote): void {
    note.body = note.data.body;
    note.mode = vscode.CommentMode.Editing;
    this.rerender(note);
  }

  cancelEdit(note: ReviewNote): void {
    note.body = displayBody(note.data);
    note.mode = vscode.CommentMode.Preview;
    this.rerender(note);
  }

  /** Saving an edited AI suggestion also accepts it. */
  async saveEdit(note: ReviewNote): Promise<void> {
    const body = (typeof note.body === 'string' ? note.body : note.body.value).trim();
    if (!body) {
      this.cancelEdit(note);
      return;
    }
    await this.session.updateComment(note.id, { body, status: 'approved' });
  }

  async delete(note: ReviewNote): Promise<void> {
    await this.session.removeComment(note.id);
  }

  async approve(note: ReviewNote): Promise<void> {
    await this.session.updateComment(note.id, { status: 'approved' });
  }

  async dismiss(note: ReviewNote): Promise<void> {
    await this.session.updateComment(note.id, { status: 'dismissed' });
  }

  expand(id: string): void {
    const thread = this.threads.get(id);
    if (thread) {
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    }
  }

  private rebuild(): void {
    for (const thread of this.threads.values()) {
      thread.dispose();
    }
    this.threads.clear();
    for (const comment of this.session.comments) {
      this.createThread(comment);
    }
  }

  private createThread(comment: ReviewComment): void {
    const file = comment.file === null ? undefined : this.session.findFile(comment.file);
    if (!file || comment.status === 'dismissed') {
      return;
    }
    const start = Math.max((comment.startLine ?? 1) - 1, 0);
    const end = Math.max((comment.endLine ?? comment.startLine ?? 1) - 1, start);
    const thread = this.controller.createCommentThread(
      this.session.commentUri(file),
      new vscode.Range(start, 0, end, 0),
      [],
    );
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
    this.adopt(thread, comment);
  }

  private adopt(thread: vscode.CommentThread, comment: ReviewComment): void {
    thread.canReply = false;
    thread.label = comment.source === 'ai' ? 'AI suggestion' : 'Review comment';
    thread.comments = [new ReviewNote(comment)];
    this.threads.set(comment.id, thread);
  }

  private refreshThread(comment: ReviewComment): void {
    if (comment.status === 'dismissed') {
      this.disposeThread(comment.id);
      return;
    }
    const thread = this.threads.get(comment.id);
    if (thread) {
      this.adopt(thread, comment);
    } else {
      this.createThread(comment);
    }
  }

  private disposeThread(id: string): void {
    this.threads.get(id)?.dispose();
    this.threads.delete(id);
  }

  private rerender(note: ReviewNote): void {
    const thread = this.threads.get(note.id);
    if (thread) {
      thread.comments = [note];
    }
  }
}
