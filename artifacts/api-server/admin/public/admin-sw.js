// Tenvo dashboard service worker: makes the dashboard installable and shows a clear offline page.
// Nothing is cached or queued; every page and API call goes to the network, so data is never stale.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
 if(event.request.mode!=='navigate'||!new URL(event.request.url).pathname.startsWith('/admin'))return;
 event.respondWith(fetch(event.request).catch(()=>new Response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#0e1120"><title>Tenvo · Offline</title><body style="margin:0;min-height:100dvh;display:grid;place-items:center;background:#0e1120;color:#e8eaf3;font:16px/1.5 system-ui,-apple-system,sans-serif;padding:32px;box-sizing:border-box;text-align:center"><div><h1 style="font-size:22px;margin:0 0 8px">You’re offline</h1><p style="margin:0 0 20px;color:#9aa0b8">Reconnect to keep managing your business. Nothing was lost.</p><a style="display:inline-block;padding:12px 20px;border-radius:10px;background:#a89cff;color:#0e1120;text-decoration:none;font-weight:600" href="/admin/">Try again</a></div>',{headers:{'Content-Type':'text/html','Cache-Control':'no-store'}})));
});
