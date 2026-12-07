import * as vscode from 'vscode';

export const GIT_SCHEME = 'code-review-git';

export type DiffSide = 'left' | 'right';

export interface VirtualFileRef {
  path: string;
  ref: string;
  side: DiffSide;
}

/** URI of a file at a git tree-ish; the path is kept so language detection still works. */
export function virtualUri(path: string, ref: string, side: DiffSide): vscode.Uri {
  return vscode.Uri.from({ scheme: GIT_SCHEME, path: `/${path}`, query: JSON.stringify({ ref, side }) });
}

export function parseVirtualUri(uri: vscode.Uri): VirtualFileRef | undefined {
  if (uri.scheme !== GIT_SCHEME) {
    return undefined;
  }
  try {
    const { ref, side } = JSON.parse(uri.query) as { ref: string; side: DiffSide };
    return { path: uri.path.replace(/^\//, ''), ref, side };
  } catch {
    return undefined;
  }
}
