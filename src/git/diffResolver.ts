import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ResolvedDiff } from '../types';
import { Git, GitError } from './exec';
import { parseNameStatus, parseParents, splitZ } from './parsers';

const DIFF_ARGS = [
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--no-renames',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];

/** File names are passed as pathspecs; keep git from interpreting glob characters in them. */
const LITERAL_PATHS = { GIT_LITERAL_PATHSPECS: '1' };

/** Diff between two commits (branch mode: merge-base → target). */
export async function resolveRangeDiff(git: Git, baseRef: string, headRef: string): Promise<ResolvedDiff> {
  return { baseRef, headRef, files: await changedFiles(git, baseRef, headRef, new Set()) };
}

/**
 * Diff that shows only the selected commits (newest first).
 *
 * The right side is the newest selected commit. The left side is that same tree with the selected
 * commits' patches reverse-applied, so unselected commits in between appear on both sides and are
 * not highlighted. A file whose patch cannot be reverse-applied falls back to the full range from
 * the parent of the oldest selected commit touching it, and is flagged with `fallback`.
 */
export async function resolveCommitsDiff(git: Git, hashes: readonly string[]): Promise<ResolvedDiff> {
  if (hashes.length === 0) {
    throw new Error('No commits selected');
  }
  const headRef = hashes[0];
  const parents = parseParents(await git.run(['rev-list', '--no-walk=unsorted', '--parents', ...hashes]));
  const parentOf = (hash: string) => parents.get(hash)?.[0];

  const contiguous = hashes.every((hash, i) => i === hashes.length - 1 || parentOf(hash) === hashes[i + 1]);
  if (contiguous) {
    const baseRef = parentOf(hashes[hashes.length - 1]) ?? (await emptyTree(git));
    return resolveRangeDiff(git, baseRef, headRef);
  }

  const dir = await fs.mkdtemp(join(tmpdir(), 'code-review-slime-'));
  const env = { GIT_INDEX_FILE: join(dir, 'index'), ...LITERAL_PATHS };
  try {
    await git.run(['read-tree', headRef], { env });

    // path → oldest selected commit touching it
    const fallback = new Map<string, string>();
    for (const hash of hashes) {
      const touched = splitZ(
        await git.run(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--root', '--no-renames', hash]),
      );
      const pending: string[] = [];
      for (const file of touched) {
        if (fallback.has(file)) {
          fallback.set(file, hash);
        } else {
          pending.push(file);
        }
      }
      if (pending.length === 0 || (await reverseApply(git, env, hash, pending))) {
        continue;
      }
      for (const file of pending) {
        if (!(await reverseApply(git, env, hash, [file]))) {
          fallback.set(file, hash);
        }
      }
    }

    for (const [file, hash] of fallback) {
      const parent = parentOf(hash);
      const entry = parent ? await git.run(['ls-tree', '-z', parent, '--', file], { env }) : '';
      if (entry) {
        const [mode, , blob] = entry.split('\t')[0].split(' ');
        await git.run(['update-index', '--add', '--cacheinfo', `${mode},${blob},${file}`], { env });
      } else {
        await git.run(['update-index', '--force-remove', '--', file], { env });
      }
    }

    const baseRef = (await git.run(['write-tree'], { env })).trim();
    return { baseRef, headRef, files: await changedFiles(git, baseRef, headRef, new Set(fallback.keys())) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function reverseApply(git: Git, env: NodeJS.ProcessEnv, hash: string, files: readonly string[]): Promise<boolean> {
  const patch = await git.runRaw(
    ['diff-tree', '-p', '--binary', '--full-index', '--no-commit-id', '--root', ...DIFF_ARGS, hash, '--', ...files],
    { env },
  );
  if (patch.length === 0) {
    return true;
  }
  try {
    await git.runRaw(['apply', '-R', '--cached', '--whitespace=nowarn', '-'], { env, input: patch });
    return true;
  } catch (e) {
    if (e instanceof GitError) {
      return false;
    }
    throw e;
  }
}

async function changedFiles(git: Git, baseRef: string, headRef: string, fallback: ReadonlySet<string>) {
  const out = await git.run(['diff', '--name-status', '-z', '-M', '--no-ext-diff', baseRef, headRef]);
  return parseNameStatus(out).map((file) => ({ ...file, fallback: fallback.has(file.path) }));
}

async function emptyTree(git: Git): Promise<string> {
  return (await git.run(['mktree'], { input: '' })).trim();
}
