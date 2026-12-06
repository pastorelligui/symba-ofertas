// API oficial de ofertas do publisher. Não confundir promoções com produtos em alta.
export function normalizePromotion(p, now=new Date().toISOString()) {
  if (!p?.promotionId || p.advertiser?.joined !== true || !p.title || !p.urlTracking) return null;
  try { if(new URL(p.urlTracking).protocol !== "https:") return null; } catch { return null; }
  if(p.type === "voucher" && !p.voucher?.code) return null;
  return {source:"awin",external_id:String(p.promotionId),title:p.title,product_url:p.url||null,affiliate_url:p.urlTracking,observed_at:now,score:null,evidence_weight:0,signals:[],trend_measured:false,offer_metadata:{type:p.type,advertiser:p.advertiser.name||null,description:p.description||null,terms:p.terms||null,voucher:p.voucher?.code||null,start_date:p.startDate||null,end_date:p.endDate||null}};
}
export async function collectAwin({id,token,request}) {
  if(!/^\d+$/.test(id)) throw new Error("Publisher ID Awin inválido.");
  const rows=[];
  for(let page=1;page<=3;page++){
    const result=await request("https://api.awin.com/publisher/"+id+"/promotions",{
      method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify({filters:{membership:"joined",regionCodes:["BR"],status:"active",type:"all"},pagination:{page,pageSize:100}})
    });
    const list=Array.isArray(result)?result:result?.promotions??result?.data;
    if(!Array.isArray(list)) throw new Error("Formato de resposta Awin não reconhecido.");
    for(const p of list){const row=normalizePromotion(p);if(row)rows.push(row);}
    if(list.length<100)break;
  }
  return [...new Map(rows.map(r=>[r.external_id,r])).values()];
}
