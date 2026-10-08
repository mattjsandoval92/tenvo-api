// Staff data and API responses are never cached or queued.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
 if(event.request.mode!=='navigate'||!new URL(event.request.url).pathname.startsWith('/admin'))return;
 event.respondWith(fetch(event.request).catch(()=>new Response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tenvo Staff · Offline</title><body style="background:#111;color:white;font:18px system-ui;padding:32px"><h1>You’re offline.</h1><p>Reconnect before checking in members. No attendance has been queued.</p><a style="color:#f1d123" href="/admin/?staff=1">Try again</a>',{headers:{'Content-Type':'text/html','Cache-Control':'no-store'}})));
});