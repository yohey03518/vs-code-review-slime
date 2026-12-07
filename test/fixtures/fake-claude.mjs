#!/usr/bin/env node
// Stand-in for `claude -p --output-format stream-json`: reads the prompt from stdin and replies with events.
import { writeFileSync } from 'node:fs';

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (prompt += chunk));
process.stdin.on('end', () => {
  if (process.env.FAKE_PROMPT_OUT) {
    writeFileSync(process.env.FAKE_PROMPT_OUT, prompt);
  }
  if (prompt.includes('FAKE_FAIL')) {
    process.stderr.write('fake failure\n');
    process.exit(3);
  }
  const suggestions = [
    // Line number is off by two; the snippet lets the extension correct it to line 12.
    { file: 'a.ts', startLine: 14, endLine: 14, title: 'Magic value', comment: 'Explain why 12.', codeSnippet: 'alice 12' },
    { file: 'missing.ts', startLine: 3, endLine: 3, title: 'Unknown file', comment: 'Cannot be anchored.', codeSnippet: 'nope' },
    { file: null, startLine: null, endLine: null, title: 'Overall', comment: 'Consider adding tests.', codeSnippet: null },
  ];
  const emit = (event) => process.stdout.write(JSON.stringify(event) + '\n');
  process.stderr.write('fake claude starting\n');
  emit({ type: 'system', subtype: 'init', model: 'fake-model' });
  emit({
    type: 'assistant',
    message: { content: [{ type: 'text', text: `Reviewing (${process.argv.slice(2).join(' ')})` }, { type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }] },
  });
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'Here you go:\n```json\n' + JSON.stringify(suggestions) + '\n```' });
});
