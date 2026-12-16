'use strict';

// 同じサーバーの他アプリとぶつからないよう、保存キー・キャッシュ名には必ずプレフィックスを付ける
const STORE_PREFIX = 'ekikakuMusic:';
const MEDIA_CACHE = 'ekikaku-music-media-v1'; // 音源とカバー画像。sw.js の MEDIA_CACHE と揃える

const $ = (id) => document.getElementById(id);
const audio = $('audio');
const el = {
  app: $('app'),
  art: $('art'),
  title: $('title'),
  artist: $('artist'),
  miniArt: $('miniArt'),
  miniTitle: $('miniTitle'),
  miniArtist: $('miniArtist'),
  repeatBtn: $('repeatBtn'),
  wakeBtn: $('wakeBtn'),
  cacheBtn: $('cacheBtn'),
  resetBtn: $('resetBtn'),
  modeLabel: $('modeLabel'),
  listSub: $('listSub'),
  list: $('trackList'),
  seek: $('seek'),
  curTime: $('curTime'),
  remTime: $('remTime'),
  playBtn: $('playBtn'),
  prevBtn: $('prevBtn'),
  nextBtn: $('nextBtn'),
  volume: $('volume'),
  netStatus: $('netStatus'),
  cacheStatus: $('cacheStatus'),
  queueBtn: $('queueBtn'),
  cacheProgress: $('cacheProgress'),
  cacheBar: $('cacheBar'),
  toast: $('toast'),
  tapeTitle: $('tapeTitle'),
  deckSwitch: $('deckSwitch'),
  themeColor: document.querySelector('meta[name="theme-color"]'),
};

const state = {
  playlistTitle: '',
  defaultOrder: [], // playlist.json の曲順（file の配列）
  tracks: [],       // 現在の曲順
  current: -1,
  excluded: new Set(), // file
  cached: new Set(),   // file
  repeat: 'all',       // 'all' = プレイリストループ / 'one' = 1曲リピート
  objectUrl: null,
  loadToken: 0,
  loaded: false,
  unlocked: false,
  errorStreak: 0,
  seeking: false,
  wakeLock: null,
  wakeWanted: false,
  caching: false,
  deck: 'jacket',      // ジャケット部分の表示 'jacket' | 'record' | 'cassette'
};

// ---------- storage ----------
function load(key, fallback) {
  try {
    const v = localStorage.getItem(STORE_PREFIX + key);
    return v === null ? fallback : JSON.parse(v);
  } catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(STORE_PREFIX + key, JSON.stringify(value)); } catch {}
}

// ---------- utils ----------
function fmt(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
function setPct(input) {
  const pct = ((input.value - input.min) / (input.max - input.min)) * 100;
  input.style.setProperty('--pct', pct + '%');
}
const abs = (path) => new URL(path, location.href).href;
const cur = () => state.tracks[state.current];
const isEnabled = (i) => !state.excluded.has(state.tracks[i].file);

let toastTimer;
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), 1800);
}

// ---------- 曲順 ----------
function applyOrder(files) {
  const rank = new Map(files.map((f, i) => [f, i]));
  const def = (f) => state.defaultOrder.indexOf(f);
  const currentFile = cur()?.file;
  state.tracks = [...state.tracks].sort((a, b) => {
    const ra = rank.has(a.file) ? rank.get(a.file) : Infinity;
    const rb = rank.has(b.file) ? rank.get(b.file) : Infinity;
    return ra === rb ? def(a.file) - def(b.file) : ra - rb;
  });
  if (currentFile) state.current = state.tracks.findIndex((t) => t.file === currentFile);
}

function saveOrder() {
  const files = state.tracks.map((t) => t.file);
  const isDefault = files.every((f, i) => f === state.defaultOrder[i]);
  save('order', isDefault ? null : files);
}

function resetOrder() {
  applyOrder(state.defaultOrder);
  save('order', null);
  renderList();
  toast('曲順を元に戻しました');
}

// ---------- cache ----------
async function openMediaCache() {
  if (!('caches' in window)) return null;
  try { return await caches.open(MEDIA_CACHE); } catch { return null; }
}

async function refreshCachedSet() {
  const cache = await openMediaCache();
  state.cached.clear();
  if (cache) {
    for (const t of state.tracks) {
      if (await cache.match(abs(t.file))) state.cached.add(t.file);
    }
  }
  renderCacheStatus();
  for (let i = 0; i < state.tracks.length; i++) renderListItem(i);
}

async function cacheUrl(cache, url) {
  let res = await cache.match(url);
  if (res) return res;
  res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await cache.put(url, res.clone());
  return res;
}

async function cacheTrack(t) {
  const cache = await openMediaCache();
  if (!cache) return null;
  if (t.cover) cacheUrl(cache, abs(t.cover)).catch(() => {});
  const res = await cacheUrl(cache, abs(t.file));
  if (!state.cached.has(t.file)) {
    state.cached.add(t.file);
    renderCacheStatus();
    renderListItem(state.tracks.indexOf(t));
  }
  return res;
}

async function cacheAll() {
  if (state.caching) return;
  state.caching = true;
  el.cacheBtn.disabled = true;
  el.cacheProgress.hidden = false;
  let failed = 0;
  const list = [...state.tracks];
  for (let i = 0; i < list.length; i++) {
    el.cacheStatus.textContent = `保存中… ${i + 1}/${list.length}`;
    try { await cacheTrack(list[i]); } catch { failed++; }
    el.cacheBar.style.width = ((i + 1) / list.length) * 100 + '%';
  }
  state.caching = false;
  el.cacheProgress.hidden = true;
  el.cacheBtn.disabled = false;
  renderCacheStatus();
  toast(failed ? `${failed}曲の保存に失敗しました。もう一度押してください` : 'オフライン用に全曲保存しました');
}

// ---------- ジャケットの色で背景を染める ----------
function tintFrom(img) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 16, 16);
    const d = ctx.getImageData(0, 0, 16, 16).data;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    const n = d.length / 4;
    let [h, s, l] = rgbToHsl(r / n, g / n, b / n);
    s = Math.min(s, 0.55);
    l = Math.min(Math.max(l, 0.2), 0.3); // 白文字が読める暗さに揃える
    const color = `hsl(${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;
    document.documentElement.style.setProperty('--tint', color);
    el.themeColor.setAttribute('content', color);
  } catch {}
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

// ---------- ジャケット部分の表示（ジャケット / レコード / カセット） ----------
const DECKS = ['jacket', 'record', 'cassette'];

function applyDeck(deck) {
  if (!DECKS.includes(deck)) deck = 'jacket';
  state.deck = deck;
  el.app.dataset.deck = deck;
  for (const b of el.deckSwitch.querySelectorAll('[data-deck]')) {
    b.setAttribute('aria-checked', String(b.dataset.deck === deck));
  }
  save('deck', deck);
}

// ---------- render ----------
function renderCacheStatus() {
  if (state.caching) return;
  const total = state.tracks.length;
  const n = state.tracks.filter((t) => state.cached.has(t.file)).length;
  const ready = total > 0 && n === total;
  el.cacheStatus.textContent = ready ? 'オフライン保存済み' : `オフライン保存 ${n}/${total}`;
  el.cacheStatus.classList.toggle('ready', ready);
  el.cacheBtn.setAttribute('aria-pressed', String(ready));
}

function renderNet() {
  const online = navigator.onLine;
  el.netStatus.textContent = online ? '' : 'オフライン';
  el.netStatus.classList.toggle('offline', !online);
}

function renderModes() {
  const label = state.repeat === 'one' ? 'リピート：1曲' : 'リピート：プレイリスト';
  el.repeatBtn.classList.toggle('repeat-one', state.repeat === 'one');
  el.repeatBtn.setAttribute('aria-label', label);
  el.modeLabel.textContent = label;
}

const ICON_SKIP = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M6 18 18 6"/></svg>';
const ICON_HANDLE = '<svg viewBox="0 0 24 24"><path d="M4 8h16M4 12h16M4 16h16"/></svg>';

function renderList() {
  el.list.innerHTML = '';
  state.tracks.forEach((t, i) => {
    const li = document.createElement('li');
    li.className = 'track';
    li.dataset.file = t.file;
    li.innerHTML = `
      <button class="track-main" type="button">
        <span class="thumb"><img alt="" decoding="async"><span class="eq"><i></i><i></i><i></i></span></span>
        <span class="meta-text"><span class="title"></span><span class="artist"></span></span>
      </button>
      <span class="saved" title="オフライン保存済み"></span>
      <button class="icon-btn skip" type="button">${ICON_SKIP}</button>
      <button class="icon-btn handle" type="button" aria-label="ドラッグして並べ替え">${ICON_HANDLE}</button>`;
    if (t.cover) li.querySelector('img').src = t.cover;
    li.querySelector('.title').textContent = t.title;
    li.querySelector('.artist').textContent = t.artist || '';
    el.list.appendChild(li);
    renderListItem(i);
  });
  renderListSub();
}

function renderListItem(i) {
  const li = el.list.children[i];
  const t = state.tracks[i];
  if (!li || !t) return;
  const excluded = state.excluded.has(t.file);
  li.classList.toggle('current', i === state.current);
  li.classList.toggle('excluded', excluded);
  li.querySelector('.saved').classList.toggle('on', state.cached.has(t.file));
  const skip = li.querySelector('.skip');
  skip.setAttribute('aria-pressed', String(excluded));
  skip.setAttribute('aria-label', excluded ? '再生除外を解除' : '再生除外にする');
}

function renderListSub() {
  const total = state.tracks.length;
  const off = state.tracks.filter((t) => state.excluded.has(t.file)).length;
  el.listSub.textContent = `${state.playlistTitle} · ${total}曲` + (off ? `（${off}曲除外中）` : '');
}

function renderNowPlaying() {
  const t = cur();
  el.title.textContent = el.miniTitle.textContent = t ? t.title : '曲を選んでください';
  el.artist.textContent = el.miniArtist.textContent = t ? t.artist || '' : '';
  el.tapeTitle.textContent = t ? t.title : '';
  for (const img of document.querySelectorAll('.cover-img')) {
    if (t && t.cover) img.src = t.cover;
    else img.removeAttribute('src');
  }
  for (let i = 0; i < state.tracks.length; i++) renderListItem(i);
  updateMediaSession();
}

function renderPlaying() {
  const playing = !audio.paused;
  el.app.classList.toggle('playing', playing);
  el.playBtn.setAttribute('aria-label', playing ? '一時停止' : '再生');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}

function renderTime() {
  const d = isFinite(audio.duration) ? audio.duration : 0;
  el.curTime.textContent = fmt(audio.currentTime);
  el.remTime.textContent = '-' + fmt(d - audio.currentTime);
}

// ---------- playback ----------
function findEnabled(from, step) {
  const n = state.tracks.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + step * k) % n) + n) % n; // プレイリストループ
    if (isEnabled(i)) return i;
  }
  return -1;
}

async function loadTrack(i, autoplay) {
  if (i < 0 || i >= state.tracks.length) return;
  const token = ++state.loadToken;
  const t = state.tracks[i];
  state.current = i;
  save('current', t.file);
  renderNowPlaying();
  el.seek.value = 0; setPct(el.seek);
  el.app.style.setProperty('--p', 0);
  el.curTime.textContent = '0:00';
  el.remTime.textContent = '-0:00';

  // キャッシュ済みなら Blob URL で再生（オフラインでも確実に鳴る / iOS の Range 問題回避）
  // 未保存ならネットワークから即再生し、裏で保存しておく
  let src = abs(t.file);
  try {
    const cache = await openMediaCache();
    const res = cache && await cache.match(src);
    if (res) {
      const blob = await res.blob();
      if (token !== state.loadToken) return;
      if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = URL.createObjectURL(blob);
      src = state.objectUrl;
    } else if (navigator.onLine) {
      cacheTrack(t).catch(() => {});
    }
  } catch {}
  if (token !== state.loadToken) return;

  audio.src = src;
  state.loaded = true;
  audio.load();
  if (autoplay) {
    try { await audio.play(); } catch {}
  }
  prefetchNext();
}

function prefetchNext() {
  const t = state.tracks[findEnabled(state.current, 1)];
  if (t && !state.cached.has(t.file) && navigator.onLine) cacheTrack(t).catch(() => {});
}

function next(autoplay = true) {
  const i = findEnabled(state.current, 1);
  if (i < 0) { audio.pause(); toast('再生できる曲がありません'); return; }
  loadTrack(i, autoplay);
}

function prev() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  const i = findEnabled(state.current, -1);
  if (i >= 0) loadTrack(i, !audio.paused);
}

async function togglePlay() {
  if (state.current < 0 || !state.loaded) {
    const start = Math.max(state.current, 0);
    const i = isEnabled(start) ? start : findEnabled(start, 1);
    if (i >= 0) loadTrack(i, true);
    else toast('再生できる曲がありません');
    return;
  }
  if (audio.paused) {
    try { await audio.play(); } catch {}
  } else {
    audio.pause();
  }
}

function toggleExclude(i) {
  const f = state.tracks[i].file;
  if (state.excluded.has(f)) state.excluded.delete(f);
  else state.excluded.add(f);
  save('excluded', [...state.excluded]);
  renderListItem(i);
  renderListSub();
}

function toggleRepeat() {
  state.repeat = state.repeat === 'all' ? 'one' : 'all';
  save('repeat', state.repeat);
  renderModes();
}

// iOS Safari は「ユーザー操作の中で一度 play()」した audio 要素でないと
// 非同期処理のあとの play() を拒否するので、最初のタップで無音を鳴らして解除しておく
function unlockAudio() {
  if (state.unlocked) return;
  state.unlocked = true;
  if (state.loaded) return; // すでに曲が入っているなら通常の play で解除される
  const rate = 8000, len = 800;
  const buf = new ArrayBuffer(44 + len);
  const v = new DataView(buf);
  const str = (o, t) => [...t].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + len, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  str(36, 'data'); v.setUint32(40, len, true);
  new Uint8Array(buf, 44).fill(128);
  audio.src = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  audio.play().then(() => audio.pause()).catch(() => {});
}

// ---------- 並べ替え（≡ をドラッグ） ----------
function setupReorder() {
  let drag = null;

  function moveTo(y) {
    const items = [...el.list.children].filter((x) => x !== drag.li);
    const before = items.find((x) => {
      const r = x.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    if (before) {
      if (drag.li.nextElementSibling !== before) el.list.insertBefore(drag.li, before);
    } else if (el.list.lastElementChild !== drag.li) {
      el.list.appendChild(drag.li);
    }
  }

  // 端に近づいたら自動スクロール
  function autoScroll() {
    if (!drag) return;
    const r = el.list.getBoundingClientRect();
    const dy = drag.y < r.top + 48 ? -8 : drag.y > r.bottom - 48 ? 8 : 0;
    if (dy) { el.list.scrollTop += dy; moveTo(drag.y); }
    drag.raf = requestAnimationFrame(autoScroll);
  }

  el.list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.handle');
    if (!handle) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    drag = { li: handle.closest('.track'), pointerId: e.pointerId, y: e.clientY, raf: 0 };
    drag.li.classList.add('dragging');
    el.app.classList.add('reordering');
    drag.raf = requestAnimationFrame(autoScroll);
  });

  el.list.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.y = e.clientY;
    moveTo(drag.y);
  });

  const end = (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    cancelAnimationFrame(drag.raf);
    drag.li.classList.remove('dragging');
    el.app.classList.remove('reordering');
    drag = null;
    applyOrder([...el.list.children].map((li) => li.dataset.file));
    saveOrder();
    for (let i = 0; i < state.tracks.length; i++) renderListItem(i);
  };
  el.list.addEventListener('pointerup', end);
  el.list.addEventListener('pointercancel', end);
}

// ---------- media session ----------
function updateMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const t = cur();
  if (!t) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title,
    artist: t.artist || '',
    album: state.playlistTitle,
    artwork: t.cover ? [{ src: abs(t.cover), sizes: '360x360', type: 'image/jpeg' }] : [],
  });
}

function setupMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const set = (a, h) => { try { ms.setActionHandler(a, h); } catch {} };
  set('play', () => audio.play());
  set('pause', () => audio.pause());
  set('previoustrack', prev);
  set('nexttrack', () => next(true));
  set('seekto', (e) => { if (e.seekTime != null) audio.currentTime = e.seekTime; });
}

// ---------- wake lock ----------
async function acquireWakeLock() {
  if (!('wakeLock' in navigator)) return false;
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
    return true;
  } catch { return false; }
}

async function toggleWake() {
  state.wakeWanted = !state.wakeWanted;
  if (state.wakeWanted) {
    if (await acquireWakeLock()) {
      toast('画面スリープ防止：オン');
    } else {
      state.wakeWanted = false;
      toast('この端末は画面スリープ防止に非対応です');
    }
  } else {
    if (state.wakeLock) await state.wakeLock.release();
    toast('画面スリープ防止：オフ');
  }
  el.wakeBtn.setAttribute('aria-pressed', String(state.wakeWanted));
}

// ---------- events ----------
function bindEvents() {
  document.addEventListener('pointerdown', unlockAudio, { capture: true, once: true });

  el.playBtn.addEventListener('click', togglePlay);
  el.nextBtn.addEventListener('click', () => next(!audio.paused || !state.loaded));
  el.prevBtn.addEventListener('click', prev);
  el.repeatBtn.addEventListener('click', toggleRepeat);
  el.wakeBtn.addEventListener('click', toggleWake);
  el.cacheBtn.addEventListener('click', cacheAll);
  el.resetBtn.addEventListener('click', resetOrder);
  el.deckSwitch.addEventListener('click', (e) => {
    const b = e.target.closest('[data-deck]');
    if (b) applyDeck(b.dataset.deck);
  });
  el.queueBtn.addEventListener('click', () => {
    const show = !el.app.classList.contains('show-queue');
    el.app.classList.toggle('show-queue', show);
    el.queueBtn.setAttribute('aria-pressed', String(show));
    if (show) el.list.children[state.current]?.scrollIntoView({ block: 'center' });
  });

  el.list.addEventListener('click', (e) => {
    const li = e.target.closest('.track');
    if (!li) return;
    const i = state.tracks.findIndex((t) => t.file === li.dataset.file);
    if (e.target.closest('.skip')) toggleExclude(i);
    else if (e.target.closest('.track-main')) loadTrack(i, true);
  });
  setupReorder();

  el.art.addEventListener('load', () => tintFrom(el.art));

  el.seek.addEventListener('input', () => {
    state.seeking = true;
    setPct(el.seek);
    if (isFinite(audio.duration)) {
      const t = (el.seek.value / 1000) * audio.duration;
      el.curTime.textContent = fmt(t);
      el.remTime.textContent = '-' + fmt(audio.duration - t);
    }
  });
  el.seek.addEventListener('change', () => {
    if (isFinite(audio.duration)) audio.currentTime = (el.seek.value / 1000) * audio.duration;
    state.seeking = false;
  });

  el.volume.addEventListener('input', () => {
    audio.volume = Number(el.volume.value);
    setPct(el.volume);
    save('volume', audio.volume);
  });

  audio.addEventListener('timeupdate', () => {
    if (state.seeking || !isFinite(audio.duration)) return;
    const ratio = audio.currentTime / audio.duration;
    el.seek.value = Math.round(ratio * 1000);
    setPct(el.seek);
    el.app.style.setProperty('--p', ratio.toFixed(4));
    renderTime();
  });
  audio.addEventListener('loadedmetadata', renderTime);
  audio.addEventListener('playing', () => { state.errorStreak = 0; });
  audio.addEventListener('play', renderPlaying);
  audio.addEventListener('pause', renderPlaying);
  audio.addEventListener('ended', () => {
    if (state.repeat === 'one' && isEnabled(state.current)) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
    } else {
      next(true);
    }
  });
  audio.addEventListener('error', () => {
    if (!state.loaded) return;
    // 壊れた曲・読めない曲は飛ばして止まらないようにする（全曲ダメなら停止）
    state.errorStreak++;
    const enabled = state.tracks.filter((_, i) => isEnabled(i)).length;
    if (state.errorStreak < enabled) setTimeout(() => next(true), 500);
  });

  window.addEventListener('online', renderNet);
  window.addEventListener('offline', renderNet);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.wakeWanted && !state.wakeLock) acquireWakeLock();
  });
}

// ---------- init ----------
async function init() {
  if ('serviceWorker' in navigator) {
    // scope を自ディレクトリに限定：同じサーバーの他のページには影響しない
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  bindEvents();
  setupMediaSession();
  renderNet();

  const vol = load('volume', 1);
  audio.volume = vol;
  el.volume.value = vol;
  setPct(el.volume);
  setPct(el.seek);
  state.repeat = load('repeat', 'all') === 'one' ? 'one' : 'all';
  applyDeck(load('deck', 'jacket'));
  try { localStorage.removeItem(STORE_PREFIX + 'theme'); } catch {} // 旧バージョンの設定を掃除
  renderModes();

  let data;
  try {
    const res = await fetch('playlist.json', { cache: 'no-cache' });
    data = await res.json();
  } catch {
    el.title.textContent = 'プレイリストを読み込めませんでした';
    return;
  }
  state.playlistTitle = data.title || '';
  state.tracks = data.tracks || [];
  state.defaultOrder = state.tracks.map((t) => t.file);
  const files = new Set(state.defaultOrder);
  state.excluded = new Set(load('excluded', []).filter((f) => files.has(f)));
  const order = load('order', null);
  if (Array.isArray(order)) applyOrder(order);

  const last = state.tracks.findIndex((t) => t.file === load('current', null));
  state.current = last >= 0 ? last : 0;

  renderList();
  renderNowPlaying();
  renderCacheStatus();
  refreshCachedSet();
}

init();
