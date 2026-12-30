// Packages/ の下の全パッケージを扱う道具。依存ライブラリは使わない。
//
//   node .github/scripts/packages.mjs verify
//       パッケージの形を、Unity を使わずに確かめる。問題があれば終了コード 1
//   node .github/scripts/packages.mjs unreleased
//       まだ公開していない版のパッケージを、[{"name","version"}] の JSON で出す
//   node .github/scripts/packages.mjs bump <パッケージ名> <版>
//       package.json の version だけを書き換える
//
// 公開済みの版は、このリポジトリのタグ「<パッケージ名>-<版>」と、モノレポ化の前のリポジトリ
// (legacy-repos.json)のタグ「<版>」の両方から調べる。

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const legacyRepos = JSON.parse(readFileSync(path.join(root, '.github', 'scripts', 'legacy-repos.json'), 'utf8'));

// Semantic Versioning 2.0.0(ビルドメタデータは使わない)
const num = '(?:0|[1-9]\\d*)';
const pre = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const semver = new RegExp(`^${num}\\.${num}\\.${num}(?:-${pre}(?:\\.${pre})*)?$`);

const packages = readdirSync(path.join(root, 'Packages'))
  .filter((name) => existsSync(path.join(root, 'Packages', name, 'package.json')))
  .map((folder) => ({ folder, dir: path.join(root, 'Packages', folder), manifest: readManifest(folder) }));

const [command, ...args] = process.argv.slice(2);
if (command === 'verify') verify();
else if (command === 'unreleased') unreleased();
else if (command === 'bump') bump(...args);
else die('使い方: packages.mjs verify | unreleased | bump <パッケージ名> <版>');

function readManifest(folder) {
  // Unity や Windows のエディタは、UTF-8 に BOM を付けて保存しがち
  return JSON.parse(readFileSync(path.join(root, 'Packages', folder, 'package.json'), 'utf8').replace(/^\uFEFF/, ''));
}

function die(message) {
  console.error(process.env.GITHUB_ACTIONS ? `::error::${message}` : message);
  process.exit(1);
}

function publishedVersions(name) {
  const tags = (remote) =>
    execFileSync('git', ['ls-remote', '--tags', '--refs', remote], { cwd: root, encoding: 'utf8' })
      .split('\n').filter(Boolean).map((line) => line.split('\trefs/tags/')[1]);
  const own = tags('origin').filter((tag) => tag.startsWith(`${name}-`)).map((tag) => tag.slice(name.length + 1));
  const legacy = legacyRepos[name] ? tags(`https://github.com/${legacyRepos[name]}`) : [];
  return [...own, ...legacy].filter((version) => semver.test(version));
}

function unreleased() {
  const result = packages
    .map(({ manifest: { name, version } }) => ({ name, version }))
    .filter(({ name, version }) => !publishedVersions(name).includes(version));
  console.log(JSON.stringify(result));
}

function bump(name, version) {
  const target = packages.find((p) => p.manifest.name === name);
  if (!target) die(`${name} がありません。使える名前: ${packages.map((p) => p.manifest.name).join(', ')}`);
  if (!semver.test(version ?? '')) {
    die('バージョンは 1.2.3 や 1.2.3-beta.1 の形で、先頭の v や空白を付けずに入力してください');
  }
  const published = publishedVersions(name);
  if (published.includes(version)) die(`${name} ${version} はもう公開しています`);
  // 正式版は正式版とだけ比べる(次の版の beta を出したあとでも、今の版の修正を出せるように)
  const latest = published.filter((v) => version.includes('-') || !v.includes('-')).sort(compareVersions).pop();
  if (latest && compareVersions(version, latest) < 0) die(`${version} は公開済みの最新 ${latest} より前の版です`);

  // 最上位の version の値だけを置き換え、ほかの書式はそのまま残す
  const file = path.join(target.dir, 'package.json');
  const text = readFileSync(file, 'utf8');
  const parse = (json) => JSON.parse(json.replace(/^\uFEFF/, ''));
  const expected = JSON.stringify({ ...parse(text), version });
  const updated = [...text.matchAll(/("version"\s*:\s*")([^"\\]*)(")/g)]
    .map((m) => text.slice(0, m.index) + m[1] + version + m[3] + text.slice(m.index + m[0].length))
    .find((candidate) => JSON.stringify(parse(candidate)) === expected);
  if (updated === undefined) die(`${file} の version を書き換えられませんでした`);
  writeFileSync(file, updated);
  if (updated === text) console.log(`package.json はすでに ${version} です`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${updated !== text}\n`);
}

function compareVersions(a, b) {
  const split = (v) => {
    const [core, ...rest] = v.split('-');
    return { core: core.split('.').map(Number), pre: rest.length ? rest.join('-').split('.') : [] };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i += 1) {
    if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  }
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i += 1) {
    const [p, q] = [x.pre[i], y.pre[i]];
    const [pNum, qNum] = [/^\d+$/.test(p), /^\d+$/.test(q)];
    if (pNum && qNum && Number(p) !== Number(q)) return Number(p) - Number(q);
    if (pNum !== qNum) return pNum ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return x.pre.length - y.pre.length;
}

function verify() {
  const errors = [];
  const guids = new Map(); // GUID はパッケージをまたいでも重複してはいけない
  for (const { folder, dir, manifest } of packages) {
    const fail = (message) => errors.push(`${folder}: ${message}`);
    verifyManifest(folder, manifest, fail);
    verifyChangelog(dir, manifest, fail);
    verifyMeta(dir, guids, fail);
  }
  if (packages.length === 0) errors.push('Packages/ の下にパッケージがありません');
  for (const error of errors) console.log(process.env.GITHUB_ACTIONS ? `::error::${error}` : error);
  const summary = packages.map((p) => `${p.manifest.name} ${p.manifest.version}`).join('、');
  console.log(errors.length ? `${errors.length} 件の問題` : `問題なし(${summary}、.meta ${guids.size} 個)`);
  process.exit(errors.length ? 1 : 0);
}

function verifyManifest(folder, manifest, fail) {
  for (const key of ['name', 'displayName', 'version', 'unity', 'description', 'license', 'author']) {
    if (!manifest[key]) fail(`package.json に ${key} がありません`);
  }
  if (manifest.name !== folder) fail(`フォルダ名と package.json の name(${manifest.name})が違います`);
  if (!semver.test(manifest.version ?? '')) fail(`version が SemVer の形ではありません: ${manifest.version}`);
  if (!manifest.vpmDependencies?.['com.vrchat.worlds']) fail('vpmDependencies に com.vrchat.worlds がありません');
  if (Object.keys(manifest.dependencies ?? {}).length) {
    fail('dependencies(UPM の依存)は使いません。vpmDependencies に書きます');
  }
}

// CHANGELOG.md があるパッケージでは、今の版の節があり、日付の仮置き YYYY-MM-DD が残っていないこと
function verifyChangelog(dir, manifest, fail) {
  const file = path.join(dir, 'CHANGELOG.md');
  if (!existsSync(file) || !manifest.version) return;
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const heading = new RegExp(`^##\\s*\\[?${manifest.version.replace(/\./g, '\\.')}\\]?(?![0-9A-Za-z.-]).*$`, 'm').exec(text);
  if (!heading) {
    fail(`CHANGELOG.md に ${manifest.version} の節がありません`);
    return;
  }
  const rest = text.slice(heading.index + heading[0].length);
  const next = /^##\s/m.exec(rest);
  if ((heading[0] + (next ? rest.slice(0, next.index) : rest)).includes('YYYY-MM-DD')) {
    fail(`CHANGELOG.md の ${manifest.version} の節に、日付の仮置き YYYY-MM-DD が残っています`);
  }
}

// Unity に取り込まれる物に .meta があり、相手の無い .meta と GUID の重複が無いこと
function verifyMeta(dir, guids, fail) {
  const ignored = (name) => name.startsWith('.') || name.endsWith('~') || name.toLowerCase() === 'cvs' || name.endsWith('.tmp');
  const names = new Set(readdirSync(dir));
  for (const name of names) {
    if (ignored(name)) continue;
    const full = path.join(dir, name);
    const shown = path.relative(root, full).split(path.sep).join('/');
    if (!name.endsWith('.meta')) {
      if (!names.has(`${name}.meta`)) fail(`.meta が無い: ${shown}`);
      if (statSync(full).isDirectory()) verifyMeta(full, guids, fail);
      continue;
    }
    if (!names.has(name.slice(0, -5))) fail(`相手の無い .meta: ${shown}`);
    const guid = /^guid:\s*([0-9a-f]{32})/m.exec(readFileSync(full, 'utf8'))?.[1];
    if (!guid) fail(`GUID の無い .meta: ${shown}`);
    else if (guids.has(guid)) fail(`GUID の重複: ${shown} と ${guids.get(guid)}`);
    else guids.set(guid, shown);
  }
}
