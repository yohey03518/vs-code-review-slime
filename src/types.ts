export type ReviewMode = 'branch' | 'commits';

export interface CommitInfo {
  hash: string;
  author: string;
  message: string;
  date: string;
}

export interface CheckoutState {
  didCheckout: boolean;
  /** Branch name, or a commit hash when HEAD was already detached. */
  originalBranch: string | null;
  stashed: boolean;
  stashMessage?: string;
}

export type CommentSource = 'human' | 'ai';
export type CommentStatus = 'pending' | 'approved' | 'dismissed';

/** General comments have `file`, `startLine` and `endLine` set to null. Lines are 1-based. */
export interface ReviewComment {
  id: string;
  file: string | null;
  startLine: number | null;
  endLine: number | null;
  source: CommentSource;
  status: CommentStatus;
  title?: string;
  body: string;
  codeSnippet?: string;
  createdAt: string;
}

export interface ReviewDraft {
  version: 1;
  mode: ReviewMode;
  baseBranch: string | null;
  targetBranch: string | null;
  /** Branch mode only: merge-base pinned when the review started. */
  baseCommit: string | null;
  /** Commit shown on the right side, pinned when the review started. */
  headCommit: string;
  /** Commit mode only, newest first. */
  commits: CommitInfo[];
  checkoutState: CheckoutState;
  viewedFiles: string[];
  comments: ReviewComment[];
}

export type FileStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T';

export interface ChangedFile {
  path: string;
  /** Set for renames and copies. */
  oldPath?: string;
  status: FileStatus;
  /** The selected commits could not be isolated for this file, so its diff also contains unselected commits. */
  fallback: boolean;
}

export interface ResolvedDiff {
  /** Tree-ish for the left side. */
  baseRef: string;
  /** Commit for the right side. */
  headRef: string;
  files: ChangedFile[];
}
