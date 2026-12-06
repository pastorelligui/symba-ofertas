import crypto from "node:crypto";
import { readToken } from "./ml-oauth.mjs";
import { collectAwin } from "./awin.mjs";
import { scoreOffer } from "./score.mjs";
const env = process.env;
const required = name => { if (!env[name]) throw new Error("Configuração ausente: "+name); return env[name]; };
async function request(url, options={}) {
  const r = await fetch(url,{...options,signal:AbortSignal.timeout(30000)});
  if(!r.ok) throw new Error("HTTP "+r.status+" em "+new URL(url).hostname);
  return r.json();
}
const sb = (path, options={}) => request(required("SUPABASE_URL").replace(/\/$/,"")+"/rest/v1/"+path,{
  ...options, headers:{apikey:required("SUPABASE_SERVICE_ROLE_KEY"),Authorization:"Bearer "+required("SUPABASE_SERVICE_ROLE_KEY"),"Content-Type":"application/json",...options.headers}
});
const upsert = (table, rows, conflict) => rows.length ? sb(table+"?on_conflict="+conflict,{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify(rows)}) : [];
const num = value => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
async function shopee() {
  const app = required("SHOPEE_APP_ID"), secret = required("SHOPEE_APP_SECRET");
  const data = [];
  for(let page=1;page<=3;page++) {
    const query = `{productOfferV2(listType:2,sortType:2,page:${page},limit:50){nodes{itemId shopId productName productLink offerLink imageUrl priceMin priceMax sales ratingStar priceDiscountRate commissionRate} pageInfo{hasNextPage}}}`;
    const body=JSON.stringify({query}), timestamp=Math.floor(Date.now()/1000);
    const sig=crypto.createHash("sha256").update(app+timestamp+body+secret).digest("hex");
    const r=await request("https://open-api.affiliate.shopee.com.br/graphql",{method:"POST",headers:{"Content-Type":"application/json",Authorization:`SHA256 Credential=${app}, Timestamp=${timestamp}, Signature=${sig}`},body});
    if(r.errors?.length || !r.data?.productOfferV2) throw new Error("Shopee rejeitou a consulta; confira permissões e campos do schema.");
    const result=r.data.productOfferV2;
    for(const n of result.nodes||[]) {
      if(!n.itemId || !n.shopId || !n.productName || !/^https:\/\/s\.shopee\.com\.br\//i.test(n.offerLink||"") || !(Number(n.priceMin)>0)) continue;
      data.push({source:"shopee",external_id:String(n.shopId)+":"+String(n.itemId),title:n.productName,product_url:n.productLink,affiliate_url:n.offerLink,image_url:n.imageUrl,price:num(n.priceMin),price_max:num(n.priceMax),sales:num(n.sales),rating:num(n.ratingStar),discount:num(n.priceDiscountRate),commission:num(n.commissionRate),observed_at:new Date().toISOString()});
    }
    if(!result.pageInfo?.hasNextPage) break;
  }
  return data;
}
async function mlTrends(){
  const token=env.ML_CLIENT_ID && env.ML_CLIENT_SECRET ? await readToken({sb,clientId:env.ML_CLIENT_ID,clientSecret:env.ML_CLIENT_SECRET}) : env.ML_ACCESS_TOKEN;
  if(!token){console.log("Mercado Livre: autorização ainda pendente.");return null;}
  const r=await request("https://api.mercadolibre.com/trends/MLB",{headers:{Authorization:"Bearer "+token}});
  if(!Array.isArray(r)) throw new Error("Resposta inesperada de tendências ML");
  const now=new Date().toISOString();
  return r.filter(n=>typeof n.keyword==="string"&&n.keyword.trim()).map((n,i)=>({source:"mercadolivre",keyword:n.keyword,rank:i+1,kind:i<10?"crescimento":i<30?"mais_buscados":"tendencia",url:n.url||null,observed_at:now}));
}
async function run(){
  required("SUPABASE_URL"); required("SUPABASE_SERVICE_ROLE_KEY");
  let failures=0, sources=0;
  if(env.SHOPEE_APP_ID && env.SHOPEE_APP_SECRET){
    sources++;
    try{
      const items=await shopee();
      const previous=await sb("symba_offers?source=eq.shopee&select=external_id,sales,observed_at&limit=10000");
      const map=new Map(previous.map(o=>[o.external_id,o]));
      const unique=[...new Map(items.map(o=>[o.external_id,o])).values()];
      const scored=unique.map(o=>({...o,...scoreOffer(o,map.get(o.external_id))}));
      await upsert("symba_offers",scored,"source,external_id");
      console.log("Shopee: "+scored.length+" produtos coletados.");
    }catch(e){failures++;console.error("Shopee: "+e.message);}
  }
  if(env.ML_ACCESS_TOKEN || (env.ML_CLIENT_ID && env.ML_CLIENT_SECRET)){
    sources++;
    try{
      const rows=await mlTrends();
      if(rows){
        await upsert("symba_trends",[...new Map(rows.map(o=>[o.keyword,o])).values()],"source,keyword");
        console.log("Mercado Livre: "+rows.length+" tendências coletadas.");
      }
    }catch(e){failures++;console.error("Mercado Livre: "+e.message);}
  }
  if(env.AWIN_PUBLISHER_ID && env.AWIN_API_TOKEN){
    sources++;
    try{
      const promotions=await collectAwin({id:env.AWIN_PUBLISHER_ID,token:env.AWIN_API_TOKEN,request});
      await upsert("symba_offers",promotions,"source,external_id");
      console.log("Awin: "+promotions.length+" promoções coletadas (sem classificação de popularidade).");
    }catch(e){failures++;console.error("Awin: "+e.message);}
  }
  if(!sources) throw new Error("Nenhuma integração configurada.");
  if(failures) process.exitCode=1;
  console.log("Coleta encerrada. Nenhuma publicação foi enviada.");
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
