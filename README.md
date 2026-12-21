# Code Review Slime

<img src="resources/icon.png" alt="Code Review Slime logo" width="128">

A local code review workbench for VS Code. Pick a branch or a set of commits, read the diff with full IDE
navigation, leave comments with the native Comments UI, pin Claude Code / Codex suggestions to the code they
are about, and copy a structured Markdown report to the clipboard.

Built for trunk-based development: you can review **non-contiguous commits** (for example all commits of one
author) without the commits in between showing up in the diff.

## Usage

1. Open the **Code Review** icon in the Activity Bar and run **Start New Review**.
2. Choose **Commits** (multi-select, filter by author, message or hash) or **Branch** (pick the branch to
   review, then its base; compared as `base...target`).
3. Choose how to open the code:
   - **Checkout** (default) – detached HEAD at the newest selected commit; the right side is the real local
     file, so Go to Definition and Find References work. A dirty working tree can be stashed automatically, and
     **Finish Review & Restore Branch** switches back and restores the stash.
   - **Snapshot only** – both sides are read-only git snapshots; the working tree is untouched.
4. Click a file in **Changed Files** to open its side-by-side diff. Use the editor title buttons to switch to the
   single local file or to mark the file as viewed. A file can also be marked by ticking its checkbox in the
   list or with **Mark as Viewed** / **Unmark Viewed** in its context menu.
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

## AI suggestions

Both commands need a review in progress and the `claude` or `codex` CLI installed and signed in.

- **Run AI Review (Claude / Codex)** – pick the CLI and optionally a skill, and the extension runs the CLI on
  the reviewed diff. Progress is streamed to the **Code Review AI** output panel and the run can be cancelled
  from the notification. Claude Code runs as `claude -p --output-format stream-json --verbose`, Codex as
  `codex exec --sandbox read-only`; the prompt is passed on stdin.
- **Import AI Report** – for a report you already have. Take it from the clipboard, or paste it into the tab
  that opens and click **Parse and Align**. The CLI converts the report into suggestions without adding or
  dropping points. A report that already is the JSON array below is imported directly, without calling a CLI.

Skills are looked up in `codeReview.skillPaths`: every `<name>/SKILL.md` folder and every Markdown file directly
inside those directories (one level deep). Paths are relative to the repository root, absolute, or start with
`~/`, so skills that live outside the reviewed repository can be added as well:

```json
"codeReview.skillPaths": [
  ".claude/skills",
  ".codex/skills",
  "../.claude/skills",
  "~/.claude/plugins/marketplaces/<marketplace>/plugins/<plugin>/skills"
]
```

Only the text of the skill's Markdown file is added to the prompt. Skills that rely on other files in their
folder, on subagents or on their own report format may not work well here; run those in the CLI and bring the
result in with **Import AI Report**.

Every suggestion is pinned to its file and lines and listed under **Review Comments & AI Suggestions** as
*pending*. Use **Accept**, **Edit** (which also accepts) or **Dismiss** on the comment or in the list. Only
accepted suggestions and your own comments are exported.

Line numbers reported by the AI are checked against the `codeSnippet` it returns. If the snippet is not at the
reported line, the file is searched and the closest match is used. Suggestions without a location, or whose
file is not part of the review, go to **General** with their original location kept in the text.

```json
[
  {
    "file": "src/services/order.ts",
    "startLine": 42,
    "endLine": 50,
    "title": "Unhandled null",
    "comment": "Add optional chaining or return early.",
    "codeSnippet": "const total = order.items.reduce(...)"
  }
]
```

## Known issues

- **File checkboxes need a second click, or stop responding, while the JetBrains ReSharper extension is
  enabled.** VS Code redraws every tree row when focus moves into the view, which drops the click on the
  checkbox. Use the context menu or the editor title button to mark files instead.

## Settings

| Setting | Default | Description |
| :--- | :--- | :--- |
| `codeReview.autoAdvanceToNextFile` | `false` | Open the next unviewed file after marking one as viewed |
| `codeReview.draftFilePath` | `.vscode/code-review-draft.json` | Draft file path, relative to the repository root |
| `codeReview.skillPaths` | `[".claude/skills", ".codex/skills"]` | Directories scanned for review skills; relative, absolute or `~/` |
| `codeReview.defaultAiCli` | `claude` | CLI offered first |
| `codeReview.cliCommandOverrides` | `{}` | Per CLI: `path`, extra `args`, `timeoutSeconds` (default 900), e.g. `{ "claude": { "args": ["--model", "sonnet"] } }` |
| `codeReview.exportPromptTemplate` | *(built in)* | Prompt placed at the top of the exported Markdown |
| `codeReview.exportContextLines` | `3` | Context lines exported around the commented code |
| `codeReview.commitListLimit` | `300` | Number of recent commits offered when picking commits |

## Development

Requires Node.js, [pnpm](https://pnpm.io) and git.

```sh
pnpm install
pnpm run compile            # type-check and bundle to dist/
pnpm test                   # unit tests (git layer runs against throwaway repositories)
pnpm run test:integration   # launches a real VS Code instance and drives the extension (AI runs use a fake CLI)
pnpm run package            # build the .vsix
```

Press `F5` in VS Code to launch an Extension Development Host. Install a packaged build with
`code --install-extension code-review-slime-<version>.vsix --force` (`--force` replaces an installed build of
the same version), then run **Developer: Reload Window**.
