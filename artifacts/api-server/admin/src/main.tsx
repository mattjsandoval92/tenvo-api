import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/theme.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
if(new URLSearchParams(location.search).get('staff')==='1'){
 document.title='Tenvo Staff';
 const link=document.createElement('link');link.rel='manifest';link.href='/admin/staff-manifest.webmanifest';document.head.append(link);
 const icon=document.createElement('link');icon.rel='apple-touch-icon';icon.href='/admin/staff-180.png';document.head.append(icon);
 for(const [name,content] of [['apple-mobile-web-app-capable','yes'],['theme-color','#111111']]){const m=document.createElement('meta');m.name=name;m.content=content;document.head.append(m);}
 if('serviceWorker' in navigator)navigator.serviceWorker.register('/admin/staff-sw.js',{scope:'/admin/'}).catch(()=>{});
}
