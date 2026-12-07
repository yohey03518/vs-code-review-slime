import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

export type AiCli = 'claude' | 'codex';

export interface CliOverride {
  /** Executable to run instead of `claude` / `codex`. */
  path?: string;
  /** Extra arguments, for example `["--model", "..."]`. */
  args?: string[];
  timeoutSeconds?: number;
}

export interface CliRunOptions {
  cli: AiCli;
  prompt: string;
  cwd: string;
  override?: CliOverride;
  /** Receives progress text as it is produced. */
  onLog(text: string): void;
  signal?: AbortSignal;
}

export const CLI_LABELS: Record<AiCli, string> = { claude: 'Claude Code', codex: 'Codex' };

const DEFAULT_TIMEOUT_SECONDS = 900;

export class CliCancelledError extends Error {
  constructor() {
    super('The AI run was cancelled.');
    this.name = 'CliCancelledError';
  }
}

/** Runs the AI CLI non-interactively with the prompt on stdin and returns its final answer. */
export async function runAiCli(options: CliRunOptions): Promise<string> {
  const { cli, override = {} } = options;
  const dir = await fs.mkdtemp(join(tmpdir(), 'code-review-slime-ai-'));
  const lastMessagePath = join(dir, 'last-message.txt');
  try {
    const command = override.path || cli;
    const args =
      cli === 'claude'
        ? ['-p', '--output-format', 'stream-json', '--verbose', ...(override.args ?? [])]
        : ['exec', '--sandbox', 'read-only', '--color', 'never', '-o', lastMessagePath, ...(override.args ?? []), '-'];
    options.onLog(`$ ${command} ${args.join(' ')}\n`);

    const claude = new ClaudeStream(options.onLog);
    const onStdout = cli === 'claude' ? (text: string) => claude.push(text) : options.onLog;
    await spawnCli(command, args, options, onStdout, (override.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000);

    if (cli === 'claude') {
      return claude.finish();
    }
    return await fs.readFile(lastMessagePath, 'utf8');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function spawnCli(
  command: string,
  args: string[],
  options: CliRunOptions,
  onStdout: (text: string) => void,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new CliCancelledError());
      return;
    }
    const child = spawn(command, args, { cwd: options.cwd, env: process.env });
    let stderrTail = '';
    let failure: Error | undefined;

    const stop = (error: Error) => {
      failure ??= error;
      child.kill();
    };
    const onAbort = () => stop(new CliCancelledError());
    const timer = setTimeout(
      () => stop(new Error(`The ${CLI_LABELS[options.cli]} CLI did not finish within ${Math.round(timeoutMs / 1000)} seconds.`)),
      timeoutMs,
    );
    options.signal?.addEventListener('abort', onAbort);
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    child.stdout.setEncoding('utf8').on('data', onStdout);
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      stderrTail = (stderrTail + text).slice(-2000);
      options.onLog(text);
    });
    child.stdin.on('error', () => undefined);
    child.on('error', (error: NodeJS.ErrnoException) => {
      cleanup();
      reject(
        error.code === 'ENOENT'
          ? new Error(`The "${command}" CLI was not found. Install it or set its path in "codeReview.cliCommandOverrides".`)
          : error,
      );
    });
    child.on('close', (code) => {
      cleanup();
      if (failure) {
        reject(failure);
      } else if (code !== 0) {
        reject(new Error(`The ${CLI_LABELS[options.cli]} CLI exited with code ${code}. ${stderrTail.trim()}`.trim()));
      } else {
        resolve();
      }
    });
    child.stdin.end(options.prompt);
  });
}

/** Turns Claude Code's `stream-json` events into readable log lines and captures the final result. */
class ClaudeStream {
  private buffer = '';
  private result?: string;
  private error?: string;
  private readonly assistantText: string[] = [];
  private readonly rawLines: string[] = [];

  constructor(private readonly onLog: (text: string) => void) {}

  push(text: string): void {
    this.buffer += text;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    lines.forEach((line) => this.handle(line));
  }

  finish(): string {
    this.handle(this.buffer);
    this.buffer = '';
    if (this.error !== undefined) {
      throw new Error(`Claude Code reported an error: ${this.error}`);
    }
    // Older or customised CLIs may not emit a result event; fall back to whatever text was produced.
    return this.result ?? (this.assistantText.join('\n') || this.rawLines.join('\n'));
  }

  private handle(line: string): void {
    if (!line.trim()) {
      return;
    }
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      this.rawLines.push(line);
      this.onLog(`${line}\n`);
      return;
    }
    if (event?.type === 'assistant' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block?.type === 'text' && typeof block.text === 'string') {
          this.assistantText.push(block.text);
          this.onLog(`${block.text}\n`);
        } else if (block?.type === 'tool_use') {
          this.onLog(`[tool] ${block.name} ${summarize(block.input)}\n`);
        }
      }
    } else if (event?.type === 'result') {
      if (event.is_error) {
        this.error = typeof event.result === 'string' ? event.result : String(event.subtype ?? 'unknown error');
      } else if (typeof event.result === 'string') {
        this.result = event.result;
      }
      this.onLog(`[done] ${event.subtype ?? 'result'}\n`);
    } else if (event?.type === 'system' && event.subtype === 'init') {
      this.onLog(`[session] model ${event.model ?? 'unknown'}\n`);
    } else if (Array.isArray(event)) {
      // A bare JSON array is already the answer (for example from a wrapper script).
      this.rawLines.push(line);
    }
  }
}

function summarize(input: unknown): string {
  const text = JSON.stringify(input) ?? '';
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}
