import { realpathSync } from 'fs';
import { isAbsolute, join, relative, sep } from 'path';
import * as vscode from 'vscode';
import { getConfig } from '../config';
import { resolveCommitsDiff, resolveRangeDiff } from '../git/diffResolver';
import { GitService } from '../git/gitService';
import { ChangedFile, CheckoutState, ReviewComment, ReviewDraft, ResolvedDiff } from '../types';
import { parseVirtualUri, virtualUri } from '../uris';
import { parseDraft, readDraftText, removeDraft, serializeDraft, writeDraftText } from './draftStore';

export type SessionEvent =
  | { type: 'reset' }
  | { type: 'viewed' }
  | { type: 'commentAdded' | 'commentUpdated' | 'commentRemoved'; comment: ReviewComment };

/** The single in-progress review of this repository, persisted to the draft file on every change. */
export class ReviewSession implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<SessionEvent>();
  readonly onDidChange = this.emitter.event;

  private state?: { draft: ReviewDraft; resolved: ResolvedDiff };
  private lastWritten?: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(readonly git: GitService) {}

  dispose(): void {
    this.emitter.dispose();
  }

  get isActive(): boolean {
    return this.state !== undefined;
  }

  get draft(): ReviewDraft {
    if (!this.state) {
      throw new Error('No active review');
    }
    return this.state.draft;
  }

  get resolved(): ResolvedDiff {
    if (!this.state) {
      throw new Error('No active review');
    }
    return this.state.resolved;
  }

  get files(): readonly ChangedFile[] {
    return this.state?.resolved.files ?? [];
  }

  get comments(): readonly ReviewComment[] {
    return this.state?.draft.comments ?? [];
  }

  /** Draft path relative to the repository root. */
  get draftRelativePath(): string {
    return getConfig().draftFilePath.split(sep).join('/');
  }

  get draftPath(): string {
    return join(this.git.root, getConfig().draftFilePath);
  }

  async start(draft: ReviewDraft): Promise<void> {
    const resolved = await this.resolve(draft);
    this.state = { draft, resolved };
    await this.save();
    this.emitter.fire({ type: 'reset' });
  }

  /** Loads the draft file. Returns false when there is none. */
  async restore(): Promise<boolean> {
    const text = await readDraftText(this.draftPath);
    if (text === undefined) {
      if (this.state) {
        this.state = undefined;
        this.emitter.fire({ type: 'reset' });
      }
      return false;
    }
    const draft = parseDraft(text);
    const resolved = await this.resolve(draft);
    this.state = { draft, resolved };
    this.lastWritten = text;
    this.emitter.fire({ type: 'reset' });
    return true;
  }

  /** Reloads when the draft file was edited outside of this session. */
  async reloadIfChangedExternally(): Promise<void> {
    await this.writeQueue;
    const text = await readDraftText(this.draftPath);
    if (text !== undefined && text !== this.lastWritten) {
      await this.restore();
    }
  }

  async clear(): Promise<void> {
    this.state = undefined;
    this.lastWritten = undefined;
    await this.writeQueue;
    await removeDraft(this.draftPath);
    this.emitter.fire({ type: 'reset' });
  }

  // --- files ---

  isViewed(path: string): boolean {
    return this.state?.draft.viewedFiles.includes(path) ?? false;
  }

  async setViewed(path: string, viewed: boolean): Promise<void> {
    const draft = this.draft;
    const others = draft.viewedFiles.filter((p) => p !== path);
    draft.viewedFiles = viewed ? [...others, path] : others;
    await this.save();
    this.emitter.fire({ type: 'viewed' });
  }

  nextUnviewedFile(after?: string): ChangedFile | undefined {
    const files = this.files;
    const start = after ? files.findIndex((f) => f.path === after) + 1 : 0;
    return [...files.slice(start), ...files.slice(0, start)].find((f) => !this.isViewed(f.path));
  }

  findFile(path: string): ChangedFile | undefined {
    return this.files.find((f) => f.path === path);
  }

  leftUri(file: ChangedFile): vscode.Uri {
    return virtualUri(file.oldPath ?? file.path, this.resolved.baseRef, 'left');
  }

  /** The local file in checkout mode, a git snapshot otherwise. */
  rightUri(file: ChangedFile): vscode.Uri {
    if (this.draft.checkoutState.didCheckout && file.status !== 'D') {
      return this.localUri(file);
    }
    return virtualUri(file.path, this.resolved.headRef, 'right');
  }

  localUri(file: ChangedFile): vscode.Uri {
    return vscode.Uri.file(join(this.git.root, file.path));
  }

  /** The document comments are anchored to: the new version, or the old one for deleted files. */
  commentUri(file: ChangedFile): vscode.Uri {
    return file.status === 'D' ? this.leftUri(file) : this.rightUri(file);
  }

  canCommentOn(uri: vscode.Uri): boolean {
    const file = this.fileFromUri(uri);
    return file !== undefined && this.commentUri(file).toString() === uri.toString();
  }

  /** The changed file shown by a review snapshot URI or a local file URI. */
  fileFromUri(uri: vscode.Uri): ChangedFile | undefined {
    if (!this.state) {
      return undefined;
    }
    const virtual = parseVirtualUri(uri);
    if (virtual) {
      const { baseRef, headRef } = this.state.resolved;
      if (virtual.side === 'left') {
        return virtual.ref === baseRef ? this.files.find((f) => (f.oldPath ?? f.path) === virtual.path) : undefined;
      }
      return virtual.ref === headRef ? this.findFile(virtual.path) : undefined;
    }
    if (uri.scheme !== 'file') {
      return undefined;
    }
    const path = this.toRepoRelative(uri.fsPath);
    return path === undefined ? undefined : this.findFile(path);
  }

  /** Content of the reviewed version of a file (the old version for deleted files). */
  async readReviewedFile(path: string): Promise<string | undefined> {
    const file = this.findFile(path);
    if (file?.status === 'D') {
      return this.git.showFile(this.resolved.baseRef, file.oldPath ?? file.path);
    }
    return this.git.showFile(this.resolved.headRef, path);
  }

  // --- comments ---

  async addComment(comment: ReviewComment): Promise<void> {
    this.draft.comments.push(comment);
    await this.save();
    this.emitter.fire({ type: 'commentAdded', comment });
  }

  /** Removes the comments matching `remove` and appends `added` in one step. */
  async replaceComments(remove: (comment: ReviewComment) => boolean, added: readonly ReviewComment[]): Promise<void> {
    const draft = this.draft;
    draft.comments = [...draft.comments.filter((c) => !remove(c)), ...added];
    await this.save();
    this.emitter.fire({ type: 'reset' });
  }

  async updateComment(id: string, patch: Partial<Omit<ReviewComment, 'id'>>): Promise<void> {
    const comment = this.draft.comments.find((c) => c.id === id);
    if (!comment) {
      return;
    }
    Object.assign(comment, patch);
    await this.save();
    this.emitter.fire({ type: 'commentUpdated', comment });
  }

  async removeComment(id: string): Promise<void> {
    const draft = this.draft;
    const comment = draft.comments.find((c) => c.id === id);
    if (!comment) {
      return;
    }
    draft.comments = draft.comments.filter((c) => c.id !== id);
    await this.save();
    this.emitter.fire({ type: 'commentRemoved', comment });
  }

  /** Comments shown in the UI for a file (null for general comments); dismissed ones are hidden. */
  visibleComments(file: string | null): ReviewComment[] {
    return this.comments.filter((c) => c.file === file && c.status !== 'dismissed');
  }

  // --- checkout ---

  async updateCheckoutState(checkoutState: CheckoutState): Promise<void> {
    this.draft.checkoutState = checkoutState;
    await this.save();
    this.emitter.fire({ type: 'reset' });
  }

  private resolve(draft: ReviewDraft): Promise<ResolvedDiff> {
    if (draft.mode === 'branch') {
      if (!draft.baseCommit) {
        throw new Error('Review draft has no base commit');
      }
      return resolveRangeDiff(this.git.raw, draft.baseCommit, draft.headCommit);
    }
    return resolveCommitsDiff(
      this.git.raw,
      draft.commits.map((c) => c.hash),
    );
  }

  private save(): Promise<void> {
    const text = serializeDraft(this.draft);
    const path = this.draftPath;
    this.lastWritten = text;
    this.writeQueue = this.writeQueue.catch(() => undefined).then(() => writeDraftText(path, text));
    return this.writeQueue;
  }

  private toRepoRelative(fsPath: string): string | undefined {
    for (const candidate of [fsPath, tryRealpath(fsPath)]) {
      const rel = relative(this.git.root, candidate);
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
        return rel.split(sep).join('/');
      }
    }
    return undefined;
  }
}

function tryRealpath(fsPath: string): string {
  try {
    return realpathSync.native(fsPath);
  } catch {
    return fsPath;
  }
}
