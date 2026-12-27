import { initial, theRest } from './to-cache';

// Give TypeScript the correct global.
declare var self: ServiceWorkerGlobalScope;

export function cacheOrNetwork(event: FetchEvent, cacheName: string): void {
  event.respondWith((async () => {
    const request = event.request;
    const opts = { ignoreSearch: true };
    const hit = await (await caches.open(cacheName)).match(request, opts);
    if (hit) return hit;
    // A diagnostic worker must not recover a missing chunk from another release.
    const probe = (url: string) => new URL(url).searchParams.get('offline-probe') === '1';
    const client = event.clientId ? await self.clients.get(event.clientId).catch(() => undefined) : undefined;
    if ((request.destination === 'worker' && probe(request.url)) ||
        (client?.type === 'worker' && probe(client.url)))
      return new Response('Missing offline resource', { status: 503 });
    // Existing clients may still reference a previous release's hashed chunks.
    if (new URL(request.url).pathname.startsWith('/c/')) {
      for (const name of await caches.keys()) {
        if (!name.startsWith('tupian-static-') || name === cacheName) continue;
        const previous = await (await caches.open(name)).match(request);
        if (previous) return previous;
      }
    }
    return fetch(request);
  })());
}

// Only the page can add an example after decoding it successfully.
export function serveExample(event: FetchEvent, cacheName: string) {
  const { request } = event;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName).catch(() => undefined);
    if (request.cache !== 'reload') {
      const cached = await cache?.match(request).catch(() => undefined);
      if (cached?.ok) return cached;
    }
    return fetch(request, { cache: 'no-cache' });
  })());
}

interface Share {
  files: Promise<File[]>;
  finish(): void;
  client?: string;
}
const shares = new Map<string, Share>();

export function serveShareTarget(event: FetchEvent) {
  const token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  const files = event.request.formData().then(data =>
    data.getAll('file').filter((value): value is File => value instanceof File),
  ).catch(() => []);
  event.waitUntil(new Promise<void>(resolve => {
    const finish = () => {
      shares.delete(token);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 45000);
    shares.set(token, { files, finish });
  }));
  event.respondWith(Response.redirect('/?share-target=' + token, 303));
}

self.addEventListener('message', event => {
  if (event.data?.action !== 'receive-share') return;
  const token = event.data.token;
  const share = shares.get(token);
  const client = event.source;
  const port = event.ports[0];
  if (!port) return;
  if (!share || !client || !('id' in client) ||
      new URL(client.url).searchParams.get('share-target') !== token ||
      (share.client && share.client !== client.id)) {
    port.postMessage([]);
    return;
  }
  share.client = client.id;
  port.onmessage = () => {
    port.close();
    share.finish();
  };
  event.waitUntil(share.files.then(files => port.postMessage(files)));
});

export function cleanupCache(
  event: FetchEvent,
  cacheName: string,
  keepAssets: string[],
) {
  event.waitUntil(
    (async function () {
      const cache = await caches.open(cacheName);

      // Clean old entries from the dynamic cache.
      const requests = await cache.keys();
      const promises = requests.map((cachedRequest) => {
        // Get pathname without leading /
        const assetPath = new URL(cachedRequest.url).pathname.slice(1);
        // If it isn't one of our keepAssets, we don't need it anymore.
        if (!keepAssets.includes(assetPath)) return cache.delete(cachedRequest);
      });

      await Promise.all<any>(promises);
    })(),
  );
}

function validAsset(request: Request, response?: Response) {
  if (!response?.ok || response.headers.get('Content-Length') === '0') return false;
  const path = new URL(request.url).pathname;
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (path === '/') return type === 'text/html';
  if (path.endsWith('.wasm')) return type === 'application/wasm';
  if (path.endsWith('.js')) return !!type && /(?:java|ecma)script$/.test(type);
  return type !== 'text/html';
}

// Check the complete manifest without consulting the network or older caches.
export async function checkCache(cacheName: string) {
  const resources = await theRest;
  for (const url of new Set([...initial, ...resources])) {
    const request = new Request(url);
    try {
      const response = await caches.match(request, { cacheName });
      if (!response || !validAsset(request, response) || !(await response.blob()).size)
        throw new Error();
    } catch {
      throw new Error(new URL(request.url).pathname.split('/').pop() || '首页');
    }
  }
}

// Bound concurrent transfers and abort a stalled fill so a later retry can start fresh.
async function fill(cacheName: string, urls: string[], refresh: true | Set<string>) {
  const cache = await caches.open(cacheName);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 85000);
  let cursor = 0;
  const lane = async () => {
    while (cursor < urls.length) {
      const url = urls[cursor++];
      const force = refresh === true || refresh.has(url);
      const request = new Request(url, { cache: force ? 'reload' : 'no-cache', signal: controller.signal });
      try {
        if (!force && validAsset(request, await cache.match(request))) continue;
        const response = await fetch(request);
        if (!validAsset(request, response)) throw new Error();
        await cache.put(request, response);
      } catch {
        const path = new URL(request.url).pathname;
        throw new Error(path.split('/').pop() || '首页');
      }
    }
  };
  const lanes = Array.from({ length: Math.min(4, urls.length) }, lane);
  try {
    await Promise.all(lanes);
  } catch (error) {
    // A repair queued behind this fill must also wait for pending cache.put calls.
    cursor = urls.length;
    controller.abort();
    await Promise.allSettled(lanes);
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export function cacheBasics(cacheName: string) {
  return fill(cacheName, initial, true);
}

export async function cacheAdditionalProcessors(cacheName: string, refresh = false) {
  // Keep the versioned page shell pinned while repairing codec resources.
  const resources = await theRest;
  const urls = Array.from(new Set([...initial, ...resources]));
  await fill(cacheName, urls, new Set(refresh ? urls.filter(url => url !== '/') : []));
  if (refresh) await checkCache(cacheName);
}
