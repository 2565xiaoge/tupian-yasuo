// Explicit post-deployment check against the corresponding local release artifact.
const { releaseOrigin, previewURL, checkOutput } = require('./release-check.cjs');

async function get(url, mime) {
  const response = await fetch(url, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000),
  });
  const type = response.headers.get('content-type') || '';
  if (response.status !== 200 || type.split(';')[0].trim().toLowerCase() !== mime ||
      (mime === 'text/html' && /charset\s*=/i.test(type) && !/charset\s*=\s*"?utf-8\b/i.test(type)))
    throw new Error('Unexpected response for ' + url + ' (' + response.status + ', ' + type + ')');
  return response;
}

async function verify() {
  const origin = releaseOrigin();
  const local = checkOutput('build', origin);
  const home = await get(origin + '/', 'text/html');
  const html = new TextDecoder('utf-8', { fatal: true }).decode(await home.arrayBuffer());
  const preview = previewURL(html, origin);
  if (preview.href !== local.preview.href) throw new Error('Live preview URL differs from release');
  const image = await get(preview, 'image/png');
  if (!Buffer.from(await image.arrayBuffer()).equals(local.png))
    throw new Error('Live PNG differs from release');
  console.log('Verified release metadata and preview at ' + origin);
}

verify().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
