import { posix } from 'path';
import * as vscode from 'vscode';
import { ReviewSession } from '../session/reviewSession';
import { ChangedFile } from '../types';

export type FileViewMode = 'tree' | 'list';

interface FolderNode {
  kind: 'folder';
  path: string;
  label: string;
  children: FileTreeNode[];
}

interface FileNode {
  kind: 'file';
  file: ChangedFile;
}

export type FileTreeNode = FolderNode | FileNode;

const STATUS_LABEL: Record<string, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
};

export class ChangedFilesTree implements vscode.TreeDataProvider<FileTreeNode> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  viewMode: FileViewMode = 'tree';
  hideViewed = false;

  constructor(private readonly session: ReviewSession) {}

  refresh(): void {
    this.emitter.fire();
  }

  getChildren(node?: FileTreeNode): FileTreeNode[] {
    if (node) {
      return node.kind === 'folder' ? node.children : [];
    }
    const files = this.session.files.filter((f) => !this.hideViewed || !this.session.isViewed(f.path));
    if (this.viewMode === 'list') {
      return files.map((file) => ({ kind: 'file', file }));
    }
    return buildTree(files);
  }

  getTreeItem(node: FileTreeNode): vscode.TreeItem {
    if (node.kind === 'folder') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
      item.id = `folder:${node.path}`;
      item.iconPath = vscode.ThemeIcon.Folder;
      return item;
    }

    const { file } = node;
    const item = new vscode.TreeItem(posix.basename(file.path), vscode.TreeItemCollapsibleState.None);
    item.id = `file:${file.path}`;
    item.resourceUri = this.session.localUri(file);
    const viewed = this.session.isViewed(file.path);
    item.contextValue = viewed ? 'file.viewed' : 'file.unviewed';
    item.checkboxState = viewed ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
    item.command = { command: 'codeReview.openFileDiff', title: 'Open Diff', arguments: [file] };

    const count = this.session.visibleComments(file.path).length;
    const description = [
      this.viewMode === 'list' && posix.dirname(file.path) !== '.' ? posix.dirname(file.path) : undefined,
      file.status,
      count > 0 ? `${count} comment${count === 1 ? '' : 's'}` : undefined,
      file.fallback ? '⚠ mixed' : undefined,
    ];
    item.description = description.filter(Boolean).join(' · ');

    const tooltip = new vscode.MarkdownString(`\`${file.path}\` — ${STATUS_LABEL[file.status] ?? file.status}`);
    if (file.oldPath) {
      tooltip.appendMarkdown(`\n\nRenamed from \`${file.oldPath}\``);
    }
    if (file.fallback) {
      tooltip.appendMarkdown(
        '\n\n⚠ The selected commits could not be isolated for this file. Its diff covers the full range and also contains changes from commits you did not select.',
      );
    }
    item.tooltip = tooltip;
    return item;
  }
}

function buildTree(files: readonly ChangedFile[]): FileTreeNode[] {
  const root: FolderNode = { kind: 'folder', path: '', label: '', children: [] };
  for (const file of files) {
    let folder = root;
    const segments = file.path.split('/');
    for (const segment of segments.slice(0, -1)) {
      const path = folder.path ? `${folder.path}/${segment}` : segment;
      let child = folder.children.find((c): c is FolderNode => c.kind === 'folder' && c.path === path);
      if (!child) {
        child = { kind: 'folder', path, label: segment, children: [] };
        folder.children.push(child);
      }
      folder = child;
    }
    folder.children.push({ kind: 'file', file });
  }
  return compact(root).children;
}

/** Merges folder chains with a single folder child into one node (`src/services`), folders first. */
function compact(folder: FolderNode): FolderNode {
  let children = folder.children.map((child) => (child.kind === 'folder' ? compact(child) : child));
  children = [...children.filter((c) => c.kind === 'folder'), ...children.filter((c) => c.kind === 'file')];
  if (folder.path && children.length === 1 && children[0].kind === 'folder') {
    const only = children[0];
    return { ...only, label: `${folder.label}/${only.label}` };
  }
  return { ...folder, children };
}
