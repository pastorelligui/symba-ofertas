import fs from "node:fs";
import {pathToFileURL} from "node:url";
import {createCreativeCaptioner,standardSocialCaption,standardXCaption} from "./creative-caption.mjs";
import {previewFeedArts} from "./offer-art.mjs";
const safe = (s) => String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money = n => Number(n).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const https = s => {try{return new URL(s).protocol==="https:";}catch{return false;}};
export function selectOffers(rows, now=Date.now()){
 return rows.filter(o=>o.source==="shopee"&&o.title&&https(o.image_url)&&/^https:\/\/s\.shopee\.com\.br\//i.test(o.affiliate_url||"")&&Number(o.price)>0&&Number(o.sales)>0&&o.score!=null&&Number.isFinite(Number(o.score))&&Date.parse(o.observed_at)>=now-86400000&&Date.parse(o.observed_at)<=now+60000)
 .sort((a,b)=>Number(b.score)-Number(a.score)||Number(b.sales)-Number(a.sales)).slice(0,5);
}
export function captions(o){
 return {instagram:standardSocialCaption(o,"instagram"),threads:standardSocialCaption(o,"threads"),x:standardXCaption(o)};
}
export async function previewCaptions(o, creativeCaption){
 const standard=captions(o);
 const creative={};
 for(const channel of Object.keys(standard)) creative[channel]=await creativeCaption(o,channel,standard[channel]);
 return {standard,creative};
}
// Summarize what actually made it into the captions, not just job success.
export function previewSummary(previews){
 const channels=["instagram","threads","x"];
 const counts=channels.map(channel=>channel+": "+previews.filter(p=>p.creative[channel]!==p.standard[channel]).length+"/"+previews.length);
 return "Tio Symba — legendas criativas: "+counts.join(" | ");
}
// The same JPEG renderer as the publication job; save only inside the local artifact.
function savePreviewArts(arts,index){
 const names=new Map();
 function save(image){
  if(!names.has(image)){
   const filename="feed-"+index+"-"+names.size+".jpg";
   fs.writeFileSync("preview/"+filename,image);
   names.set(image,filename);
  }
  return names.get(image);
 }
 const baseline=save(arts.baseline);
 const instagram=arts.feeds.instagram,threads=arts.feeds.threads;
 const img=(file,alt)=>'<img class="feed-image" src="'+safe(file)+'" alt="'+safe(alt)+'">';
 const visual=(feed,channel)=>'<figure>'+img(save(feed.image),"Arte "+channel)+'<figcaption>'+safe(channel)+' — '+(feed.creative?"Arte Tio Symba":"Arte padrão")+'</figcaption></figure>';
 const visuals=instagram.image===threads.image?visual(instagram,"Instagram / Threads"):visual(instagram,"Instagram")+visual(threads,"Threads");
 const comparison=instagram.creative||threads.creative?'<details><summary>Comparar com a arte padrão</summary>'+img(baseline,"Arte padrão")+'</details>':"";
 return visuals+comparison;
}
async function run(){
 const base=new URL(process.env.SUPABASE_URL);
 if(base.protocol!=="https:"||!base.hostname.endsWith(".supabase.co"))throw Error("SUPABASE_URL invalida");
 const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!key)throw Error("Secret Supabase ausente");
 const url=new URL("/rest/v1/symba_offers",base);
 url.search=new URLSearchParams({source:"eq.shopee",select:"source,external_id,title,image_url,affiliate_url,price,price_max,sales,score,observed_at",observed_at:"gte."+new Date(Date.now()-86400000).toISOString(),order:"score.desc.nullslast,sales.desc.nullslast",limit:"1000"});
 const res=await fetch(url,{headers:{apikey:key,...(key.startsWith("sb_secret_")?{}:{Authorization:"Bearer "+key})},signal:AbortSignal.timeout(30000)});
 if(!res.ok)throw Error("Supabase HTTP "+res.status);
 const offers=selectOffers(await res.json());
 if(!offers.length)throw Error("Nenhuma oferta recente elegivel. Execute a coleta antes.");
 fs.mkdirSync("preview",{recursive:true});
 const creativeCaption=createCreativeCaptioner();
 const cards=[],previews=[];
 const showArts=process.env.SYMBA_CREATIVE_ART_ENABLED==="true";
 const artStats={rendered:0,instagram:0,threads:0};
 for(const o of offers){
 const preview=await previewCaptions(o,creativeCaption);
 previews.push(preview);
 const {standard,creative:c}=preview;
 const section=channel=>'<h3>'+safe(channel)+'</h3><pre>'+safe(c[channel])+'</pre><small>'+ (c[channel]===standard[channel]?'Legenda padrão':'Tio Symba')+'</small>'+(c[channel]===standard[channel]?'':'<details><summary>Comparar com a legenda padrão</summary><pre>'+safe(standard[channel])+'</pre></details>');
 let visual='<div class="art"><b>SYMBA OFERTAS</b><img src="'+safe(o.image_url)+'" alt=""><h2>'+safe(o.title)+'</h2><strong>'+safe(Number(o.price_max)>Number(o.price)?"A partir de "+money(o.price):money(o.price))+'</strong><small>Publicidade • preço sujeito a alteração</small></div>';
 if(showArts){
  try{
   const arts=await previewFeedArts(o,preview);
   visual=savePreviewArts(arts,previews.length);
   artStats.rendered++;
   for(const channel of ["instagram","threads"]) if(arts.feeds[channel].creative) artStats[channel]++;
  }catch{
   console.warn("Tio Symba: prévia JPEG indisponível (imagem ou renderização).");
   visual='<p><small>Prévia ilustrativa: não foi possível renderizar o JPEG.</small></p>'+visual;
  }
 }
 cards.push('<article>'+visual+section('instagram')+section('threads')+section('x')+'<p>Score: '+safe(o.score)+' | Vendas informadas: '+safe(o.sales)+'</p></article>');
 }
 const artSummary=showArts?"Tio Symba — artes criativas: instagram: "+artStats.instagram+"/"+offers.length+" | threads: "+artStats.threads+"/"+offers.length+" | JPEGs de ofertas renderizados: "+artStats.rendered+"/"+offers.length:"";
 fs.writeFileSync("preview/index.html",'<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Symba - prévias</title><style>body{font:16px system-ui;background:#f4f4f0;color:#181818;margin:24px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:20px}article{background:white;border-radius:16px;padding:16px;overflow:hidden}.art{background:#ffc629;border-radius:12px;padding:18px;display:grid;gap:10px;text-align:center}.art img{width:100%;aspect-ratio:1;object-fit:contain;background:white;border-radius:8px}.art h2{font-size:20px;margin:0}.art strong{font-size:30px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}small{font-size:12px}figure{margin:0 0 14px}.feed-image{display:block;width:100%;height:auto;border-radius:8px}figcaption{font-size:13px;margin:6px 0}</style><h1>Symba Ofertas — prévias</h1><p>Nenhuma publicação enviada. Imagens de produto carregadas da fonte; confira preços e links antes de publicar.</p><p>'+safe(previewSummary(previews))+'</p>'+(showArts?'<p>'+safe(artSummary)+'</p>':'')+'<main>'+cards.join("")+'</main></html>');
 console.log(previewSummary(previews));
 if(showArts) console.log(artSummary);
 console.log(offers.length+" previas geradas. Nenhuma publicacao enviada.");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1;});
