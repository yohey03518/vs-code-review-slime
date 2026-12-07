import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as vscode from 'vscode';
import { AlignedSuggestion, alignSuggestions } from '../ai/aligner';
import { AiCli, CLI_LABELS, CliCancelledError, runAiCli } from '../ai/cliRunner';
import { buildAlignPrompt, buildReviewPrompt, PromptContext } from '../ai/prompts';
import { scanSkills, SkillInfo } from '../ai/skills';
import { AiSuggestion, parseSuggestions, tryParseSuggestions } from '../ai/suggestionParser';
import { getConfig } from '../config';
import { CommentTreeNode } from '../providers/commentsTree';
import { Services } from '../services';
import { ReviewComment } from '../types';

/** Arguments that skip the pickers, for keybindings and automation. `skillPath: null` means no skill. */
export interface AiCommandArgs {
  cli?: AiCli;
  skillPath?: string | null;
  report?: string;
}

/** The untitled tab opened by "Import AI Report" for pasting a report. */
let importDocument: vscode.TextDocument | undefined;

export function isImportDocument(uri: vscode.Uri | undefined): boolean {
  return uri !== undefined && importDocument !== undefined && importDocument.uri.toString() === uri.toString();
}

/** F1: runs the AI CLI on the reviewed range and pins its suggestions to the code. */
export async function runAiReview(services: Services, args: AiCommandArgs = {}): Promise<void> {
  const cli = args.cli ?? (await pickCli());
  if (!cli) {
    return;
  }
  const skill = args.skillPath === undefined ? await pickSkill(services) : await loadSkill(args.skillPath);
  if (skill === undefined) {
    return;
  }
  const replace = args.cli === undefined && (await askReplacePending(services));
  if (replace === undefined) {
    return;
  }
  const prompt = buildReviewPrompt(await promptContext(services), skill ?? undefined);
  const answer = await runCli(services, cli, prompt, `AI review with ${CLI_LABELS[cli]}`);
  if (answer === undefined) {
    return;
  }
  await addSuggestions(services, parseAnswer(services, answer), replace);
}

/** F2: converts an existing review report into suggestions pinned to the code. */
export async function importAiReport(services: Services, args: AiCommandArgs = {}): Promise<void> {
  const report = args.report ?? (await pickReport());
  if (!report?.trim()) {
    return;
  }
  // A report that already is the structured JSON does not need an AI round trip.
  let suggestions = tryParseSuggestions(report);
  if (!suggestions || suggestions.length === 0) {
    const cli = args.cli ?? (await pickCli());
    if (!cli) {
      return;
    }
    const prompt = buildAlignPrompt(await promptContext(services), report);
    const answer = await runCli(services, cli, prompt, `Aligning the report with ${CLI_LABELS[cli]}`);
    if (answer === undefined) {
      return;
    }
    suggestions = parseAnswer(services, answer);
  }
  await addSuggestions(services, suggestions, false);
}

/** Handler of the "Parse and Align" button of the paste tab. */
export async function parseImportedReport(services: Services): Promise<void> {
  if (!importDocument) {
    return;
  }
  await importAiReport(services, { report: importDocument.getText() });
}

export async function approveCommentItem(services: Services, node: CommentTreeNode): Promise<void> {
  if (node.kind === 'comment') {
    await services.session.updateComment(node.comment.id, { status: 'approved' });
  }
}

export async function dismissCommentItem(services: Services, node: CommentTreeNode): Promise<void> {
  if (node.kind === 'comment') {
    await services.session.updateComment(node.comment.id, { status: 'dismissed' });
  }
}

async function pickCli(): Promise<AiCli | undefined> {
  const preferred = getConfig().defaultAiCli;
  const order: AiCli[] = preferred === 'codex' ? ['codex', 'claude'] : ['claude', 'codex'];
  const choice = await vscode.window.showQuickPick(
    order.map((cli) => ({ label: CLI_LABELS[cli], description: cli === preferred ? 'default' : undefined, cli })),
    { title: 'AI Review — CLI', placeHolder: 'Which AI CLI should be used?' },
  );
  return choice?.cli;
}

type LoadedSkill = { name: string; content: string };

/** Returns null for "no skill" and undefined when cancelled. */
async function pickSkill(services: Services): Promise<LoadedSkill | null | undefined> {
  const skills = await scanSkills(services.git.root, getConfig().skillPaths);
  const items: (vscode.QuickPickItem & { skill?: SkillInfo })[] = [
    { label: '$(circle-slash) No skill', description: 'General code review' },
    ...skills.map((skill) => ({ label: skill.name, description: skill.source, detail: skill.description, skill })),
  ];
  const choice = await vscode.window.showQuickPick(items, {
    title: 'AI Review — Skill',
    placeHolder: 'Which review skill should be applied?',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!choice) {
    return undefined;
  }
  return choice.skill ? { name: choice.skill.name, content: await fs.readFile(choice.skill.path, 'utf8') } : null;
}

async function loadSkill(path: string | null): Promise<LoadedSkill | null> {
  return path === null ? null : { name: path, content: await fs.readFile(path, 'utf8') };
}

/** Returns whether pending AI suggestions should be replaced, or undefined when cancelled. */
async function askReplacePending(services: Services): Promise<boolean | undefined> {
  const pending = services.session.comments.filter((c) => c.source === 'ai' && c.status === 'pending').length;
  if (pending === 0) {
    return false;
  }
  const replace = 'Replace Pending Suggestions';
  const keep = 'Keep and Add';
  const choice = await vscode.window.showWarningMessage(
    `This review already has ${pending} pending AI suggestion${pending === 1 ? '' : 's'}.`,
    { modal: true, detail: 'Accepted suggestions and your own comments are kept either way.' },
    replace,
    keep,
  );
  return choice === undefined ? undefined : choice === replace;
}

async function pickReport(): Promise<string | undefined> {
  const clipboard = await vscode.env.clipboard.readText();
  const choice = await vscode.window.showQuickPick(
    [
      {
        label: '$(clippy) Use Clipboard Content',
        description: clipboard.trim() ? `${clipboard.length} characters` : 'clipboard is empty',
        source: 'clipboard' as const,
      },
      {
        label: '$(new-file) Paste into an Editor Tab',
        description: 'Opens a tab; paste the report and click "Parse and Align"',
        source: 'tab' as const,
      },
    ],
    { title: 'Import AI Report', placeHolder: 'Where is the review report?' },
  );
  if (choice?.source === 'clipboard') {
    if (!clipboard.trim()) {
      void vscode.window.showWarningMessage('The clipboard is empty. Copy the review report first.');
      return undefined;
    }
    return clipboard;
  }
  if (choice?.source === 'tab') {
    importDocument = await vscode.workspace.openTextDocument({ language: 'markdown', content: '' });
    await vscode.window.showTextDocument(importDocument);
    void vscode.window.showInformationMessage(
      'Paste the review report into this tab, then click "Parse and Align" in the editor title bar.',
    );
  }
  return undefined;
}

async function promptContext(services: Services): Promise<PromptContext> {
  const { session, git } = services;
  const { baseRef, headRef } = session.resolved;
  return {
    draft: session.draft,
    files: session.files,
    diff: await git.diffText(baseRef, headRef),
    headRef,
    workingTreeMatches: session.draft.checkoutState.didCheckout,
  };
}

/** Runs the CLI with a cancellable progress notification and a live log. Returns undefined when cancelled. */
async function runCli(services: Services, cli: AiCli, prompt: string, title: string): Promise<string | undefined> {
  const { aiOutput, git } = services;
  aiOutput.appendLine(`\n=== ${title} · ${new Date().toLocaleString()} ===`);
  aiOutput.show(true);
  try {
    return await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      (progress, token) => {
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        return runAiCli({
          cli,
          prompt,
          cwd: git.root,
          override: getConfig().cliCommandOverrides[cli],
          signal: controller.signal,
          onLog: (text) => {
            aiOutput.append(text);
            const lastLine = text.trim().split('\n').pop();
            if (lastLine) {
              progress.report({ message: lastLine.slice(0, 80) });
            }
          },
        });
      },
    );
  } catch (e) {
    if (e instanceof CliCancelledError) {
      aiOutput.appendLine('[cancelled]');
      return undefined;
    }
    aiOutput.appendLine(`[error] ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
}

function parseAnswer(services: Services, answer: string): AiSuggestion[] {
  try {
    return parseSuggestions(answer);
  } catch (e) {
    services.aiOutput.appendLine(`[error] Could not parse the answer:\n${answer}`);
    throw new Error('The AI answer could not be parsed as suggestions. See the "Code Review AI" output for the raw answer.');
  }
}

async function addSuggestions(services: Services, suggestions: readonly AiSuggestion[], replacePending: boolean): Promise<void> {
  const { session, aiOutput } = services;
  if (suggestions.length === 0) {
    void vscode.window.showInformationMessage('The AI returned no suggestions.');
    return;
  }
  const aligned = await alignSuggestions(
    suggestions,
    session.files.map((f) => f.path),
    (path) => session.readReviewedFile(path),
  );
  const createdAt = new Date().toISOString();
  const comments = aligned.map((s): ReviewComment => toComment(s, createdAt));
  await session.replaceComments(replacePending ? (c) => c.source === 'ai' && c.status === 'pending' : () => false, comments);

  const general = aligned.filter((s) => s.file === null).length;
  const corrected = aligned.filter((s) => s.corrected).length;
  const summary = `Added ${aligned.length} AI suggestion${aligned.length === 1 ? '' : 's'}: ${aligned.length - general} pinned to code (${corrected} with corrected line numbers), ${general} in General.`;
  aiOutput.appendLine(summary);
  void vscode.window.showInformationMessage(summary);
  await vscode.commands.executeCommand('codeReview.comments.focus');
}

function toComment(suggestion: AlignedSuggestion, createdAt: string): ReviewComment {
  return {
    id: randomUUID(),
    file: suggestion.file,
    startLine: suggestion.startLine,
    endLine: suggestion.endLine,
    source: 'ai',
    status: 'pending',
    title: suggestion.title || undefined,
    body: suggestion.comment,
    codeSnippet: suggestion.codeSnippet ?? undefined,
    createdAt,
  };
}
