# Code Review Slime

A local code review workbench for VS Code. Pick a branch or a set of commits, read the diff with full IDE
navigation, leave comments with the native Comments UI, and copy a structured Markdown report to the clipboard.

Built for trunk-based development: you can review **non-contiguous commits** (for example all commits of one
author) without the commits in between showing up in the diff.

## Usage

1. Open the **Code Review** icon in the Activity Bar and run **Start New Review**.
2. Choose **Commits** (multi-select, filter by author, message or hash) or **Branch** (`base...target`).
3. Choose how to open the code:
   - **Snapshot only** – both sides are read-only git snapshots; the working tree is untouched.
   - **Checkout** – detached HEAD at the newest selected commit; the right side is the real local file, so
     Go to Definition and Find References work. A dirty working tree can be stashed automatically, and
     **Finish Review & Restore Branch** switches back and restores the stash.
4. Click a file in **Changed Files** to open its side-by-side diff. Use the editor title buttons to switch to the
   single local file or to mark the file as viewed (or tick the checkbox in the list).
5. Add comments on the right side of the diff with the `+` in the gutter. Comments about the change as a whole
   go into **General**.
6. Run **Copy Review Markdown to Clipboard** to export the prompt, the review scope and every comment with its
   code context.

The review is stored in `.vscode/code-review-draft.json` and restored when VS Code restarts. One review per
repository is kept at a time.

### Non-contiguous commits

The right side is always the file at the newest selected commit. The left side is that file with the selected
commits reverse-applied, so changes from unselected commits appear on both sides and are not highlighted.
When a selected commit cannot be cleanly separated from an unselected one (both changed the same lines), that
file falls back to the full range and is marked `⚠ mixed` in the file list.

## Settings

| Setting | Default | Description |
| :--- | :--- | :--- |
| `codeReview.autoAdvanceToNextFile` | `false` | Open the next unviewed file after marking one as viewed |
| `codeReview.draftFilePath` | `.vscode/code-review-draft.json` | Draft file path, relative to the repository root |
| `codeReview.exportPromptTemplate` | *(built in)* | Prompt placed at the top of the exported Markdown |
| `codeReview.exportContextLines` | `3` | Context lines exported around the commented code |
| `codeReview.commitListLimit` | `300` | Number of recent commits offered when picking commits |

## Development

```sh
pnpm install
pnpm run compile            # type-check and bundle to dist/
pnpm test                   # unit tests (git layer runs against throwaway repositories)
pnpm run test:integration   # launches a real VS Code instance and drives the extension
pnpm run package            # build the .vsix
```

Press `F5` in VS Code to launch an Extension Development Host. Install a packaged build with
`code --install-extension code-review-slime-<version>.vsix`.
