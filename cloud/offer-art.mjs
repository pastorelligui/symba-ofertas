// Use the already validated caption, never another model request or image generator.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inspectHook,offerTitle,offerPrice} from './creative-caption.mjs';

const RENDERER=fileURLToPath(new URL('./publish-art.py',import.meta.url));
const FEED_CHANNELS=['instagram','threads'];
const MAX_IMAGE_BYTES=10000000;

export function artHeadline(channel,standard,creative,enabled=process.env.SYMBA_CREATIVE_ART_ENABLED==='true'){
 if(!enabled||!FEED_CHANNELS.includes(channel)||typeof standard!=='string'||!standard||typeof creative!=='string'||creative===standard) return null;
 const tail='\n'+standard;
 if(!creative.endsWith(tail)) return null;
 // Accept only the exact validated prefix of the unchanged original caption.
 const prefix=creative.slice(0,-tail.length);
 if(inspectHook(prefix).hook!==prefix) return null;
 // The existing DejaVu font has incomplete emoji coverage. Keep the wording
 // and punctuation, omitting pictographs only in the art (caption is unchanged).
 const headline=prefix.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0E\uFE0F]/gu,'').replace(/\s+/g,' ').trim();
 // Non-Latin or uncommon symbols may not be supported by this template font.
 if(!/^[\p{Script=Latin}\p{M} .,!?;:\x27’‘“”–—‑…()\-]+$/u.test(headline)) return null;
 return inspectHook(headline).hook;
}

export function renderOfferArt(raw,o,{story=false,headline=null,spawn=spawnSync,logger=console.warn}={}){
 const meta={title:offerTitle(o),price:offerPrice(o),story};
 const hook=!story&&typeof headline==='string'&&inspectHook(headline).hook===headline?headline:null;
 const render=payload=>spawn('python3',[RENDERER,JSON.stringify(payload)],{input:raw,maxBuffer:3000000,timeout:20000});
 const valid=result=>result?.status===0&&Buffer.isBuffer(result.stdout)&&result.stdout.length>0;
 if(hook){
  try{
   const result=render({...meta,headline:hook});
   if(valid(result)) return result.stdout;
  }catch{}
  // A failed creative render must not stop an otherwise publishable offer.
  try{logger('Tio Symba: arte padrão (falha na renderização criativa).')}catch{}
 }
 const result=render(meta);
 if(!valid(result)) throw Error('Falha ao gerar arte');
 return result.stdout;
}

function previewImageURL(value){
 let u;
 try{u=new URL(value)}catch{throw Error('Imagem de prévia inválida')}
 if(u.protocol!=='https:'||u.port||u.username||u.password||!/(^|\.)(susercontent\.com|shopee\.com\.br|shopeemobile\.com)$/i.test(u.hostname)) throw Error('Domínio da imagem de prévia não permitido');
 return u;
}

async function readPreviewImage(o,fetchImpl){
 const url=previewImageURL(o.image_url);
 const r=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!r.ok||!r.headers.get('content-type')?.startsWith('image/')||!r.body) throw Error('Imagem de prévia inválida');
 const chunks=[];let size=0;
 for await(const chunk of r.body){
  size+=chunk.length;
  if(size>MAX_IMAGE_BYTES) throw Error('Imagem de prévia grande demais');
  chunks.push(chunk);
 }
 if(!size) throw Error('Imagem de prévia vazia');
 return Buffer.concat(chunks);
}

/** Manual preview only. Reads one official product image, renders baseline and
 * unique accepted headlines locally, without invoking NVIDIA or social APIs. */
export async function previewFeedArts(o,preview,{fetchImpl=globalThis.fetch,render=renderOfferArt}={}){
 const raw=await readPreviewImage(o,fetchImpl);
 const baseline=render(raw,o);
 const variants=new Map();
 const feeds={};
 for(const channel of FEED_CHANNELS){
  const headline=artHeadline(channel,preview.standard[channel],preview.creative[channel],true);
  if(!headline){feeds[channel]={image:baseline,creative:false};continue;}
  if(!variants.has(headline)){
   const image=render(raw,o,{headline});
   variants.set(headline,image.equals(baseline)?{image:baseline,creative:false}:{image,creative:true});
  }
  feeds[channel]=variants.get(headline);
 }
 return {baseline,feeds};
}
