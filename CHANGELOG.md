# Changelog

## 1.0.1 – 2026-12-21

### Review

- Branch mode now asks for the branch to review first and the base branch second. The current branch is listed
  first in the first step, and the branch you picked is left out of the base list.

## 1.0.0 – 2026-12-19

First public release.

### Review

- Start a review from a set of commits (multi-select, also non-contiguous) or from a branch (`base...target`).
- Isolate non-contiguous commits: changes of unselected commits are not highlighted; files that cannot be
  separated fall back to the full range and are marked `⚠ mixed`.
- Open the code as a detached checkout (default, with automatic stash and branch restore) or as read-only
  snapshots.
- Changed Files view with tree and list layouts, viewed marks (checkbox, context menu, editor title button),
  a filter for unviewed files and a progress counter.
- Line comments through the native Comments UI and general comments that are not tied to a file.
- Copy the review as structured Markdown with the prompt, the review scope and code context for every comment.
- The review is kept in `.vscode/code-review-draft.json` and restored when VS Code restarts.

### AI suggestions

- Run a review with the Claude Code or Codex CLI, optionally with a skill, with live progress and cancellation.
- Import an existing AI review report from the clipboard or a pasted document.
- Suggestions are pinned to the code, with line numbers corrected against the returned code snippet.
- Accept, edit or dismiss each suggestion; only accepted suggestions are exported.
