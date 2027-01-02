// 서비스 워커: 잠긴 파일을 기기에서 풀어 게임에 건넨다. 인터넷이 없어도 열린다
// 껍데기, 게임, 서비스 워커가 같이 쓴다: 기기 안 보관함, 잠금 풀기, 내려받기
// const가 아닌 까닭: 껍데기가 게임을 직접 열 때 같은 창에서 한 번 더 읽힌다
var FMW = (() => {
  const db = () => new Promise((ok, no) => { const r = indexedDB.open('fmweb', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const tx = async (mode, f) => { const d = await db(); try { return await new Promise((ok, no) => { const t = d.transaction('kv', mode), q = f(t.objectStore('kv')); t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error); }); } finally { d.close(); } };
  const get = k => tx('readonly', s => s.get(k)), set = (k, v) => tx('readwrite', s => s.put(v, k)), del = k => tx('readwrite', s => s.delete(k)), box = () => caches.open('fmweb'), at = h => new URL('x/' + h, BASE).href;
  // 서비스 워커도 읽는 두 가지(파일 목록, 열쇠)는 파일과 같은 보관함에 글자로 둔다. 아이폰의 서비스 워커는 IndexedDB에 넣은 CryptoKey를 꺼내지 못한다(WebKit 183167)
  const note = k => new URL('note/' + k, BASE).href, load = async k => { const r = await (await box()).match(note(k)); return r ? r.json() : null; }, keep = async (k, v) => (await box()).put(note(k), new Response(JSON.stringify(v)));
  const bring = raw => crypto.subtle.importKey('raw', b64(raw), 'AES-GCM', false, ['decrypt']);
  const BASE = self.registration ? registration.scope : new URL('./', location.href).href, b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const open = async (key, buf) => { const a = new Uint8Array(buf); return crypto.subtle.decrypt({ name: 'AES-GCM', iv: a.subarray(0, 12) }, key, a.subarray(12)); };
  const list = async () => { const r = await fetch(new URL('list.json?t=' + Date.now(), BASE), { cache: 'no-store' }); if (!r.ok) throw new Error('목록 ' + r.status); return r.json(); };
  // 비밀번호로 열쇠를 만들어 둔다. 틀리면 false
  async function unlock(pass, L) {
    const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass.toLowerCase().replace(/[^a-z0-9]/g, '')), 'PBKDF2', false, ['deriveBits']);
    const bits = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64(L.salt), iterations: L.iter }, raw, 256))));
    try { await open(await bring(bits), b64(L.check)); } catch (e) { return false; } await keep('key', bits); return true;
  }
  // 아직 없는 파일만 받는다. first면 게임을 켜는 데 필요한 것만
  async function pull(L, first, tell) {
    const c = await box(), F = Object.entries(L.files).filter(([n]) => !first || !/^(packs|cut)\//.test(n)), miss = []; let done = 0; const all = F.reduce((n, f) => n + f[1][1], 0);
    for (const [, [h, n]] of F) if (await c.match(at(h))) done += n; else miss.push([h, n]); if (tell) tell(done, all);
    const run = async () => { for (let m; (m = miss.shift());) { const r = await fetch(at(m[0])); if (!r.ok) throw new Error('파일 ' + r.status); const b = await r.arrayBuffer(); if (b.byteLength !== m[1]) throw new Error('덜 받음'); await c.put(at(m[0]), new Response(b)); done += m[1]; if (tell) tell(done, all); } };
    await Promise.all([run(), run(), run(), run()]);
  }
  async function tidy(L) { const c = await box(), want = new Set(Object.values(L.files).map(f => at(f[0]))); for (const r of await c.keys()) if (r.url.includes('/x/') && !want.has(r.url)) await c.delete(r); }
  // 이름 → 풀어낸 내용. 기기에 있으면 그것을, 없으면 받아서
  async function read(name, saved) {
    const L = await load('list'), raw = await load('key'), f = L && L.files[name]; if (!f || !raw) return null; const key = await bring(raw), c = await box(); let r = await c.match(at(f[0]));
    if (!r) { if (saved) return null; r = await fetch(at(f[0])); if (!r.ok) return null; await c.put(at(f[0]), r.clone()); }
    return new Response(new Blob([await open(key, await r.arrayBuffer())]).stream().pipeThrough(new DecompressionStream('gzip')));
  }
  return { get, set, del, load, keep, box, list, unlock, pull, tidy, read };
})();

const SHELL = ['./', 'icon2.png', 'manifest.webmanifest'], TYPE = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', json: 'application/json', woff2: 'font/woff2' };
addEventListener('install', e => { skipWaiting(); e.waitUntil(caches.open('fmshell').then(c => Promise.all(SHELL.map(async u => { const r = await fetch(u, { cache: 'reload' }); if (!r.ok) throw new Error(u); await c.put(u, r); })))); });
addEventListener('activate', e => e.waitUntil(clients.claim()));
addEventListener('fetch', e => {
  const u = new URL(e.request.url), sc = registration.scope; if (e.request.method !== 'GET' || !u.href.startsWith(sc)) return; const name = u.href.slice(sc.length).split(/[?#]/)[0]; if (name === 'list.json' || name === 'sw.js' || name.startsWith('x/')) return;
  // 껍데기가 게임으로 넘어가기 전에 물어본다: 게임을 풀 수 있는지, 안 되면 왜인지
  if (name === 'why') return e.respondWith((async () => { let t = 'ok'; try { const r = await FMW.read('index.html', true); if (!r) t = '파일 없음'; else await r.arrayBuffer(); } catch (x) { t = String(x && (x.message || x.name) || x); } return new Response(t); })());
  e.respondWith((async () => {
    const page = name === '' || name === 'index.html';
    if (!page || !u.searchParams.has('shell')) try { const r = await FMW.read(page ? 'index.html' : name, page); if (r) return new Response(await r.arrayBuffer(), { headers: { 'content-type': TYPE[page ? 'html' : name.split('.').pop()] || 'application/octet-stream', 'cache-control': 'no-store' } }); } catch (x) { if (!page) return Response.error(); }
    const c = await caches.open('fmshell'); return (await c.match(page ? './' : name)) || fetch(e.request);
  })());
});
