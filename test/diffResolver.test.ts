import { execFileSync } from 'child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveCommitsDiff, resolveRangeDiff } from '../src/git/diffResolver';
import { GitService } from '../src/git/gitService';

let root: string;
let git: GitService;

function sh(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function commit(author: string, message: string, files: Record<string, string | null>): string {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      sh('rm', '-q', path);
    } else {
      writeFileSync(join(root, path), content);
      sh('add', path);
    }
  }
  sh('-c', `user.name=${author}`, '-c', `user.email=${author}@example.com`, 'commit', '-q', '-m', message);
  return sh('rev-parse', 'HEAD');
}

function lines(overrides: Record<number, string> = {}): string {
  return Array.from({ length: 30 }, (_, i) => overrides[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'slime-test-')));
  sh('init', '-q', '-b', 'main');
  git = new GitService(root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('resolveCommitsDiff', () => {
  it('uses the parent of the oldest commit for contiguous selections', async () => {
    const c0 = commit('alice', 'init', { 'a.ts': lines() });
    const c1 = commit('alice', 'edit 1', { 'a.ts': lines({ 2: 'alice 2' }) });
    const c2 = commit('alice', 'edit 2', { 'b.ts': 'new\n' });

    const diff = await resolveCommitsDiff(git.raw, [c2, c1]);

    expect(diff.baseRef).toBe(c0);
    expect(diff.headRef).toBe(c2);
    expect(diff.files).toEqual([
      { status: 'M', path: 'a.ts', fallback: false },
      { status: 'A', path: 'b.ts', fallback: false },
    ]);
  });

  it('diffs a root commit against the empty tree', async () => {
    const c0 = commit('alice', 'init', { 'a.ts': 'hello\n' });

    const diff = await resolveCommitsDiff(git.raw, [c0]);

    expect(diff.files).toEqual([{ status: 'A', path: 'a.ts', fallback: false }]);
    expect(await git.showFile(diff.baseRef, 'a.ts')).toBeUndefined();
  });

  it('isolates non-contiguous commits from the commits in between', async () => {
    commit('alice', 'init', { 'a.ts': lines(), 'b.ts': 'b\n' });
    const c1 = commit('alice', 'alice edits line 2', { 'a.ts': lines({ 2: 'alice 2' }) });
    commit('bob', 'bob edits line 25 and b.ts', {
      'a.ts': lines({ 2: 'alice 2', 25: 'bob 25' }),
      'b.ts': 'bob\n',
    });
    const c3 = commit('alice', 'alice edits line 12, adds c.ts', {
      'a.ts': lines({ 2: 'alice 2', 12: 'alice 12', 25: 'bob 25' }),
      'c.ts': 'c\n',
    });

    const diff = await resolveCommitsDiff(git.raw, [c3, c1]);

    expect(diff.headRef).toBe(c3);
    expect(diff.files).toEqual([
      { status: 'M', path: 'a.ts', fallback: false },
      { status: 'A', path: 'c.ts', fallback: false },
    ]);
    // Left side keeps bob's change but none of alice's.
    expect(await git.showFile(diff.baseRef, 'a.ts')).toBe(lines({ 25: 'bob 25' }));
    expect(await git.showFile(diff.headRef, 'a.ts')).toBe(lines({ 2: 'alice 2', 12: 'alice 12', 25: 'bob 25' }));
    expect(await git.showFile(diff.baseRef, 'c.ts')).toBeUndefined();
  });

  it('falls back to the full range for files that cannot be isolated', async () => {
    const c0 = commit('alice', 'init', { 'a.ts': lines(), 'b.ts': 'b\n' });
    const c1 = commit('alice', 'alice edits line 2', { 'a.ts': lines({ 2: 'alice 2' }), 'b.ts': 'alice b\n' });
    commit('bob', 'bob rewrites line 2', { 'a.ts': lines({ 2: 'bob 2' }) });
    const c3 = commit('alice', 'alice edits line 20', { 'a.ts': lines({ 2: 'bob 2', 20: 'alice 20' }) });

    const diff = await resolveCommitsDiff(git.raw, [c3, c1]);

    expect(diff.files).toEqual([
      { status: 'M', path: 'a.ts', fallback: true },
      { status: 'M', path: 'b.ts', fallback: false },
    ]);
    expect(await git.showFile(diff.baseRef, 'a.ts')).toBe(await git.showFile(c0, 'a.ts'));
    expect(await git.showFile(diff.baseRef, 'b.ts')).toBe('b\n');
  });

  it('handles files added and deleted by the selected commits', async () => {
    commit('alice', 'init', { 'keep.ts': 'keep\n', 'gone.ts': 'gone\n' });
    const c1 = commit('alice', 'add new.ts', { 'new.ts': 'new\n' });
    commit('bob', 'unrelated', { 'keep.ts': 'bob\n' });
    const c3 = commit('alice', 'delete gone.ts', { 'gone.ts': null });

    const diff = await resolveCommitsDiff(git.raw, [c3, c1]);

    expect(diff.files).toEqual([
      { status: 'D', path: 'gone.ts', fallback: false },
      { status: 'A', path: 'new.ts', fallback: false },
    ]);
    expect(await git.showFile(diff.baseRef, 'gone.ts')).toBe('gone\n');
  });

  it('does not touch the working tree or the real index', async () => {
    commit('alice', 'init', { 'a.ts': lines() });
    const c1 = commit('alice', 'one', { 'a.ts': lines({ 2: 'x' }) });
    commit('bob', 'two', { 'a.ts': lines({ 2: 'x', 25: 'y' }) });
    const c3 = commit('alice', 'three', { 'a.ts': lines({ 2: 'x', 12: 'z', 25: 'y' }) });

    await resolveCommitsDiff(git.raw, [c3, c1]);

    expect(sh('status', '--porcelain')).toBe('');
    expect(sh('rev-parse', 'HEAD')).toBe(c3);
  });
});

describe('resolveRangeDiff', () => {
  it('detects renames', async () => {
    const c0 = commit('alice', 'init', { 'old.ts': lines() });
    sh('mv', 'old.ts', 'renamed.ts');
    const c1 = commit('alice', 'rename', {});

    const diff = await resolveRangeDiff(git.raw, c0, c1);

    expect(diff.files).toEqual([{ status: 'R', oldPath: 'old.ts', path: 'renamed.ts', fallback: false }]);
  });
});

describe('GitService', () => {
  it('lists commits, branches and working tree state', async () => {
    commit('alice', 'init', { 'a.ts': 'a\n' });
    const c1 = commit('bob', 'feat: second', { 'a.ts': 'b\n' });
    sh('branch', 'feature');

    const log = await git.log(10);
    expect(log.map((e) => [e.author, e.message])).toEqual([
      ['bob', 'feat: second'],
      ['alice', 'init'],
    ]);
    expect(log[0].hash).toBe(c1);
    expect(log[0].parents).toEqual([log[1].hash]);
    expect(await git.listBranches()).toEqual(['feature', 'main']);
    expect(await git.currentBranch()).toBe('main');

    expect(await git.isDirty()).toBe(false);
    writeFileSync(join(root, 'draft.json'), '{}');
    expect(await git.isDirty()).toBe(true);
    expect(await git.isDirty(['draft.json'])).toBe(false);
  });

  it('checks out a commit and restores the branch with the stash', async () => {
    const c0 = commit('alice', 'init', { 'a.ts': 'a\n' });
    commit('alice', 'second', { 'a.ts': 'b\n' });
    writeFileSync(join(root, 'a.ts'), 'dirty\n');
    writeFileSync(join(root, 'untracked.ts'), 'u\n');

    await git.stashPush('slime-stash-1');
    expect(await git.isDirty()).toBe(false);
    await git.checkoutDetached(c0);
    expect(await git.currentBranch()).toBeUndefined();

    await git.checkout('main');
    expect(await git.stashPop('slime-stash-1')).toBe(true);
    expect(await git.currentBranch()).toBe('main');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })).toBe(' M a.ts\n?? untracked.ts\n');
    expect(await git.stashPop('slime-stash-1')).toBe(false);
  });
});
