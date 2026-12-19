// Runs inside the VS Code extension host (see runTest.mjs).
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const vscode = require('vscode');

const repo = process.env.SLIME_TEST_REPO;
const draftPath = join(repo, '.vscode/code-review-draft.json');
const readDraft = () => JSON.parse(readFileSync(draftPath, 'utf8'));
const activeInput = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input;

async function waitFor(predicate, what) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const steps = [];
const step = (name, fn) => steps.push({ name, fn });

step('activates and restores the draft', async () => {
  const extension = vscode.extensions.getExtension('yohey666666.code-review-slime');
  assert.ok(extension, 'extension is installed');
  await extension.activate();
  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes('codeReview.startReview'));
  assert.ok(commands.includes('codeReview.copyMarkdown'));
});

step('opens a side-by-side diff that isolates the selected commits', async () => {
  await vscode.commands.executeCommand('codeReview.openFileDiff', { path: 'a.ts', status: 'M', fallback: false });
  await waitFor(() => activeInput() instanceof vscode.TabInputTextDiff, 'the diff editor');
  const { original, modified } = activeInput();
  assert.equal(original.scheme, 'code-review-git');
  assert.equal(modified.scheme, 'code-review-git');

  const left = (await vscode.workspace.openTextDocument(original)).getText().split('\n');
  const right = (await vscode.workspace.openTextDocument(modified)).getText().split('\n');
  // Bob's commit was not selected, so his change is on both sides; Alice's are only on the right.
  assert.deepEqual([left[1], left[11], left[24]], ['line 2', 'line 12', 'bob 25']);
  assert.deepEqual([right[1], right[11], right[24]], ['alice 2', 'alice 12', 'bob 25']);
});

step('adds a line comment and persists it with its code snippet', async () => {
  const { modified } = activeInput();
  let disposed = false;
  const thread = { uri: modified, range: new vscode.Range(11, 0, 11, 0), comments: [], dispose: () => (disposed = true) };
  await vscode.commands.executeCommand('codeReview.comment.create', { thread, text: 'Why 12?' });

  const comment = readDraft().comments.find((c) => c.file === 'a.ts');
  assert.ok(comment, 'comment is saved');
  assert.deepEqual(
    [comment.startLine, comment.endLine, comment.body, comment.codeSnippet, comment.source, comment.status],
    [12, 12, 'Why 12?', 'alice 12', 'human', 'approved'],
  );
  assert.equal(disposed, false);
});

step('marks the active file as viewed', async () => {
  await vscode.commands.executeCommand('codeReview.markViewed');
  assert.deepEqual(readDraft().viewedFiles, ['a.ts']);
  await vscode.commands.executeCommand('codeReview.unmarkViewed');
  assert.deepEqual(readDraft().viewedFiles, []);
});

step('toggles between the diff and the local file', async () => {
  await vscode.commands.executeCommand('codeReview.toggleDiffView');
  await waitFor(() => activeInput() instanceof vscode.TabInputText, 'the local file');
  assert.equal(activeInput().uri.fsPath, join(repo, 'a.ts'));
  await vscode.commands.executeCommand('codeReview.toggleDiffView');
  await waitFor(() => activeInput() instanceof vscode.TabInputTextDiff, 'the diff editor');
});

step('copies the review Markdown to the clipboard', async () => {
  const previous = await vscode.env.clipboard.readText();
  try {
    await vscode.commands.executeCommand('codeReview.copyMarkdown');
    const markdown = await vscode.env.clipboard.readText();
    assert.match(markdown, /## Review Scope/);
    assert.match(markdown, /alice edits line 12 \(alice\)/);
    assert.match(markdown, /## General Comments\n\n- Looks good overall/);
    assert.match(markdown, /#### `a\.ts:12`/);
    assert.match(markdown, /> 12 \| alice 12/);
    assert.match(markdown, /Why 12\?/);
  } finally {
    await vscode.env.clipboard.writeText(previous);
  }
});

step('reloads a draft edited outside of VS Code', async () => {
  const draft = readDraft();
  draft.comments.push({ ...draft.comments[0], id: 'external-1', body: 'Added by hand' });
  writeFileSync(draftPath, JSON.stringify(draft, null, 2));
  await new Promise((r) => setTimeout(r, 2000));
  // The next save would drop the hand-written comment if the edit had not been picked up.
  await vscode.commands.executeCommand('codeReview.markViewed');
  const reloaded = readDraft();
  assert.deepEqual(reloaded.viewedFiles, ['a.ts']);
  assert.ok(reloaded.comments.some((c) => c.id === 'external-1'));
});

// --- AI integration, driven through the fake CLI configured in the workspace settings ---

const aiComments = () => readDraft().comments.filter((c) => c.source === 'ai');

step('runs an AI review with a skill and pins the suggestions', async () => {
  await vscode.commands.executeCommand('codeReview.runAiReview', {
    cli: 'claude',
    skillPath: join(repo, '.claude/skills/team-review/SKILL.md'),
  });

  const prompt = readFileSync(process.env.FAKE_PROMPT_OUT, 'utf8');
  assert.match(prompt, /Always check null handling\./);
  assert.match(prompt, /alice edits line 12 \(alice\)/);
  assert.match(prompt, /\+alice 12/);
  assert.doesNotMatch(prompt, /\+bob 25/, 'the unselected commit is not part of the diff');

  const comments = aiComments();
  assert.equal(comments.length, 3);
  assert.ok(comments.every((c) => c.status === 'pending'));
  const [pinned, unknownFile, overall] = comments;
  // The fake CLI reports line 14; the snippet "alice 12" corrects it to line 12.
  assert.deepEqual([pinned.file, pinned.startLine, pinned.endLine, pinned.title, pinned.codeSnippet], ['a.ts', 12, 12, 'Magic value', 'alice 12']);
  assert.deepEqual([unknownFile.file, unknownFile.body], [null, '(`missing.ts:3`) Cannot be anchored.']);
  assert.deepEqual([overall.file, overall.body], [null, 'Consider adding tests.']);
});

step('accepts, edits and dismisses AI suggestions', async () => {
  const [pinned, unknownFile, overall] = aiComments();
  await vscode.commands.executeCommand('codeReview.comment.approve', { id: pinned.id });
  await vscode.commands.executeCommand('codeReview.comments.dismissItem', { kind: 'comment', comment: unknownFile });
  await vscode.commands.executeCommand('codeReview.comment.save', { id: overall.id, body: 'Please add tests.' });

  const after = aiComments();
  assert.deepEqual(after.map((c) => c.status), ['approved', 'dismissed', 'approved']);
  assert.equal(after[2].body, 'Please add tests.');
});

step('exports accepted AI suggestions only', async () => {
  const previous = await vscode.env.clipboard.readText();
  try {
    await vscode.commands.executeCommand('codeReview.copyMarkdown');
    const markdown = await vscode.env.clipboard.readText();
    assert.match(markdown, /\*\*Magic value\*\*\nExplain why 12\./);
    assert.match(markdown, /Please add tests\./);
    assert.doesNotMatch(markdown, /Cannot be anchored/);
  } finally {
    await vscode.env.clipboard.writeText(previous);
  }
});

step('imports a free-form report through the CLI', async () => {
  await vscode.commands.executeCommand('codeReview.importAiReport', {
    cli: 'claude',
    report: '# Review\n\n- a.ts: the value 12 needs an explanation',
  });
  const prompt = readFileSync(process.env.FAKE_PROMPT_OUT, 'utf8');
  assert.match(prompt, /the value 12 needs an explanation/);
  assert.equal(aiComments().length, 6);
});

step('imports a report that already is structured JSON without calling the CLI', async () => {
  writeFileSync(process.env.FAKE_PROMPT_OUT, '');
  await vscode.commands.executeCommand('codeReview.importAiReport', {
    report: JSON.stringify([{ file: 'a.ts', startLine: 9, endLine: 9, title: 'Direct', comment: 'From JSON', codeSnippet: 'alice 2' }]),
  });
  assert.equal(readFileSync(process.env.FAKE_PROMPT_OUT, 'utf8'), '');
  const direct = aiComments().find((c) => c.title === 'Direct');
  assert.deepEqual([direct.file, direct.startLine, direct.status], ['a.ts', 2, 'pending']);
});

exports.run = async () => {
  for (const { name, fn } of steps) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (e) {
      console.error(`  ✗ ${name}`);
      throw e;
    }
  }
};
