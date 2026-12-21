import { promises as fs } from 'fs';
import { isAbsolute, join } from 'path';
import * as vscode from 'vscode';
import { getConfig } from '../config';
import { GitService } from '../git/gitService';
import { errorMessage, Services } from '../services';
import { CheckoutState, CommitInfo, ReviewDraft } from '../types';

type ReviewScope = Pick<ReviewDraft, 'mode' | 'baseBranch' | 'targetBranch' | 'baseCommit' | 'headCommit' | 'commits'>;

const NO_CHECKOUT: CheckoutState = { didCheckout: false, originalBranch: null, stashed: false };
const PREFERRED_BASES = ['main', 'master', 'develop', 'origin/main', 'origin/master', 'origin/develop'];

export async function startReview(services: Services): Promise<void> {
  const { session, git } = services;

  if (session.isActive) {
    const { checkoutState } = session.draft;
    const detail = checkoutState.didCheckout
      ? `The current review draft, including its comments, will be discarded and "${checkoutState.originalBranch}" will be restored first.`
      : 'The current review draft, including its comments, will be discarded.';
    const choice = await vscode.window.showWarningMessage(
      'A review is already in progress. Overwrite it and start a new review?',
      { modal: true, detail },
      'Overwrite and Start New Review',
    );
    if (!choice) {
      return;
    }
  }

  const scope = await pickScope(git);
  if (!scope) {
    return;
  }
  const checkout = await pickCheckout(scope.headCommit);
  if (checkout === undefined) {
    return;
  }

  if (session.isActive) {
    if (!(await restoreBranch(services))) {
      return;
    }
    await session.clear();
  }

  let checkoutState = NO_CHECKOUT;
  if (checkout) {
    const result = await checkoutForReview(services, scope.headCommit);
    if (!result) {
      return;
    }
    checkoutState = result;
  }

  const draft: ReviewDraft = { version: 1, ...scope, checkoutState, viewedFiles: [], comments: [] };
  try {
    await vscode.window.withProgress({ location: { viewId: 'codeReview.files' } }, () => session.start(draft));
  } catch (e) {
    await undoCheckout(git, checkoutState);
    throw e;
  }

  void ensureDraftIgnored(services);
  await vscode.commands.executeCommand('codeReview.files.focus');
}

export async function finishReview(services: Services): Promise<void> {
  const { session } = services;
  if (!session.isActive || !(await restoreBranch(services))) {
    return;
  }
  const choice = await vscode.window.showInformationMessage(
    'Review finished. Clear the review draft?',
    { modal: true, detail: 'Clearing removes all comments and viewed marks of this review. Export them first if you still need them.' },
    'Clear Draft',
    'Keep Draft',
  );
  if (choice === 'Clear Draft') {
    await session.clear();
  }
}

/** Switches back to the branch the review was started from. Returns false when that was not possible. */
async function restoreBranch(services: Services): Promise<boolean> {
  const { session, git } = services;
  const { checkoutState } = session.draft;
  if (!checkoutState.didCheckout || !checkoutState.originalBranch) {
    return true;
  }
  if (await git.isDirty([session.draftRelativePath])) {
    void vscode.window.showErrorMessage(
      `Cannot switch back to "${checkoutState.originalBranch}": the working tree has uncommitted changes. Commit, stash or discard them, then try again.`,
    );
    return false;
  }
  try {
    await git.checkout(checkoutState.originalBranch);
  } catch (e) {
    void vscode.window.showErrorMessage(`Could not switch back to "${checkoutState.originalBranch}": ${errorMessage(e)}`);
    return false;
  }
  await popStash(git, checkoutState);
  await session.updateCheckoutState(NO_CHECKOUT);
  return true;
}

async function popStash(git: GitService, checkoutState: CheckoutState): Promise<void> {
  if (!checkoutState.stashed || !checkoutState.stashMessage) {
    return;
  }
  try {
    if (!(await git.stashPop(checkoutState.stashMessage))) {
      void vscode.window.showWarningMessage('The stash created for this review no longer exists; nothing was restored.');
    }
  } catch (e) {
    void vscode.window.showWarningMessage(
      `Your stashed changes could not be restored automatically and are still in the stash list: ${errorMessage(e)}`,
    );
  }
}

async function undoCheckout(git: GitService, checkoutState: CheckoutState): Promise<void> {
  if (!checkoutState.didCheckout || !checkoutState.originalBranch) {
    return;
  }
  await git.checkout(checkoutState.originalBranch);
  await popStash(git, checkoutState);
}

async function pickScope(git: GitService): Promise<ReviewScope | undefined> {
  const mode = await vscode.window.showQuickPick(
    [
      {
        label: '$(git-commit) Commits',
        description: 'Pick one or more commits, contiguous or not',
        mode: 'commits' as const,
      },
      {
        label: '$(git-branch) Branch',
        description: 'Compare a branch against its base (base...target)',
        mode: 'branch' as const,
      },
    ],
    { title: 'Start New Review', placeHolder: 'What do you want to review?' },
  );
  if (!mode) {
    return undefined;
  }
  return mode.mode === 'commits' ? pickCommits(git) : pickBranches(git);
}

async function pickCommits(git: GitService): Promise<ReviewScope | undefined> {
  const entries = await git.log(getConfig().commitListLimit);
  if (entries.length === 0) {
    void vscode.window.showWarningMessage('The current branch has no commits to review.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    entries.map((entry, index) => ({
      label: `[${entry.author}] ${entry.message}`,
      description: `${entry.hash.slice(0, 7)} · ${entry.relativeDate}`,
      entry,
      index,
    })),
    {
      title: 'Start New Review — Commits',
      placeHolder: 'Select the commits to review (filter by author, message or hash)',
      canPickMany: true,
      matchOnDescription: true,
    },
  );
  if (!picked || picked.length === 0) {
    return undefined;
  }
  const commits: CommitInfo[] = [...picked]
    .sort((a, b) => a.index - b.index)
    .map(({ entry }) => ({ hash: entry.hash, author: entry.author, message: entry.message, date: entry.date }));
  return {
    mode: 'commits',
    baseBranch: null,
    targetBranch: null,
    baseCommit: null,
    headCommit: commits[0].hash,
    commits,
  };
}

async function pickBranches(git: GitService): Promise<ReviewScope | undefined> {
  const branches = await git.listBranches();
  const current = await git.currentBranch();
  if (branches.length < 2) {
    void vscode.window.showWarningMessage('Branch mode needs at least two branches.');
    return undefined;
  }

  const targets = [...branches];
  if (current && targets.includes(current)) {
    targets.splice(targets.indexOf(current), 1);
    targets.unshift(current);
  }
  const target = await vscode.window.showQuickPick(
    targets.map((label) => ({ label, description: label === current ? 'current branch' : undefined })),
    { title: 'Start New Review — Branch (1/2)', placeHolder: 'Select the branch to review' },
  );
  if (!target) {
    return undefined;
  }

  const others = branches.filter((b) => b !== target.label);
  const bases = [...PREFERRED_BASES.filter((b) => others.includes(b)), ...others.filter((b) => !PREFERRED_BASES.includes(b))];
  const baseBranch = await vscode.window.showQuickPick(bases, {
    title: 'Start New Review — Branch (2/2)',
    placeHolder: `Select the base branch to compare ${target.label} against`,
  });
  if (!baseBranch) {
    return undefined;
  }

  const headCommit = await git.revParse(target.label);
  const baseCommit = await git.mergeBase(baseBranch, target.label);
  if (!baseCommit) {
    void vscode.window.showErrorMessage(`"${baseBranch}" and "${target.label}" have no common ancestor.`);
    return undefined;
  }
  if (baseCommit === headCommit) {
    void vscode.window.showWarningMessage(`"${target.label}" has no commits that are not already in "${baseBranch}".`);
    return undefined;
  }
  return { mode: 'branch', baseBranch, targetBranch: target.label, baseCommit, headCommit, commits: [] };
}

async function pickCheckout(headCommit: string): Promise<boolean | undefined> {
  const short = headCommit.slice(0, 7);
  const choice = await vscode.window.showQuickPick(
    [
      {
        label: `$(git-commit) Checkout ${short}`,
        description: 'Recommended',
        detail: 'Detached HEAD. The right side is the real local file, so Go to Definition and Find References work.',
        checkout: true,
      },
      {
        label: '$(eye) Snapshot only',
        detail: 'Both sides of the diff are read-only git snapshots. Your working tree is not touched.',
        checkout: false,
      },
    ],
    { title: 'Start New Review — Workspace', placeHolder: 'How should the reviewed code be opened?' },
  );
  return choice?.checkout;
}

async function checkoutForReview(services: Services, headCommit: string): Promise<CheckoutState | undefined> {
  const { git, session } = services;
  const originalBranch = (await git.currentBranch()) ?? (await git.revParse('HEAD'));
  const state: CheckoutState = { didCheckout: true, originalBranch, stashed: false };

  if (await git.isDirty([session.draftRelativePath])) {
    const choice = await vscode.window.showWarningMessage(
      'Your working tree has uncommitted changes.',
      {
        modal: true,
        detail: 'Stash them (including untracked files) and continue? They are restored when you finish the review. Cancel to commit them yourself first.',
      },
      'Stash and Continue',
    );
    if (!choice) {
      return undefined;
    }
    state.stashMessage = `code-review-slime auto-stash ${new Date().toISOString()}`;
    await git.stashPush(state.stashMessage);
    state.stashed = true;
  }

  try {
    await git.checkoutDetached(headCommit);
  } catch (e) {
    await popStash(git, state);
    throw e;
  }
  return state;
}

/** Warns when the draft file could be committed by accident and offers to ignore it. */
async function ensureDraftIgnored(services: Services): Promise<void> {
  const { git, session } = services;
  const draftPath = session.draftRelativePath;
  if (await git.isIgnored(draftPath)) {
    return;
  }
  const gitignore = 'Add to .gitignore';
  const exclude = 'Add to .git/info/exclude';
  const choice = await vscode.window.showWarningMessage(
    `The review draft "${draftPath}" is not ignored by git and could be committed by accident.`,
    gitignore,
    exclude,
  );
  if (!choice) {
    return;
  }
  let target = join(git.root, '.gitignore');
  if (choice === exclude) {
    const excludePath = await git.gitPath('info/exclude');
    target = isAbsolute(excludePath) ? excludePath : join(git.root, excludePath);
  }
  const existing = await fs.readFile(target, 'utf8').catch(() => '');
  const separator = existing === '' || existing.endsWith('\n') ? '' : '\n';
  await fs.mkdir(join(target, '..'), { recursive: true });
  await fs.writeFile(target, `${existing}${separator}/${draftPath}\n`, 'utf8');
}
