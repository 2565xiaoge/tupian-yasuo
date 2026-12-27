const fs = require('node:fs');
const path = require('node:path');

function releaseOrigin() {
  if (!process.env.SITE_ORIGIN) throw new Error('Release requires SITE_ORIGIN');
  const url = new URL(process.env.SITE_ORIGIN);
  if (url.protocol !== 'https:' || url.href !== url.origin + '/' ||
      !url.hostname.includes('.') || /^[\d.]+$/.test(url.hostname) ||
      /(?:^|\.)(?:localhost|local|test|invalid|example)\.?$/i.test(url.hostname))
    throw new Error('SITE_ORIGIN must be the public HTTPS site origin for release');
  return url.origin;
}

function previewURL(html, origin) {
  const head = html.split('</head>')[0];
  const tags = head.match(/<(?:link|meta)\s[^>]+>/gi) || [];
  const attr = (marker, name) => {
    const matches = tags.filter(tag => tag.includes(marker));
    if (matches.length !== 1) throw new Error('Missing or duplicate ' + marker);
    return new RegExp('\\s' + name + '="([^"]+)"').exec(matches[0])?.[1];
  };
  if (!/<meta\s+charset="utf-8"/i.test(head.slice(0, 1024)) ||
      attr('rel="canonical"', 'href') !== origin + '/' ||
      attr('property="og:url"', 'content') !== origin + '/')
    throw new Error('Invalid release charset or page URL');
  const preview = new URL(attr('property="og:image"', 'content'));
  if (preview.origin !== origin || preview.username || preview.password ||
      !preview.pathname.endsWith('.png') || preview.search || preview.hash)
    throw new Error('Invalid release preview URL');
  return preview;
}

function checkOutput(output, origin) {
  const html = fs.readFileSync(path.join(output, 'index.html'), 'utf8');
  const preview = previewURL(html, origin);
  const png = fs.readFileSync(path.join(output, preview.pathname));
  if (!png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    throw new Error('Invalid release preview PNG');
  return { preview, png };
}

module.exports = { releaseOrigin, previewURL, checkOutput };
