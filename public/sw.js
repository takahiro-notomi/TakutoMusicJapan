'use strict';

// キャッシュ名は必ず "ekikaku-music-" で始める（同じサーバーの他アプリのキャッシュと区別するため）
// アプリ本体を更新したら SHELL_CACHE の版数を上げる
const PREFIX = 'ekikaku-music-';
const SHELL_CACHE = PREFIX + 'shell-v4';
const MEDIA_CACHE = PREFIX + 'media-v1'; // 音源とカバー画像。app.js の MEDIA_CACHE と揃える
const KEEP = [SHELL_CACHE, MEDIA_CACHE];

const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'playlist.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL.map((p) => new Request(p, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // 自分のプレフィックスの古い版だけ消す。他アプリのキャッシュには触らない
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(PREFIX) && !KEEP.includes(k)).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // 音源：保存済みならキャッシュ、なければネットワーク（保存は app.js 側で行う）
  if (url.pathname.endsWith('.mp3')) {
    if (req.headers.has('range')) return; // Range 付きはブラウザにそのまま任せる
    event.respondWith(caches.match(req, { cacheName: MEDIA_CACHE }).then((hit) => hit || fetch(req)));
    return;
  }

  // カバー画像：キャッシュ優先。初めて取ったら保存しておく
  if (url.pathname.includes('/covers/')) {
    event.respondWith(
      caches.open(MEDIA_CACHE).then((cache) =>
        cache.match(req).then((hit) => hit || fetch(req).then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        }))
      )
    );
    return;
  }

  // ページ・playlist.json など：ネットワーク優先で最新を取り、落ちていたらキャッシュ
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { cacheName: SHELL_CACHE, ignoreSearch: true })
          .then((hit) => hit || (req.mode === 'navigate' ? caches.match('index.html', { cacheName: SHELL_CACHE }) : Response.error()))
      )
  );
});
