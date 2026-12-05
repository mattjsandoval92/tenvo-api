import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/theme.css";
import "./ui2/mobile.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
const staffMode=new URLSearchParams(location.search).get('staff')==='1';
const setMeta=(name:string,content:string)=>{let m=document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);if(!m){m=document.createElement('meta');m.name=name;document.head.append(m);}m.content=content;};
const setLink=(rel:string,href:string)=>{let l=document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);if(!l){l=document.createElement('link');l.rel=rel;document.head.append(l);}l.href=href;};
if(staffMode){
 // The staff check-in app installs as its own app; it swaps in its manifest and service worker.
 document.title='Tenvo Staff';
 setLink('manifest','/admin/staff-manifest.webmanifest');
 setLink('apple-touch-icon','/admin/staff-180.png');
 setMeta('apple-mobile-web-app-title','Tenvo Staff');
 setMeta('theme-color','#111111');
 if('serviceWorker' in navigator)navigator.serviceWorker.register('/admin/staff-sw.js',{scope:'/admin/'}).catch(()=>{});
}else if('serviceWorker' in navigator){
 navigator.serviceWorker.register('/admin/admin-sw.js',{scope:'/admin/'}).catch(()=>{});
}
