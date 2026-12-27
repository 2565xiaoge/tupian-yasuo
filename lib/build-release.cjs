const { execFileSync } = require('node:child_process');
const { releaseOrigin } = require('./release-check.cjs');

// Reuse the regular build command on both Windows and Unix.
execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
  stdio: 'inherit',
  env: { ...process.env, SITE_RELEASE: '1', SITE_ORIGIN: releaseOrigin() },
});
