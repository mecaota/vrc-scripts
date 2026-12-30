// GitHub Releases から VPM の listing(index.json)を、README.md から配布ページを作る。
//
//   /index.html                       根の README.md
//   /<短い名前>/index.html            パッケージごとのページ(com.mecaota.gunner なら /gunner/)
//                                     Website/<短い名前>/README.md があればそれを、無ければパッケージの README.md を使う
//   /<短い名前>/guide/<言語>/         Website/<短い名前>/guide/<言語>/index.md
//
// 元のリポジトリ(legacy-repos.json)の Releases にある版も載せる。
// そのため、元のリポジトリと Releases は消してはいけない(アーカイブはよい)。
//
// 環境変数:
//   GITHUB_REPOSITORY  リポジトリの owner/name(GitHub Actions では自動で入る)
//   GITHUB_TOKEN       GitHub API に使うトークン(任意。回数の上限が上がる)
//   LISTING_URL        index.json の公開 URL(必須。github.io の URL は http に飛ぶので使えない)
//   SITE_DIR           出力先。リポジトリの根からの相対(既定 _site)
//   DEFAULT_BRANCH     README.md の相対リンクを解決するブランチ(既定 main)

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { Marked } from 'marked';
import { gfmHeadingId } from 'marked-gfm-heading-id';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const repo = requireEnv('GITHUB_REPOSITORY');
const [owner] = repo.split('/');
const listingUrl = requireEnv('LISTING_URL');
const siteDir = path.resolve(root, process.env.SITE_DIR || '_site');
const defaultBranch = process.env.DEFAULT_BRANCH || 'main';
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';

const websiteDir = path.join(root, 'Website');
const legacyRepos = JSON.parse(readFileSync(path.join(root, '.github', 'scripts', 'legacy-repos.json'), 'utf8'));
const repoUrl = `https://github.com/${repo}`;

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

async function main() {
  console.log(`Repository: ${repo}`);
  console.log(`Listing URL: ${listingUrl}`);

  // 1.0.0 までは元のリポジトリでもリリースする。同じ版が両方にあるときは先に入れた方が勝つ。
  // どちらの URL でも同じ zip(SHA256)になるよう、このリポジトリの版を先に入れる(元のリポジトリ側も同じ決まり)
  const manifests = await collectManifests(await fetchReleases(repo));
  for (const [name, legacyRepo] of Object.entries(legacyRepos)) {
    const legacy = await collectManifests(await fetchReleases(legacyRepo));
    manifests.push(...legacy.filter((manifest) => manifest.name === name));
  }

  const packages = readLocalPackages(manifests);
  mkdirSync(siteDir, { recursive: true });
  for (const file of ['styles.css', 'favicon.ico']) {
    cpSync(path.join(websiteDir, file), path.join(siteDir, file));
  }
  writeFileSync(path.join(siteDir, 'index.json'), `${JSON.stringify(buildListing(manifests), null, 2)}\n`);
  writeFileSync(path.join(siteDir, 'index.html'), renderTopPage(packages));
  for (const pkg of packages) {
    mkdirSync(path.join(siteDir, pkg.slug), { recursive: true });
    const guides = renderGuides(pkg);
    writeFileSync(path.join(siteDir, pkg.slug, 'index.html'), renderPackagePage(pkg, guides));
    console.log(`  ${pkg.name}: /${pkg.slug}/ (${pkg.released ?? '未公開'})`);
  }
  console.log(`Wrote ${manifests.length} version(s) to ${path.relative(root, siteDir)}/index.json`);
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Environment variable ${name} is required`);
  }
  return value;
}

async function fetchReleases(sourceRepo) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'vpm-listing-build',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const releases = [];
  for (let page = 1; ; page += 1) {
    const url = `https://api.github.com/repos/${sourceRepo}/releases?per_page=100&page=${page}`;
    const response = await fetch(url, { headers });
    if (!response.ok) {
      throw new Error(`GitHub API request failed: ${response.status} ${response.statusText} (${url})`);
    }
    const batch = await response.json();
    releases.push(...batch);
    if (batch.length < 100) {
      break;
    }
  }
  return releases.filter((release) => !release.draft);
}

async function collectManifests(releases) {
  const manifests = [];
  for (const release of releases) {
    for (const asset of release.assets ?? []) {
      if (!asset.name.endsWith('.zip')) {
        continue;
      }
      const manifest = await readManifestFromZip(asset.browser_download_url);
      if (!manifest) {
        console.warn(`Skipping ${asset.name} from release ${release.tag_name}: no valid package.json inside`);
        continue;
      }
      manifests.push(manifest);
    }
  }
  return manifests;
}

async function readManifestFromZip(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not download ${url}: ${response.status} ${response.statusText}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());

  // 壊れた添付ファイル1つで listing 全体を止めないよう、zip と JSON の誤りはその添付だけを飛ばす
  let manifest;
  try {
    const entries = unzipSync(bytes, { filter: (file) => file.name === 'package.json' });
    const entry = entries['package.json'];
    if (!entry) {
      return null;
    }
    manifest = JSON.parse(new TextDecoder('utf-8').decode(entry));
  } catch (error) {
    console.warn(`Could not read package.json from ${url}: ${error.message}`);
    return null;
  }
  if (typeof manifest.name !== 'string' || typeof manifest.version !== 'string') {
    return null;
  }
  manifest.url = url;
  manifest.zipSHA256 = createHash('sha256').update(bytes).digest('hex');
  return manifest;
}

// Packages/ の下のパッケージ。名前や説明はリポジトリの package.json に従い、版は公開済みの最新を使う
function readLocalPackages(manifests) {
  const packagesDir = path.join(root, 'Packages');
  return readdirSync(packagesDir)
    .filter((folder) => existsSync(path.join(packagesDir, folder, 'package.json')))
    .map((folder) => {
      const manifest = JSON.parse(stripBom(readFileSync(path.join(packagesDir, folder, 'package.json'), 'utf8')));
      const slug = manifest.name.split('.').pop();
      const page = [path.join(websiteDir, slug, 'README.md'), path.join(packagesDir, folder, 'README.md')].find(existsSync);
      return { ...manifest, slug, page, released: latestVersion(manifests, manifest.name) };
    });
}

function latestVersion(manifests, name) {
  const versions = manifests.filter((m) => m.name === name).map((m) => m.version);
  const stable = versions.filter((version) => !parseVersion(version)?.prerelease);
  return (stable.length ? stable : versions).sort(compareVersions).pop();
}

// Unity や Windows のエディタは、UTF-8 に BOM を付けて保存しがち
function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function buildListing(manifests) {
  const packages = {};
  for (const manifest of manifests) {
    packages[manifest.name] ??= { versions: {} };
    packages[manifest.name].versions[manifest.version] ??= manifest;
  }
  return { name: 'mecaota VRChat Scripts', id: 'com.mecaota.vrc-scripts.listing', author: owner, url: listingUrl, packages };
}

function renderTopPage(packages) {
  const readme = path.join(root, 'README.md');
  return renderPage({
    ROOT: '',
    EYEBROW: 'VPM Repository',
    TITLE: 'mecaota VRChat Scripts',
    DESCRIPTION: 'VRChat ワールド向け UdonSharp スクリプトの VPM リポジトリ',
    FOOTER: `${packages.length} packages`,
  }, {
    NAV: '',
    README_HTML: `<div class="packages">${packages.map((pkg) => `
<a class="package" href="${escapeHtml(pkg.slug)}/">
  <strong>${escapeHtml(pkg.displayName)}</strong> <span class="version">${escapeHtml(versionLabel(pkg))}</span>
  <span>${escapeHtml(pkg.description)}</span>
  <code>${escapeHtml(pkg.name)}</code>
</a>`).join('')}
</div>
${renderReadme(readme)}`,
  });
}

function renderPackagePage(pkg, guides) {
  const links = guides.map(({ lang, title }) =>
    `<a href="guide/${escapeHtml(lang)}/">${escapeHtml(title)}</a>`);
  return renderPage({
    ROOT: '../',
    EYEBROW: `VPM Package ${versionLabel(pkg)}`,
    TITLE: pkg.displayName,
    DESCRIPTION: pkg.description,
    FOOTER: `License: ${pkg.license} / ${pkg.name}`,
  }, {
    NAV: ['<a href="../">パッケージ一覧</a>', ...links].join('\n        '),
    README_HTML: renderReadme(pkg.page),
  });
}

function versionLabel(pkg) {
  return pkg.released ? `v${pkg.released}` : '未公開';
}

// text は HTML エスケープし、html はそのまま入れる
function renderPage(text, html) {
  const template = readFileSync(path.join(websiteDir, 'index.html'), 'utf8');
  const values = {
    AUTHOR_NAME: owner,
    AUTHOR_URL: `https://github.com/${owner}`,
    LISTING_URL: listingUrl,
    VCC_URL: `vcc://vpm/addRepo?url=${encodeURIComponent(listingUrl)}`,
    REPO_URL: repoUrl,
    RELEASES_URL: `${repoUrl}/releases`,
    ...text,
  };
  return template.replace(/\{\{\s*([A-Z_]+)\s*\}\}/g, (match, key) => {
    if (key in html) return html[key];
    if (key in values) return escapeHtml(values[key]);
    throw new Error(`Unknown placeholder ${match} in Website/index.html`);
  });
}

// Website/<短い名前>/guide/<言語>/index.md を HTML にする(画像は guide/img/ をそのまま公開)
function renderGuides({ slug }) {
  const guideDir = path.join(websiteDir, slug, 'guide');
  if (!existsSync(guideDir)) {
    return [];
  }
  const outDir = path.join(siteDir, slug, 'guide');
  cpSync(guideDir, outDir, { recursive: true, filter: (file) => !file.endsWith('.md') });
  const guideMarked = new Marked(gfmHeadingId(), { gfm: true });
  return readdirSync(guideDir).filter((name) => existsSync(path.join(guideDir, name, 'index.md'))).map((lang) => {
    const markdown = stripBom(readFileSync(path.join(guideDir, lang, 'index.md'), 'utf8'));
    const title = /^#\s+(.+)$/m.exec(markdown)?.[1] ?? 'Guide';
    const html = `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="../../../styles.css">
  <link rel="icon" href="../../../favicon.ico">
</head>
<body>
  <main class="container">
    <article class="markdown-body">
${guideMarked.parse(markdown)}
    </article>
  </main>
</body>
</html>
`;
    mkdirSync(path.join(outDir, lang), { recursive: true });
    writeFileSync(path.join(outDir, lang, 'index.html'), html);
    return { lang, title };
  });
}

function renderReadme(file) {
  if (!file) {
    return '';
  }
  // ページの見出しに名前がもう出ているので、先頭の H1 は落とす
  const markdown = stripBom(readFileSync(file, 'utf8')).replace(/^\s*#\s[^\n]*\n/, '');
  const baseDir = path.relative(root, path.dirname(file)).split(path.sep).join('/');
  return new Marked(gfmHeadingId(), {
    gfm: true,
    walkTokens(token) {
      if (token.type === 'link' || token.type === 'image') {
        token.href = absolutizeLink(token.href, token.type === 'image', baseDir);
      } else if (token.type === 'html') {
        // <img src="img/x.png" width="600"> のような生の HTML は marked がそのまま通す
        token.text = absolutizeHtmlUrls(token.text, baseDir);
      }
    },
  }).parse(markdown);
}

// README.md の相対リンクはリポジトリのファイルを指すので、配布ページからは GitHub の URL に直す
function absolutizeLink(href, isImage, baseDir) {
  if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) {
    return href;
  }
  const filePath = href.startsWith('/') ? href.slice(1) : path.posix.join(baseDir, href);
  return isImage
    ? `https://raw.githubusercontent.com/${repo}/${defaultBranch}/${filePath}`
    : `${repoUrl}/blob/${defaultBranch}/${filePath}`;
}

// 生の HTML の src と href も、Markdown のリンクや画像と同じように直す
function absolutizeHtmlUrls(html, baseDir) {
  return html.replace(/\b(src|href)=("|')([^"']*)\2/gi, (match, attr, quote, value) =>
    `${attr}=${quote}${absolutizeLink(value, attr.toLowerCase() === 'src', baseDir)}${quote}`);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(version ?? '');
  if (!match) {
    return null;
  }
  return {
    main: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : null,
  };
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) {
    return String(a).localeCompare(String(b));
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa.main[i] !== pb.main[i]) {
      return pa.main[i] - pb.main[i];
    }
  }
  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  const length = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < length; i += 1) {
    const x = pa.prerelease[i];
    const y = pb.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y);
    } else if (xNumeric) {
      return -1;
    } else if (yNumeric) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}
