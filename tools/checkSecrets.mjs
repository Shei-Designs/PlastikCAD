// Fails when a key or another secret stands where the world can read it: in the files of the repository, or, with a folder
// named, in a build. Run by every build on its output and by CI on both. It names the file and the kind, never the value.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const KINDS = [
  ['a key to a language model', /\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{30,}/],
  ['a Google API key', /\bAIza[A-Za-z0-9_-]{35}\b/],
  ['a private key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50,})/],
];
// A desktop client's secret is not one (Google says so), and a build for Google Drive carries it: wrong in the repository only.
const TRACKED_ONLY = [['a Google client secret', /\bGOCSPX-[A-Za-z0-9_-]{20,}/]];
// What only a build for the browser tests may hold: the stand-in for the assistant's native side.
const BUILD_ONLY = [['the stand-in of the tests', /__plastikcadAssistant/]];

const folder = process.argv[2];
const inside = (dir) => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? inside(join(dir, name)) : [join(dir, name)]));
const files = folder ? inside(folder) : execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const kinds = [...KINDS, ...(folder ? BUILD_ONLY : TRACKED_ONLY)];

const faults = [];
for (const file of files) {
  let text;
  try {
    text = readFileSync(file, 'latin1');
  } catch {
    continue; // Deleted and not yet committed.
  }
  for (const [what, pattern] of kinds) if (pattern.test(text)) faults.push(`${file} holds ${what}`);
}
if (!folder) for (const file of files) if (/(^|\/)\.env(\.|$)/.test(file) && !file.endsWith('.example')) faults.push(`${file} is a settings file that may hold secrets`);
if (faults.length) {
  console.error(`checkSecrets: ${faults.join('; ')}.`);
  process.exit(1);
}
console.log(`checkSecrets: no secret in ${files.length} files of ${folder ?? 'the repository'}.`);
