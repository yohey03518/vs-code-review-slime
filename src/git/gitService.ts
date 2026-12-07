import { Git } from './exec';
import { LOG_FORMAT, LogEntry, parseLog, parseStatusPaths } from './parsers';

export class GitService {
  readonly raw: Git;

  constructor(readonly root: string) {
    this.raw = new Git(root);
  }

  static async discoverRoot(cwd: string): Promise<string | undefined> {
    const out = await new Git(cwd).tryRun(['rev-parse', '--show-toplevel']);
    return out?.trim() || undefined;
  }

  async currentBranch(): Promise<string | undefined> {
    const out = await this.raw.tryRun(['symbolic-ref', '--short', '-q', 'HEAD']);
    return out?.trim() || undefined;
  }

  async revParse(ref: string): Promise<string> {
    return (await this.raw.run(['rev-parse', '--verify', `${ref}^{commit}`])).trim();
  }

  async mergeBase(a: string, b: string): Promise<string | undefined> {
    const out = await this.raw.tryRun(['merge-base', a, b]);
    return out?.trim() || undefined;
  }

  /** Local and remote branch short names. */
  async listBranches(): Promise<string[]> {
    const out = await this.raw.run([
      'for-each-ref',
      '--format=%(refname:short)%09%(symref)',
      'refs/heads',
      'refs/remotes',
    ]);
    return out
      .split('\n')
      .map((line) => line.split('\t'))
      .filter(([name, symref]) => name && !symref)
      .map(([name]) => name);
  }

  async log(limit: number, ref = 'HEAD'): Promise<LogEntry[]> {
    const out = await this.raw.run([
      'log',
      '--no-merges',
      '--topo-order',
      `-n${limit}`,
      `--format=${LOG_FORMAT}`,
      ref,
    ]);
    return parseLog(out);
  }

  /** Whether the working tree has changes outside `ignorePaths` (repo-relative). */
  async isDirty(ignorePaths: readonly string[] = []): Promise<boolean> {
    const out = await this.raw.run(['status', '--porcelain', '-z']);
    return parseStatusPaths(out).some((p) => !ignorePaths.includes(p));
  }

  async stashPush(message: string): Promise<void> {
    await this.raw.run(['stash', 'push', '--include-untracked', '-m', message]);
  }

  /** Pops the stash created with `message`; returns false when it no longer exists. */
  async stashPop(message: string): Promise<boolean> {
    const out = await this.raw.run(['stash', 'list', '--format=%gd%x09%gs']);
    const entry = out.split('\n').find((line) => line.endsWith(message));
    if (!entry) {
      return false;
    }
    await this.raw.run(['stash', 'pop', entry.split('\t')[0]]);
    return true;
  }

  async checkoutDetached(commit: string): Promise<void> {
    await this.raw.run(['checkout', '--detach', commit]);
  }

  async checkout(ref: string): Promise<void> {
    await this.raw.run(['checkout', ref]);
  }

  /** File content at a tree-ish, or undefined when the path does not exist there. */
  async showFile(ref: string, path: string): Promise<string | undefined> {
    return this.raw.tryRun(['show', `${ref}:${path}`]);
  }

  /** Unified diff between two tree-ishes. */
  async diffText(baseRef: string, headRef: string): Promise<string> {
    return this.raw.run(['diff', '--no-color', '--no-ext-diff', '-M', baseRef, headRef]);
  }

  async isIgnored(path: string): Promise<boolean> {
    return (await this.raw.tryRun(['check-ignore', '-q', '--', path])) !== undefined;
  }

  async gitPath(name: string): Promise<string> {
    return (await this.raw.run(['rev-parse', '--git-path', name])).trim();
  }
}
