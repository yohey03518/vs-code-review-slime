import { posix } from 'path';
import * as vscode from 'vscode';
import { getConfig } from '../config';
import { Services } from '../services';
import { ChangedFile, ReviewComment } from '../types';

export async function openFileDiff(services: Services, file: ChangedFile, selection?: vscode.Range): Promise<void> {
  const { session } = services;
  const options: vscode.TextDocumentShowOptions = { preview: true, selection };
  await vscode.commands.executeCommand(
    'vscode.diff',
    session.leftUri(file),
    session.rightUri(file),
    `${posix.basename(file.path)} (Review)`,
    options,
  );
}

interface ActiveReviewFile {
  file: ChangedFile;
  isDiff: boolean;
}

/** The changed file shown in the active editor tab, if any. */
export function activeReviewFile(services: Services): ActiveReviewFile | undefined {
  const { session } = services;
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (input instanceof vscode.TabInputTextDiff) {
    const file = session.fileFromUri(input.modified) ?? session.fileFromUri(input.original);
    return file && { file, isDiff: true };
  }
  if (input instanceof vscode.TabInputText) {
    const file = session.fileFromUri(input.uri);
    return file && { file, isDiff: false };
  }
  return undefined;
}

/** Switches the active review file between the side-by-side diff and the single local file. */
export async function toggleDiffView(services: Services): Promise<void> {
  const active = activeReviewFile(services);
  if (!active) {
    return;
  }
  const selection = vscode.window.activeTextEditor?.selection;
  if (!active.isDiff) {
    await openFileDiff(services, active.file, selection);
    return;
  }
  const local = services.session.localUri(active.file);
  try {
    await vscode.workspace.fs.stat(local);
  } catch {
    void vscode.window.showWarningMessage(`"${active.file.path}" does not exist in your working tree.`);
    return;
  }
  await vscode.window.showTextDocument(local, { selection, preview: true });
}

export async function setViewed(services: Services, file: ChangedFile, viewed: boolean): Promise<void> {
  const { session } = services;
  await session.setViewed(file.path, viewed);
  if (viewed && getConfig().autoAdvanceToNextFile) {
    const next = session.nextUnviewedFile(file.path);
    if (next) {
      await openFileDiff(services, next);
    }
  }
}

export async function setActiveFileViewed(services: Services, viewed: boolean): Promise<void> {
  const active = activeReviewFile(services);
  if (active) {
    await setViewed(services, active.file, viewed);
  }
}

/** Opens the diff of a comment's file with the commented lines selected and its thread expanded. */
export async function revealComment(services: Services, comment: ReviewComment): Promise<void> {
  const file = comment.file === null ? undefined : services.session.findFile(comment.file);
  if (!file) {
    void vscode.window.showWarningMessage(`"${comment.file}" is not part of this review.`);
    return;
  }
  const start = Math.max((comment.startLine ?? 1) - 1, 0);
  const end = Math.max((comment.endLine ?? comment.startLine ?? 1) - 1, start);
  await openFileDiff(services, file, new vscode.Range(start, 0, end, Number.MAX_SAFE_INTEGER));
  services.comments.expand(comment.id);
}
