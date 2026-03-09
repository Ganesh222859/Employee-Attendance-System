const CACHE_NAME = 'attendance-app-v2';
const STATIC_ASSETS = [
    '/',
    '/index.html',
    '/app.js',
    '/icon.svg',
    '/manifest.json'
];

// External CDN resources to cache for offline use
const CDN_ASSETS = [
    'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap',
    'https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=swap',
    'https://cdn.jsdelivr.net/npm/chart.js',
    'https://cdn.jsdelivr.net/npm/canvas-confetti@1.6.0/dist/confetti.browser.min.js'
];

// Install: Pre-cache core static assets
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(async (cache) => {
            // Cache local assets (must succeed)
            await cache.addAll(STATIC_ASSETS);
            // Cache CDN assets (best-effort, don't fail install if CDN is down)
            for (const url of CDN_ASSETS) {
                try { await cache.add(url); } catch (e) { console.warn('CDN cache skip:', url); }
            }
        })
    );
    self.skipWaiting();
});

// Activate: Clean up old caches
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((cacheNames) => {
            return Promise.all(
                cacheNames
                    .filter((name) => name !== CACHE_NAME)
                    .map((name) => caches.delete(name))
            );
        })
    );
    self.clients.claim(); // Take control of all pages immediately
});

// Fetch: Stale-While-Revalidate for static, Network-first for API
self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    // Skip non-GET and API requests entirely (let them go to network)
    if (event.request.method !== 'GET') return;
    if (url.pathname.startsWith('/api/')) return;

    // For static assets and CDN: Stale-While-Revalidate
    // Serve from cache instantly, then update cache in background
    event.respondWith(
        caches.open(CACHE_NAME).then(async (cache) => {
            const cachedResponse = await cache.match(event.request);
            const fetchPromise = fetch(event.request).then((networkResponse) => {
                // Only cache successful responses
                if (networkResponse && networkResponse.ok) {
                    cache.put(event.request, networkResponse.clone());
                }
                return networkResponse;
            }).catch(() => null); // Silently fail if offline

            // Return cached version immediately, or wait for network
            return cachedResponse || fetchPromise;
        })
    );
});
