import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
const required=k=>{if(!process.env[k])throw Error('Configuração ausente: '+k);return process.env[k]};
const hash=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const statuses=new Set(['UNPAID','PENDING','COMPLETED','CANCELLED']);
function decimal(v){if(v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v)))throw Error('Comissão ausente ou inválida');return Number(v)}
export function normalize(nodes){
 const rows=new Map();
 for(const n of nodes){
  const timestamp=Number(n.purchaseTime);if(!Number.isInteger(timestamp)||timestamp<1000000000||timestamp>Date.now()/1000+300)throw Error('Data de compra inválida');
  if(!n.conversionId||!Array.isArray(n.orders))throw Error('Conversão sem identificador ou pedidos');
  for(const o of n.orders){
   if(!o.orderId||!Array.isArray(o.items)||!o.items.length)throw Error('Pedido sem identificador ou itens');
   const status=String(o.orderStatus).toUpperCase();if(!statuses.has(status))throw Error('Status desconhecido no relatório');
   let cents=0,qty=0;const products=new Map();
   for(const i of o.items){
    if(!i.itemId)throw Error('Item sem identificador');
    const c=Math.round(decimal(i.itemTotalCommission)*100),q=Number(i.qty);
    if(!Number.isSafeInteger(c)||!Number.isSafeInteger(q)||q<0)throw Error('Item inválido');
    cents+=c;qty+=q;
    const id=String(i.itemId),p=products.get(id)||{item_id:id,title:String(i.itemName||'Produto '+id).slice(0,240),qty:0,commission_cents:0};p.qty+=q;p.commission_cents+=c;products.set(id,p);
   }
   const order_key=hash(o.orderId),row={order_key,purchased_at:new Date(timestamp*1000).toISOString(),status,quantity:qty,estimated_commission_cents:cents,products:[...products.values()].sort((a,b)=>a.item_id.localeCompare(b.item_id))};
   if(rows.has(order_key)&&JSON.stringify(rows.get(order_key))!==JSON.stringify(row))throw Error('Pedido duplicado com dados divergentes; sincronização interrompida');
   rows.set(order_key,row);
  }
 }
 return [...rows.values()];
}
async function query(start,end,scroll){
 const app=required('SHOPEE_APP_ID'),secret=required('SHOPEE_APP_SECRET');
 const args='purchaseTimeStart:'+start+',purchaseTimeEnd:'+end+',limit:50'+(scroll?',scrollId:'+JSON.stringify(scroll):'');
 const body=JSON.stringify({query:'{conversionReport('+args+'){nodes{conversionId purchaseTime orders{orderId orderStatus items{itemId itemName qty itemTotalCommission}}} pageInfo{hasNextPage scrollId}}}'});
 const timestamp=Math.floor(Date.now()/1000),signature=hash(app+timestamp+body+secret);
 const res=await fetch('https://open-api.affiliate.shopee.com.br/graphql',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`SHA256 Credential=${app}, Timestamp=${timestamp}, Signature=${signature}`},body,redirect:'error',signal:AbortSignal.timeout(25000)});
 if(!res.ok)throw Error('Shopee HTTP '+res.status);
 const data=await res.json();
 if(data.errors?.length||!data.data?.conversionReport){const codes=(data.errors||[]).map(e=>String(e.extensions?.code||e.code||'').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,50)).filter(Boolean);throw Error('Shopee rejeitou conversionReport. Códigos: '+(codes.join(', ')||'não informados')+'; verificar permissão/schema na Open API.')}
 const r=data.data.conversionReport;if(!Array.isArray(r.nodes)||typeof r.pageInfo?.hasNextPage!=='boolean')throw Error('Formato de relatório inesperado');return r;
}
async function run(){
 const mode=process.env.SYMBA_SHOPEE_SALES_MODE||'CHECK',days=Number(process.env.SYMBA_SHOPEE_SALES_DAYS||7);
 if(!['CHECK','SYNC'].includes(mode)||![7,30,90].includes(days))throw Error('Modo ou período inválido');
 const now=Math.floor(Date.now()/1000),start=now-days*86400;
 const all=[];
 for(let t=start;t<=now;t+=86400){
  let scroll=null;const seen=new Set();
  for(let i=0;i<100;i++){
   const r=await query(t,Math.min(now,t+86399),scroll);all.push(...r.nodes);
   if(!r.pageInfo.hasNextPage)break;
   scroll=r.pageInfo.scrollId;if(typeof scroll!=='string'||!scroll||seen.has(scroll)||i===99)throw Error('Paginação incompleta; nenhum dado será salvo');seen.add(scroll);
  }
 }
 const rows=normalize(all);
 console.log('Shopee: relatório de conversões autorizado. '+rows.length+' pedidos distintos no período de '+days+' dias.');
 if(mode==='CHECK'){console.log('Modo CHECK: nenhum dado gravado.');return}
 const url=new URL(required('SUPABASE_URL'));if(url.origin!=='https://cqhbtygrwughqoxcrspj.supabase.co')throw Error('Projeto Supabase inesperado');
 const key=required('SUPABASE_SERVICE_ROLE_KEY');
 const res=await fetch(new URL('/rest/v1/rpc/symba_import_shopee_sales',url),{method:'POST',headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key}),'Content-Type':'application/json'},body:JSON.stringify({p_rows:rows,p_start:new Date(start*1000).toISOString(),p_end:new Date(now*1000).toISOString()}),redirect:'error',signal:AbortSignal.timeout(60000)});
 if(!res.ok)throw Error('Supabase importação HTTP '+res.status);
 console.log('Sincronização de pedidos concluída. Nenhuma publicação enviada.');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1});
