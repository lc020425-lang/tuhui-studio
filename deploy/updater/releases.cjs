'use strict';

const {
  requireThat,
  validateManifest,
  validateVersion
} = require('./contract.cjs');
async function boundedJson(response, max = 262144) {
  requireThat(response.ok, 'RELEASE_UNAVAILABLE', '无法读取发布信息，请检查服务器 GitHub 权限与网络', 503);
  let size = 0;
  const parts = [];
  try {
    for await (const value of response.body) {
      size += value.length;
      requireThat(size <= max, 'RELEASE_TOO_LARGE', '发布信息超过大小限制', 503);
      parts.push(value);
    }
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    throw error;
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    requireThat(false, 'INVALID_RELEASE', '发布清单不是有效 JSON', 503);
  }
}
function createReleaseClient({
  repository,
  imageRepository,
  token = '',
  fetch: fetcher = fetch
}) {
  requireThat(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9._-]{0,99}$/.test(repository));
  requireThat(imageRepository === 'ghcr.io/' + repository);
  const api = 'https://api.github.com/repos/' + repository;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ai-drawing-platform-updater',
    ...(token ? {
      Authorization: 'Bearer ' + token
    } : {})
  };
  const request = (url, h = headers) => fetcher(url, {
    headers: h,
    redirect: 'manual',
    signal: AbortSignal.timeout(20000)
  });
  return {
    async latest() {
      const release = await boundedJson(await request(api + '/releases/latest'));
      requireThat(!release.draft && !release.prerelease && typeof release.tag_name === 'string' && release.tag_name.startsWith('v'), 'INVALID_RELEASE', '只支持正式稳定版本', 503);
      const version = validateVersion(release.tag_name.slice(1));
      const assets = Array.isArray(release.assets) ? release.assets.filter(a => a.name === 'release-manifest.json') : [];
      requireThat(assets.length === 1 && Number.isSafeInteger(assets[0].id) && assets[0].id > 0, 'INVALID_RELEASE', '此版本缺少唯一发布清单', 503);
      let response = await request(api + '/releases/assets/' + assets[0].id, {
        ...headers,
        Accept: 'application/octet-stream'
      });
      if (response.status === 302) {
        const location = response.headers.get('location');
        let destination;
        try {
          destination = new URL(location);
        } catch {
          requireThat(false);
        }
        requireThat(destination.protocol === 'https:' && destination.hostname === 'release-assets.githubusercontent.com' && !destination.username && !destination.password && !destination.port, 'UNTRUSTED_REDIRECT', '拒绝不可信发布资产重定向', 503);
        response = await request(destination.href, {
          'User-Agent': 'ai-drawing-platform-updater',
          Accept: 'application/octet-stream'
        });
      }
      const manifest = validateManifest(await boundedJson(response), imageRepository);
      requireThat(manifest.version === version, 'INVALID_RELEASE', '标签与发布清单版本不一致', 503);
      requireThat(typeof release.published_at === 'string' && Number.isFinite(Date.parse(release.published_at)), 'INVALID_RELEASE', '发布日期无效', 503);
      return {
        ...manifest,
        notes: typeof release.body === 'string' ? release.body.slice(0, 20000) : '',
        publishedAt: release.published_at,
        url: 'https://github.com/' + repository + '/releases/tag/v' + version
      };
    }
  };
}
module.exports = {
  createReleaseClient,
  boundedJson
};
