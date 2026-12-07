import { spawn } from 'child_process';

export class GitError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(`git ${args.join(' ')} failed (exit ${exitCode}): ${stderr.trim()}`);
    this.name = 'GitError';
  }
}

export interface GitRunOptions {
  input?: Buffer | string;
  env?: NodeJS.ProcessEnv;
}

const BASE_ARGS = ['-c', 'core.quotepath=off'];
const BASE_ENV = { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };

export class Git {
  constructor(readonly root: string) {}

  runRaw(args: readonly string[], options: GitRunOptions = {}): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const child = spawn('git', [...BASE_ARGS, ...args], {
        cwd: this.root,
        env: { ...process.env, ...BASE_ENV, ...options.env },
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.stdin.on('error', () => undefined);
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) {
          resolve(Buffer.concat(stdout));
        } else {
          reject(new GitError(args, code, Buffer.concat(stderr).toString('utf8')));
        }
      });
      child.stdin.end(options.input);
    });
  }

  async run(args: readonly string[], options: GitRunOptions = {}): Promise<string> {
    return (await this.runRaw(args, options)).toString('utf8');
  }

  /** Returns undefined when git exits non-zero. */
  async tryRun(args: readonly string[], options: GitRunOptions = {}): Promise<string | undefined> {
    try {
      return await this.run(args, options);
    } catch (e) {
      if (e instanceof GitError) {
        return undefined;
      }
      throw e;
    }
  }
}
