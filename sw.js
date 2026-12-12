/* Public app shell only. Personal workouts live in the application's own device storage. */
const base = new URL(self.registration.scope)
const prefix = 'wiyyak-offline:' + base.pathname + ':'
const version = prefix + 'v1:'
const metadata = version + 'index'
const stateKey = new URL('__offline_index__', base).href
const equipment = ['leg-press', 'dumbbell', 'cable', 'pulldown', 'chest-press']
const localFiles = [
  'manifest.webmanifest',
  'favicon.svg',
  'icon-192.png',
  'icon-512.png',
  ...equipment.map((name) => 'equipment/' + name + '.jpg'),
]

function publicPath(url) {
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return null
  return url.pathname.slice(base.pathname.length)
}

function isEntry(url) {
  const path = publicPath(url)
  return !url.search && (path === '' || path === 'index.html')
}

function optionalPack(path) {
  return /^(?:speech-v1|p3-ocr-v1|import-tools)\/[\w./-]+\.(?:m?js|wasm|onnx|json|gz)$/i.test(
    path || '',
  )
}

function isAsset(url) {
  const path = publicPath(url)
  if (!path || [...url.searchParams.keys()].some((key) => key !== 'v' && key !== 'dpl'))
    return false
  return (
    optionalPack(path) ||
    localFiles.includes(path) ||
    path === 'app.js' ||
    path === 'styles.css' ||
    /^(?:assets|_next\/static)\/[\w@./()-]+\.(?:m?js|css|woff2?|ttf|otf|png|jpe?g|svg|webp|avif)$/i.test(
      path,
    )
  )
}

function cacheable(response) {
  return (
    response.ok &&
    response.status === 200 &&
    !response.redirected &&
    !/(?:^|[,\s])(?:private|no-store)(?:$|[,\s=])/i.test(
      response.headers.get('cache-control') || '',
    ) &&
    !/(?:^|[,\s])(?:cookie|authorization|\*)(?:$|[,\s])/i.test(response.headers.get('vary') || '')
  )
}

function getPublic(url, html = false) {
  return fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-cache',
    headers: html ? { Accept: 'text/html' } : undefined,
  })
}

async function state() {
  const index = await caches.open(metadata)
  const saved = await index.match(stateKey)
  return saved ? saved.json() : []
}

function htmlAssets(html) {
  const urls = new Set()
  for (const [tag] of html.matchAll(/<(?:link|script)\b[^>]*>/gi)) {
    const attr = /\s(?:src|href)\s*=\s*["']([^"']+)["']/i.exec(tag)
    if (!attr) continue
    const url = new URL(attr[1].replace(/&amp;/g, '&'), base)
    if (isAsset(url) && /\.(?:m?js|css)$/.test(url.pathname)) urls.add(url.href)
  }
  return [...urls]
}

async function putAsset(cache, value) {
  const url = new URL(value, base)
  if (!isAsset(url)) return
  const response = await getPublic(url)
  // Pages and other static hosts can return their HTML error or application fallbacks for assets.
  if (!cacheable(response) || /text\/html/i.test(response.headers.get('content-type') || ''))
    throw new Error('Public asset unavailable')
  await cache.put(url.href, response)
}

let refreshing
function refresh() {
  if (!refreshing)
    refreshing = buildSnapshot().finally(() => {
      refreshing = undefined
    })
  return refreshing
}

async function buildSnapshot() {
  const response = await getPublic(base.href, true)
  if (!cacheable(response) || !/text\/html/i.test(response.headers.get('content-type') || ''))
    throw new Error('Public HTML unavailable')
  const html = await response.clone().text()
  const critical = htmlAssets(html)
  if (!critical.some((value) => /\.m?js$/.test(new URL(value).pathname)))
    throw new Error('Application bundle unavailable')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html))
  const signature = [...new Uint8Array(digest).slice(0, 12)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  const name = version + signature
  const cache = await caches.open(name)
  const previous = await state()

  // Published release files are content-hashed. The HTML becomes the fallback only after
  // its scripts and styles have all arrived. The previous complete release remains available.
  if (!previous.includes(name) || !(await cache.match(base.href))) {
    try {
      await Promise.all(critical.map((url) => putAsset(cache, url)))
      await Promise.allSettled(localFiles.map((path) => putAsset(cache, path)))
      await cache.put(base.href, response)
    } catch (error) {
      if (!previous.includes(name)) await caches.delete(name)
      throw error
    }
  }

  if (previous[0] !== name) {
    const retained = [name, ...previous.filter((item) => item !== name)].slice(0, 2)
    const index = await caches.open(metadata)
    await index.put(stateKey, new Response(JSON.stringify(retained)))
    await Promise.all(
      (await caches.keys())
        .filter((item) => item.startsWith(version) && item !== metadata && !retained.includes(item))
        .map((item) => caches.delete(item)),
    )
  }
  return name
}

self.addEventListener('install', (event) => {
  // An update waits for existing tabs to close. A first installation activates immediately.
  event.waitUntil(refresh())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await Promise.all(
        (await caches.keys())
          .filter((name) => name.startsWith(prefix) && !name.startsWith(version))
          .map((name) => caches.delete(name)),
      )
      await self.clients.claim()
    })(),
  )
})

async function findCached(url) {
  for (const name of await state()) {
    const cache = await caches.open(name)
    const response = await cache.match(url)
    if (response) return response
  }
  return Response.error()
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (
    request.method !== 'GET' ||
    request.headers.has('authorization') ||
    request.headers.has('range')
  )
    return
  const url = new URL(request.url)
  if (request.mode === 'navigate' && isEntry(url)) {
    event.respondWith(
      (async () => {
        try {
          const online = await fetch(request)
          if (online.ok) event.waitUntil(refresh().catch(() => {}))
          return online
        } catch {
          return findCached(base.href)
        }
      })(),
    )
    return
  }
  if (request.mode === 'navigate' || !isAsset(url)) return
  event.respondWith(
    (async () => {
      if (optionalPack(publicPath(url))) {
        const saved = await findCached(url.href)
        if (saved.ok) return saved
      }
      try {
        // Only explicitly public static files use anonymous requests. All other requests pass through.
        const online = await getPublic(url)
        if (cacheable(online) && !/text\/html/i.test(online.headers.get('content-type') || '')) {
          const copy = online.clone()
          event.waitUntil(
            (async () => {
              const [name] = await state()
              if (name) await (await caches.open(name)).put(url.href, copy)
            })().catch(() => {}),
          )
        }
        return online
      } catch {
        return findCached(url.href)
      }
    })(),
  )
})

self.addEventListener('message', (event) => {
  if (
    event.data?.type !== 'WIYYAK_WARM' ||
    !event.source?.url ||
    !isEntry(new URL(event.source.url))
  )
    return
  const urls = new Set(
    (Array.isArray(event.data.assets) ? event.data.assets : [])
      .filter((value) => {
        if (typeof value !== 'string') return false
        try {
          return isAsset(new URL(value))
        } catch {
          return false
        }
      })
      .slice(0, 128),
  )
  event.waitUntil(
    (async () => {
      const name = await refresh()
      const cache = await caches.open(name)
      await Promise.allSettled(
        [...urls].map(async (url) => {
          if (!(await cache.match(url))) await putAsset(cache, url)
        }),
      )
    })().catch(() => {}),
  )
})
