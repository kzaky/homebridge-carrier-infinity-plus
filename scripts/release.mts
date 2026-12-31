// Usage: node scripts/release.mts check|confirm
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import {
  changelogSection,
  checkTag,
  confirmPublished,
  isBeta,
  isPublished,
  readRegistry,
  shouldMoveBeta,
} from './release-rules.mts';

const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');

function isOnMain(): boolean {
  try {
    git('merge-base', '--is-ancestor', commit, 'origin/main');
    return true;
  } catch {
    return false;
  }
}

async function check(): Promise<void> {
  const tag = process.env.TAG ?? '';
  if (tag) checkTag(tag, version, isOnMain());
  else if (process.env.DRY_RUN !== 'true') throw new Error('Set the tag input to publish.');
  writeFileSync('release-notes.md', `${changelogSection(readFileSync('CHANGELOG.md', 'utf8'), version)}\n`);

  const registry = await readRegistry(name);
  // A dry run without a tag may be for code after the last release.
  const published = tag !== '' && isPublished(registry, version, commit);
  const result = {
    name,
    version,
    commit,
    published,
    'dist-tag': isBeta(version) ? 'beta' : 'latest',
    'move-beta': shouldMoveBeta(registry, version),
  };
  const lines = Object.entries(result).map(([key, value]) => `${key}=${value}\n`).join('');
  process.stdout.write(lines);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === 'check') await check();
  else if (command === 'confirm') {
    await confirmPublished(() => readRegistry(name), version, commit);
    console.log(`npm has ${version} from ${commit}.`);
  } else throw new Error('Use check or confirm.');
}

main().catch((err: Error) => {
  console.error(`::error::${err.message}`);
  process.exitCode = 1;
});
