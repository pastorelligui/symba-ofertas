// Only read approved candidates. No Meta/WhatsApp session or network access to product sites.
import {getApprovedML} from './ml-approved.mjs';
const base=new URL(process.env.SUPABASE_URL||'');
if(base.protocol!=='https:'||!base.hostname.endsWith('.supabase.co')||base.username||base.password||base.port)throw Error('URL Supabase inválida.');
const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
if(!key)throw Error('Secret Supabase ausente.');
const db=async(path,method,body)=>{
 const r=await fetch(new URL('/rest/v1/'+path,base),{method,headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key}),'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw Error('Supabase HTTP '+r.status+' — verifique a migração da fase 2.');
 return r.json();
};
try{
 for(const channel of ['threads','whatsapp']){
  const rows=await getApprovedML(db,channel);
  console.log(channel+': '+rows.length+' oferta(s) válida(s), aprovada(s) e ainda não reservada(s).');
  for(const row of rows.slice(0,5))console.log('Revisão '+row.id+' — '+Number(row.price).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}));
 }
 console.log('SIMULAÇÃO: nenhuma reserva ou publicação foi realizada.');
}catch(e){console.error(e.message);process.exitCode=1;}
