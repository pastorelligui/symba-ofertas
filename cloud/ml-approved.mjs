// Consume only administrator-reviewed imports. Never generate or expand affiliate URLs.
import {affiliateLink} from '../central-ml/public/validation.mjs';
export const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const mlDeliveryId = id => 'ml:'+id;
export function eligibleML(row,channel,now=Date.now()){
  if(!row||!['threads','whatsapp'].includes(channel)||!uuidPattern.test(row.id)||
    row.status!=='approved'||row.official_confirmed!==true||!Array.isArray(row.channels)||!row.channels.includes(channel))return false;
  const checked=Date.parse(row.checked_at), reviewed=Date.parse(row.reviewed_at);
  if(!Number.isFinite(checked)||!Number.isFinite(reviewed)||checked<now-86400000||checked>now||reviewed<checked||reviewed>now)return false;
  if(typeof row.title!=='string'||!row.title.trim()||row.title.length>240||!Number.isFinite(Number(row.price))||Number(row.price)<=0)return false;
  try{
    if(affiliateLink(row.affiliate_url)!==row.affiliate_url||row.affiliate_url.length>230)return false;
    const u=new URL(row.image_url);
    if(u.protocol!=='https:'||u.username||u.password||u.port||!/(^|\.)mlstatic\.com$/i.test(u.hostname))return false;
  }catch{return false}
  return true;
}
export function preferMercadoLivre(time=Date.now()){
  const h=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',hourCycle:'h23'}).format(time));
  return h%4===2;
}
export async function getApprovedML(db,channel,now=Date.now()){
  if(!['threads','whatsapp'].includes(channel))throw Error('Canal ML não suportado.');
  const rows=await db('rpc/symba_ml_candidates','POST',{p_channel:channel});
  if(!Array.isArray(rows))throw Error('Resposta de revisão ML inválida.');
  return rows.filter(r=>eligibleML(r,channel,now));
}
export function asPublication(row){
  return {...row,source:'mercadolivre',external_id:row.id,observed_at:row.checked_at};
}
export function mlWhatsAppLink(row){return row.affiliate_url;}
