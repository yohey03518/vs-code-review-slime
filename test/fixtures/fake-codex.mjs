#!/usr/bin/env node
// Stand-in for `codex exec -o <file> -`: writes the final answer to the file given with -o.
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const output = args[args.indexOf('-o') + 1];
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (prompt += chunk));
process.stdin.on('end', () => {
  if (prompt.includes('FAKE_HANG')) {
    setInterval(() => undefined, 1000);
    return;
  }
  process.stdout.write('codex is thinking\n');
  writeFileSync(output, JSON.stringify([{ file: null, title: 'From codex', comment: `prompt had ${prompt.length} chars` }]));
});
