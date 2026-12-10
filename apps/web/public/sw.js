// Gfloge service worker.
// - Pre-caches the app shell (HTML + its hashed assets) on install.
// - Serves navigations network-first with a cached app-shell fallback.
// - Serves hashed static assets cache-first.
// - Never caches API responses, map geo payloads or cross-origin requests.
//
// VERSION is replaced with a build stamp by vite.config.ts, so each deploy
// installs a fresh cache and retires the previous one.

const VERSION = '__GF_BUILD__'
const SHELL_CACHE = `gfloge-shell-${VERSION}`
const ASSET_CACHE = `gfloge-assets-${VERSION}`
const SHELL_URL = '/index.html'
const OFFLINE_URL = '/offline.html'

const CORE_ASSETS = [
  '/offline.html',
  '/manifest.webmanifest',
  '/icon-96.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(precache())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(
      keys
        .filter((key) => key.startsWith('gfloge-') && key !== SHELL_CACHE && key !== ASSET_CACHE)
        .map((key) => caches.delete(key))
    )
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('push', (event) => {
  let payload = { title: 'Gfloge', body: '', url: '/' }
  try {
    const parsed = event.data?.json()
    if (parsed && typeof parsed === 'object') payload = { ...payload, ...parsed }
  } catch {
    if (event.data) payload.body = event.data.text()
  }
  const url = payload.url ?? payload.data?.url ?? '/'
  event.waitUntil(self.registration.showNotification(payload.title ?? 'Gfloge', {
    body: payload.body ?? '',
    icon: '/icon-192.png',
    badge: '/icon-96.png',
    tag: payload.tag ?? 'gfloge',
    data: { url },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.url ?? '/', self.location.origin).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      if (client.url === url) return client.focus()
    }
    const existing = windows[0]
    if (existing) {
      await existing.navigate(url)
      return existing.focus()
    }
    return self.clients.openWindow(url)
  })())
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return
  // Geo payloads may arrive pre-compressed; leave them to the app's decoder.
  if (url.pathname.startsWith('/geo/')) return

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request))
    return
  }

  if (isStaticAsset(url.pathname)) {
    event.respondWith(cacheFirst(request))
  }
})

async function precache() {
  const shell = await caches.open(SHELL_CACHE)
  const assetsCache = await caches.open(ASSET_CACHE)
  const response = await fetch('/', { cache: 'reload' })
  if (!response.ok) throw new Error(`App shell request failed with ${response.status}`)
  const html = await response.clone().text()
  await shell.put('/', response.clone())
  await shell.put(SHELL_URL, response)

  const assets = extractAssets(html)
  await Promise.allSettled(assets.map(async (asset) => {
    try {
      const assetResponse = await fetch(asset, { cache: 'reload' })
      if (assetResponse.ok) {
        await shell.put(asset, assetResponse.clone())
        await assetsCache.put(asset, assetResponse)
      }
    } catch {
      // A missing optional asset must not fail the whole install.
    }
  }))

  await Promise.allSettled(CORE_ASSETS.map(async (asset) => {
    try {
      const assetResponse = await fetch(asset, { cache: 'reload' })
      if (assetResponse.ok) {
        await shell.put(asset, assetResponse.clone())
        await assetsCache.put(asset, assetResponse)
      }
    } catch {
      // Offline install or missing optional icon: keep the shell usable.
    }
  }))
}

function extractAssets(html) {
  const urls = new Set()
  const pattern = /(?:src|href)="([^"]+)"/g
  let match
  while ((match = pattern.exec(html))) {
    const value = match[1]
    if (!value.startsWith('/') || value.startsWith('//')) continue
    if (value.startsWith('/api/') || value.startsWith('/geo/')) continue
    if (value === '/manifest.webmanifest' || value === '/offline.html') continue
    urls.add(value)
  }
  return [...urls]
}

function isStaticAsset(pathname) {
  return pathname.startsWith('/assets/')
    || pathname === '/manifest.webmanifest'
    || pathname === '/apple-touch-icon.png'
    || /^\/icon-\d+\.png$/.test(pathname)
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5_000)
  try {
    const response = await fetch(request, { signal: controller.signal })
    if (response.ok && (response.headers.get('content-type') ?? '').includes('text/html')) {
      await cache.put(SHELL_URL, response.clone())
      await cache.put('/', response.clone())
    }
    return response
  } catch {
    return (await cache.match(SHELL_URL))
      ?? (await cache.match('/'))
      ?? (await cache.match(OFFLINE_URL))
      ?? Response.error()
  } finally {
    clearTimeout(timeout)
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSET_CACHE)
  const cached = await cache.match(request)
  if (cached) return cached
  try {
    const response = await fetch(request)
    if (response.ok) await cache.put(request, response.clone())
    return response
  } catch {
    return cached ?? Response.error()
  }
}
