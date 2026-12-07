import * as vscode from 'vscode';
import { GitService } from '../git/gitService';
import { parseVirtualUri } from '../uris';

/** Serves file contents at a git tree-ish; a path missing at that ref (added or deleted file) is empty. */
export class GitContentProvider implements vscode.TextDocumentContentProvider {
  constructor(private readonly git: GitService) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const target = parseVirtualUri(uri);
    if (!target) {
      return '';
    }
    return (await this.git.showFile(target.ref, target.path)) ?? '';
  }
}
