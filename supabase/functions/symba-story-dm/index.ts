// Receives authenticated Meta webhooks. No unsolicited messages.
const env=(name:string)=>Deno.env.get(name)||"";
const IG_ID="17841427934480357", PAGE_ID="101473678061664";
const enc=new TextEncoder();
const hex=(b:ArrayBuffer)=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join("");
async function hmac(secret:string,bytes:Uint8Array){
 const k=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return hex(await crypto.subtle.sign("HMAC",k,bytes));
}
function equal(a:string,b:string){if(a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0}
const numeric=(s:unknown)=>typeof s==="string"&&/^\d{1,32}$/.test(s);
const reply=(status:number,text:string)=>new Response(text,{status,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"}});
async function db(path:string,method="GET",body?:unknown,prefer?:string){
 const key=env("SUPABASE_SERVICE_ROLE_KEY"),url=new URL(env("SUPABASE_URL"));
 if(url.origin!=="https://cqhbtygrwughqoxcrspj.supabase.co"||!key)throw Error("DB config");
 const r=await fetch(url.origin+"/rest/v1/"+path,{method,headers:{apikey:key,...(key.startsWith("sb_secret_")?{}:{Authorization:"Bearer "+key}),"Content-Type":"application/json",...(prefer?{Prefer:prefer}:{})},body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error("DB HTTP "+r.status);
 return r.status===204?null:await r.json();
}
function safeLink(raw:string){try{const u=new URL(raw);return u.protocol==="https:"&&u.hostname==="s.shopee.com.br"&&!u.username&&!u.password&&!u.port?u.href:null}catch{return null}}
Deno.serve(async(req)=>{
 const appSecret=env("SYMBA_META_APP_SECRET"),verify=env("SYMBA_META_VERIFY_TOKEN");
 if(!appSecret||!verify){console.error("Story DM: config missing "+(!appSecret?"SYMBA_META_APP_SECRET ":"")+(!verify?"SYMBA_META_VERIFY_TOKEN":""));return reply(503,"Not configured");}
 if(req.method==="GET"){
  const q=new URL(req.url).searchParams;
  return q.get("hub.mode")==="subscribe"&&equal(q.get("hub.verify_token")||"",verify)?reply(200,q.get("hub.challenge")||""):reply(403,"Forbidden");
 }
 if(req.method!=="POST")return reply(405,"Method not allowed");
 const signature=req.headers.get("x-hub-signature-256")||"";
 if(!/^sha256=[a-f0-9]{64}$/.test(signature))return reply(403,"Forbidden");
 let stage="decode";
 try{
  const reader=req.body?.getReader();if(!reader)return reply(400,"Invalid body");
  const chunks:Uint8Array[]=[];let total=0;
  while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>262144){await reader.cancel();return reply(413,"Too large")}chunks.push(value)}
  const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
  if(!equal(signature,"sha256="+await hmac(appSecret,bytes)))return reply(403,"Forbidden");
  const payload=JSON.parse(new TextDecoder().decode(bytes));
  if(payload.object!=="instagram"||!Array.isArray(payload.entry))return reply(200,"Ignored");
  const mode=env("SYMBA_STORY_DM_MODE");if(mode!=="TEST"&&mode!=="LIVE")return reply(200,"Disabled");
  const testSender=env("SYMBA_STORY_DM_TEST_SENDER"),token=env("SYMBA_IG_MESSAGING_TOKEN");
  if(!token||(mode==="TEST"&&!numeric(testSender))){console.error("Story DM: config invalid "+(!token?"SYMBA_IG_MESSAGING_TOKEN ":"")+(mode==="TEST"&&!numeric(testSender)?"SYMBA_STORY_DM_TEST_SENDER":""));return reply(503,"Not configured");}
  let processed=0;
  for(const entry of payload.entry){
   if(String(entry.id)!==IG_ID)continue;
   const events=[...(Array.isArray(entry.messaging)?entry.messaging:[]),...(Array.isArray(entry.changes)?entry.changes.filter((c:any)=>c.field==="messages").map((c:any)=>c.value):[])];
   for(const e of events){
    const m=e?.message,sender=e?.sender?.id,story=m?.reply_to?.story?.id,ts=Number(e?.timestamp);
    if(!numeric(sender)||!numeric(story)||sender===IG_ID||sender===PAGE_ID||String(e?.recipient?.id)!==IG_ID||m?.is_echo||m?.is_self||!m?.mid||typeof m.text!=="string"||!["QUERO","LINK"].includes(m.text.trim().toUpperCase())||!Number.isFinite(ts)||ts<Date.now()-23*3600000||ts>Date.now()+300000)continue;
    if(mode==="TEST"&&sender!==testSender)continue;
    if(++processed>20) return reply(503,"Batch limit");
    stage="publication lookup";
    const publications=await db("symba_publications?"+new URLSearchParams({channel:"eq.instagram_story",status:"eq.published",source:"eq.shopee",remote_id:"eq."+story,select:"external_id,created_at",limit:"2"}));
    if(publications.length!==1||Date.parse(publications[0].created_at)<Date.now()-48*3600000)continue;
    stage="offer lookup";
    const offers=await db("symba_offers?"+new URLSearchParams({source:"eq.shopee",external_id:"eq."+publications[0].external_id,select:"title,affiliate_url",limit:"2"}));
    if(offers.length!==1)continue;
    const link=safeLink(offers[0].affiliate_url);if(!link)continue;
    const requestKey=await hmac(appSecret,enc.encode("story-dm:"+sender+":"+story));
    stage="dedup reservation";
    const reserved=await db("symba_story_dm_log?on_conflict=request_key","POST",{request_key:requestKey,story_id:story,status:"reserved"},"resolution=ignore-duplicates,return=representation");
    if(!reserved.length)continue;
    const text="Olá! 🤗 Esta é uma resposta automática da Symba. Você pediu esta oferta:\n"+String(offers[0].title).slice(0,180)+"\n"+link+"\nPublicidade: posso receber comissão. Preço e disponibilidade podem mudar.";
    let sent=false;
    try{
     const r=await fetch("https://graph.facebook.com/v27.0/"+IG_ID+"/messages",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({recipient:{id:sender},message:{text}}),redirect:"error",signal:AbortSignal.timeout(8000)});
     const j=await r.json();sent=r.ok&&typeof j.message_id==="string";
     console.log("Story DM: "+(sent?"sent":"uncertain")+" HTTP "+r.status);
    }catch{console.log("Story DM: uncertain")}
    stage="status update";
    await db("symba_story_dm_log?request_key=eq."+requestKey,"PATCH",{status:sent?"sent":"uncertain"},"return=minimal");
   }
  }
  return reply(200,"OK");
 }catch(e){const m=e instanceof Error?e.message:"";console.error("Story DM: processing failure at "+stage+(/^(DB HTTP [0-9]{3}|DB config)$/.test(m)?" / "+m:""));return reply(503,"Processing failure")}
});
