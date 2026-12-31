// The decisions behind .github/workflows/publish.yml.

export interface Registry {
  versions: Record<string, { gitHead?: string }>;
  'dist-tags': Record<string, string>;
}

export const isBeta = (version: string) => version.includes('-');

/** Below zero when a is older than b, as npm sorts them. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [, core, beta] = /^([\d.]+)(?:-([^+]*))?/.exec(v) ?? ['', '0', ''];
    return { core: core.split('.'), beta: beta?.split('.') ?? [] };
  };
  const [x, y] = [split(a), split(b)];
  const core = compareParts(x.core, y.core);
  if (core) return core;
  // 1.2.0-beta.1 comes before 1.2.0.
  if (!x.beta.length || !y.beta.length) return y.beta.length - x.beta.length;
  return compareParts(x.beta, y.beta);
}

function compareParts(a: string[], b: string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const numbers = [a[i], b[i]].map((p) => /^\d+$/.test(p));
    if (numbers[0] && numbers[1]) return Number(a[i]) - Number(b[i]);
    if (numbers[0] !== numbers[1]) return numbers[0] ? -1 : 1;
    return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** The changelog text for one version. */
export function changelogSection(changelog: string, version: string): string {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) throw new Error(`CHANGELOG.md has no section for ${version}.`);
  const length = lines.slice(start + 1).findIndex((l) => l.startsWith('## ['));
  const end = length < 0 ? undefined : start + 1 + length;
  const text = lines.slice(start + 1, end).join('\n').trim();
  if (!text) throw new Error(`The CHANGELOG.md section for ${version} is empty.`);
  return text;
}

export function checkTag(tag: string, version: string, onMain: boolean): void {
  if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag)) {
    throw new Error(`"${tag}" is not a release tag such as v1.2.3.`);
  }
  if (tag !== `v${version}`) {
    throw new Error(`The tag is ${tag}, but package.json has version ${version}.`);
  }
  if (!onMain) throw new Error(`${tag} is not on the main branch.`);
}

/** Whether npm has this version. Stops if it came from other code. */
export function isPublished(registry: Registry, version: string, commit: string): boolean {
  const existing = registry.versions[version];
  if (!existing) return false;
  if (existing.gitHead !== commit) {
    throw new Error(
      `npm already has ${version}, from commit ${existing.gitHead ?? 'unknown'} instead of ${commit}. Release a new version.`,
    );
  }
  return true;
}

/** After a stable release, people on beta must not be left on something older. */
export function shouldMoveBeta(registry: Registry, version: string): boolean {
  const beta = registry['dist-tags'].beta;
  return !isBeta(version) && (!beta || compareVersions(beta, version) < 0);
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What npm knows about the package. Tries again when npm has a hiccup. */
export async function readRegistry(
  name: string,
  { fetch = globalThis.fetch as Fetch, sleep = pause } = {},
): Promise<Registry> {
  for (let attempt = 1; ; attempt++) {
    let problem: string;
    try {
      const reply = await fetch(`https://registry.npmjs.org/${name}`, {
        headers: { 'cache-control': 'no-cache' },
        signal: AbortSignal.timeout(30_000),
      });
      if (reply.ok) return (await reply.json()) as Registry;
      problem = `HTTP ${reply.status}`;
    } catch (err) {
      problem = (err as Error).message;
    }
    if (attempt === 5) throw new Error(`Could not read ${name} from npm: ${problem}.`);
    await sleep(attempt * 5_000);
  }
}

/** npm said the version exists. Wait until it shows, then check its commit. */
export async function confirmPublished(
  read: () => Promise<Registry>,
  version: string,
  commit: string,
  { minutes = 25, sleep = pause } = {},
): Promise<void> {
  for (let minute = 0; ; minute++) {
    if (isPublished(await read(), version, commit)) return;
    if (minute === minutes) break;
    await sleep(60_000);
  }
  throw new Error(
    `npm is still processing ${version}. Nothing is lost: run this workflow again later with the same tag.`,
  );
}
