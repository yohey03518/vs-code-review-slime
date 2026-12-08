import * as vscode from 'vscode';
import { ReviewCommentController } from './comments/commentController';
import {
  approveCommentItem,
  dismissCommentItem,
  importAiReport,
  isImportDocument,
  parseImportedReport,
  runAiReview,
} from './commands/aiCommands';
import { addGeneralComment, copyReviewMarkdown, deleteCommentItem, editCommentItem, filterComments } from './commands/commentCommands';
import { activeReviewFile, openFileDiff, revealComment, setActiveFileViewed, setViewed, toggleDiffView } from './commands/navigation';
import { finishReview, startReview } from './commands/reviewCommands';
import { GitService } from './git/gitService';
import { ChangedFilesTree, FileViewMode } from './providers/changedFilesTree';
import { CommentsTree } from './providers/commentsTree';
import { GitContentProvider } from './providers/gitContentProvider';
import { errorMessage, Services } from './services';
import { ReviewSession } from './session/reviewSession';
import { GIT_SCHEME } from './uris';

const VIEW_MODE_KEY = 'codeReview.fileViewMode';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  const root = folder && (await GitService.discoverRoot(folder.uri.fsPath));
  if (!root) {
    context.subscriptions.push(
      vscode.commands.registerCommand('codeReview.startReview', () =>
        vscode.window.showErrorMessage('Code Review needs a workspace folder inside a git repository.'),
      ),
    );
    return;
  }

  const git = new GitService(root);
  const session = new ReviewSession(git);
  const filesTree = new ChangedFilesTree(session);
  filesTree.viewMode = context.workspaceState.get<FileViewMode>(VIEW_MODE_KEY, 'tree');
  const commentsTree = new CommentsTree(session);
  const filesView = vscode.window.createTreeView('codeReview.files', { treeDataProvider: filesTree });
  const commentsView = vscode.window.createTreeView('codeReview.comments', { treeDataProvider: commentsTree });
  const comments = new ReviewCommentController(session);
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusBar.command = 'codeReview.finishReview';

  const aiOutput = vscode.window.createOutputChannel('Code Review AI');

  const services: Services = { context, git, session, comments, filesTree, filesView, commentsTree, commentsView, aiOutput };

  const refreshUi = () => {
    filesTree.refresh();
    commentsTree.refresh();
    updateViewChrome(services, statusBar);
    updateContextKeys(services);
  };

  const register = (id: string, handler: (...args: any[]) => unknown) =>
    vscode.commands.registerCommand(id, async (...args: unknown[]) => {
      try {
        await handler(...args);
      } catch (e) {
        void vscode.window.showErrorMessage(`Code Review: ${errorMessage(e)}`);
      }
    });

  const setViewMode = async (mode: FileViewMode) => {
    filesTree.viewMode = mode;
    await context.workspaceState.update(VIEW_MODE_KEY, mode);
    refreshUi();
  };
  const setHideViewed = (hide: boolean) => {
    filesTree.hideViewed = hide;
    refreshUi();
  };

  const draftWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(root), session.draftRelativePath),
  );
  const reloadDraft = () =>
    session.reloadIfChangedExternally().catch((e) => {
      void vscode.window.showWarningMessage(`Code Review: could not reload the review draft: ${errorMessage(e)}`);
    });

  context.subscriptions.push(
    session,
    filesView,
    commentsView,
    comments,
    statusBar,
    aiOutput,
    draftWatcher,
    draftWatcher.onDidChange(reloadDraft),
    draftWatcher.onDidCreate(reloadDraft),
    vscode.workspace.registerTextDocumentContentProvider(GIT_SCHEME, new GitContentProvider(git)),
    session.onDidChange(refreshUi),
    vscode.window.tabGroups.onDidChangeTabs(() => updateContextKeys(services)),
    vscode.window.tabGroups.onDidChangeTabGroups(() => updateContextKeys(services)),
    vscode.window.onDidChangeActiveTextEditor(() => updateContextKeys(services)),
    filesView.onDidChangeCheckboxState(async (event) => {
      for (const [node, state] of event.items) {
        if (node.kind === 'file') {
          await setViewed(services, node.file, state === vscode.TreeItemCheckboxState.Checked);
        }
      }
    }),

    register('codeReview.startReview', () => startReview(services)),
    register('codeReview.finishReview', () => finishReview(services)),
    register('codeReview.addGeneralComment', () => addGeneralComment(services)),
    register('codeReview.copyMarkdown', () => copyReviewMarkdown(services)),
    register('codeReview.toggleDiffView', () => toggleDiffView(services)),
    register('codeReview.markViewed', () => setActiveFileViewed(services, true)),
    register('codeReview.unmarkViewed', () => setActiveFileViewed(services, false)),
    register('codeReview.files.markItemViewed', (node) => setViewed(services, node.file, true)),
    register('codeReview.files.unmarkItemViewed', (node) => setViewed(services, node.file, false)),
    register('codeReview.files.viewAsTree', () => setViewMode('tree')),
    register('codeReview.files.viewAsList', () => setViewMode('list')),
    register('codeReview.files.hideViewed', () => setHideViewed(true)),
    register('codeReview.files.showViewed', () => setHideViewed(false)),
    register('codeReview.comments.filter', () => filterComments(services)),
    register('codeReview.comments.editItem', (node) => editCommentItem(services, node)),
    register('codeReview.comments.deleteItem', (node) => deleteCommentItem(services, node)),
    register('codeReview.openFileDiff', (file) => openFileDiff(services, file)),
    register('codeReview.revealComment', (comment) => revealComment(services, comment)),
    register('codeReview.comment.create', (reply) => comments.create(reply)),
    register('codeReview.comment.edit', (note) => comments.edit(note)),
    register('codeReview.comment.save', (note) => comments.saveEdit(note)),
    register('codeReview.comment.cancel', (note) => comments.cancelEdit(note)),
    register('codeReview.comment.delete', (note) => comments.delete(note)),
    register('codeReview.comment.approve', (note) => comments.approve(note)),
    register('codeReview.comment.dismiss', (note) => comments.dismiss(note)),
    register('codeReview.comments.approveItem', (node) => approveCommentItem(services, node)),
    register('codeReview.comments.dismissItem', (node) => dismissCommentItem(services, node)),
    register('codeReview.runAiReview', (args) => runAiReview(services, args)),
    register('codeReview.importAiReport', (args) => importAiReport(services, args)),
    register('codeReview.parseImportedReport', () => parseImportedReport(services)),
  );

  try {
    await session.restore();
  } catch (e) {
    void vscode.window.showWarningMessage(`Code Review: could not restore the review draft: ${errorMessage(e)}`);
  }
  refreshUi();
}

export function deactivate(): void {}

function updateViewChrome(services: Services, statusBar: vscode.StatusBarItem): void {
  const { session, filesView } = services;
  if (!session.isActive) {
    filesView.description = undefined;
    filesView.message = undefined;
    filesView.badge = undefined;
    statusBar.hide();
    return;
  }
  const total = session.files.length;
  const viewed = session.files.filter((f) => session.isViewed(f.path)).length;
  filesView.description = `Reviewed: ${viewed} / ${total} files`;
  filesView.badge = total > viewed ? { value: total - viewed, tooltip: `${total - viewed} files left to review` } : undefined;

  const { checkoutState, headCommit } = session.draft;
  const short = headCommit.slice(0, 7);
  if (checkoutState.didCheckout) {
    filesView.message = `Checked out ${short} (detached HEAD). Finish the review to return to "${checkoutState.originalBranch}".`;
    statusBar.text = `$(git-commit) Reviewing ${short}`;
    statusBar.tooltip = `Finish Review & Restore "${checkoutState.originalBranch}"`;
    statusBar.show();
  } else {
    filesView.message = total === 0 ? 'The selected range has no changed files.' : undefined;
    statusBar.hide();
  }
}

function updateContextKeys(services: Services): void {
  const { session, filesTree } = services;
  const active = session.isActive ? activeReviewFile(services) : undefined;
  const set = (key: string, value: unknown) => vscode.commands.executeCommand('setContext', key, value);
  void set('codeReview.hasSession', session.isActive);
  void set('codeReview.fileViewMode', filesTree.viewMode);
  void set('codeReview.hideViewed', filesTree.hideViewed);
  void set('codeReview.activeIsReviewFile', active !== undefined);
  void set('codeReview.activeFileViewed', active !== undefined && session.isViewed(active.file.path));
  void set('codeReview.activeIsImportDocument', session.isActive && isImportDocument(vscode.window.activeTextEditor?.document.uri));
}
