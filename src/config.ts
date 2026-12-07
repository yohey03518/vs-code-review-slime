import * as vscode from 'vscode';

export type AiCli = 'claude' | 'codex';

export interface CliOverride {
  path?: string;
  args?: string[];
  timeoutSeconds?: number;
}

export function getConfig() {
  const config = vscode.workspace.getConfiguration('codeReview');
  return {
    autoAdvanceToNextFile: config.get<boolean>('autoAdvanceToNextFile', false),
    draftFilePath: config.get<string>('draftFilePath', '.vscode/code-review-draft.json'),
    skillPaths: config.get<string[]>('skillPaths', ['.claude/skills', '.codex/skills']),
    defaultAiCli: config.get<AiCli>('defaultAiCli', 'claude'),
    cliCommandOverrides: config.get<Partial<Record<AiCli, CliOverride>>>('cliCommandOverrides', {}),
    exportPromptTemplate: config.get<string>('exportPromptTemplate', ''),
    exportContextLines: config.get<number>('exportContextLines', 3),
    commitListLimit: config.get<number>('commitListLimit', 300),
  };
}
