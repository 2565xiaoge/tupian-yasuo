import {
  serveExample,
  cleanupCache,
  cacheOrNetwork,
  cacheBasics,
  checkCache,
  cacheAdditionalProcessors,
  serveShareTarget,
} from './util';
import { shouldCacheDynamically } from './to-cache';

// Give TypeScript the correct global.
declare var self: ServiceWorkerGlobalScope;

const versionedCache = 'tupian-static-' + VERSION;
const dynamicCache = 'tupian-examples-v2';
let caching: Promise<void> | undefined;
let refreshing: Promise<void> | undefined;

function requestCache(action: string): Promise<void> {
  if (action === 'check-cache') return checkCache(versionedCache);
  if (refreshing) return refreshing;
  if (action === 'refresh-codecs') {
    // Only another forced refresh can satisfy a repair request.
    refreshing = (caching || Promise.resolve()).catch(() => {})
      .then(() => cacheAdditionalProcessors(versionedCache, true))
      .finally(() => { refreshing = undefined; });
    return refreshing;
  }
  if (!caching) caching = cacheAdditionalProcessors(versionedCache)
    .finally(() => { caching = undefined; });
  return caching;
}

self.addEventListener('install', event => {
  event.waitUntil(cacheBasics(versionedCache));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // Only retire old chunks on a cold activation, never underneath a live tab.
    if (!(await self.clients.matchAll({ includeUncontrolled: true })).length) {
      for (const name of await caches.keys()) {
        if (name.startsWith('tupian-static-') && name !== versionedCache)
          await caches.delete(name);
      }
    }
    await caches.delete('tupian-examples-v1');
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Don't care about other-origin URLs
  if (url.origin !== location.origin) return;

  if (url.pathname === '/editor') {
    event.respondWith(Response.redirect('/'));
    return;
  }

  if (
    url.pathname === '/' &&
    url.searchParams.has('share-target') &&
    event.request.method === 'POST'
  ) {
    serveShareTarget(event);
    return;
  }

  // We only care about GET from here on in.
  if (event.request.method !== 'GET') return;

  if (shouldCacheDynamically(url.pathname)) {
    serveExample(event, dynamicCache);
    cleanupCache(event, dynamicCache, ASSETS);
    return;
  }

  cacheOrNetwork(event, versionedCache);
});

self.addEventListener('message', (event) => {
  switch (event.data) {
    case 'check-cache':
    case 'refresh-codecs':
    case 'cache-all':
      event.waitUntil(requestCache(event.data).then(
        () => event.ports[0]?.postMessage({ version: VERSION, ready: true }),
        error => event.ports[0]?.postMessage({
          version: VERSION, ready: false, missing: error instanceof Error ? error.message : '',
        }),
      ));
      break;
    case 'skip-waiting':
      event.waitUntil(self.skipWaiting());
      break;
  }
});
