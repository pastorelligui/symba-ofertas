export const CHANNELS = Object.freeze({instagram:'Instagram',instagram_story:'Stories',threads:'Threads',whatsapp:'WhatsApp',facebook:'Facebook',vitrine:'Vitrine'});
export function affiliateLink(raw) {
  const v=String(raw??'').trim();
  if(v.length>2048 || /[\s#\\]/.test(v)) throw Error('Link inválido.');
  let u;try{u=new URL(v)}catch{throw Error('Informe um link HTTPS oficial.')}
  if(u.protocol!=='https:'||u.username||u.password||u.port) throw Error('Informe um link HTTPS oficial.');
  const short=u.hostname==='meli.la'&&/^\/[A-Za-z0-9_-]+$/.test(u.pathname)
    || ['mercadolivre.com','www.mercadolivre.com','mercadolivre.com.br','www.mercadolivre.com.br'].includes(u.hostname)&&/^\/sec\/[A-Za-z0-9_-]+$/.test(u.pathname);
  const long=['www.mercadolivre.com.br','mercadolivre.com.br','produto.mercadolivre.com.br'].includes(u.hostname)&&!/^\/(social|afiliados)(\/|$)/.test(u.pathname)
    && !!u.searchParams.get('matt_word') && /^\d+$/.test(u.searchParams.get('matt_tool')||'');
  if(u.searchParams.has('matt_word')||u.searchParams.has('matt_tool')){if(!u.searchParams.get('matt_word')||!/^\d+$/.test(u.searchParams.get('matt_tool')||''))throw Error('Parâmetros de afiliado incompletos.');}
  if(!(short||long)) throw Error('Use o endereço gerado no painel oficial de afiliados, não a página comum do produto.');
  if(!/^https:\/\/(meli\.la|(?:www\.|produto\.)?mercadolivre\.com(?:\.br)?)\//.test(v)) throw Error('Domínio inválido.');
  return v;
}
export function prepareOffer(raw,channels,confirmed){
  if(!confirmed) throw Error('Confirme a origem oficial do link e a conferência do preço.');
  const affiliate_url=affiliateLink(raw.link);
  const title=String(raw.title??'').trim();
  if(title.length<3||title.length>240) throw Error('Informe um nome de 3 a 240 caracteres.');
  const priceText=String(raw.price??'').trim().replace(/^R\$\s*/,'');
  const canonical=priceText.includes(',')?priceText.replace(/\./g,'').replace(',','.'):priceText;
  if(!/^\d+(\.\d{1,2})?$/.test(canonical)||!Number.isFinite(Number(canonical))||Number(canonical)<=0||Number(canonical)>99999999.99) throw Error('Informe um preço em reais válido.');
  const external_id=String(raw.id??'').trim().toUpperCase().replace('-','')||null;
  if(external_id&&!/^MLB\d{6,14}$/.test(external_id)) throw Error('Código do produto inválido (MLB).');
  const image_url=String(raw.image??'').trim()||null;
  if(image_url && (!/^https:\/\/([a-zA-Z0-9-]+\.)*mlstatic\.com\/[^\s]+$/.test(image_url)||image_url.length>2048)) throw Error('Use apenas uma imagem autorizada do CDN mlstatic.com ou deixe vazio.');
  const selected=[...new Set(channels)];
  if(!selected.length||selected.some(c=>!Object.hasOwn(CHANNELS,c)))throw Error('Escolha ao menos um canal.');
  return {affiliate_url,title,price:Number(canonical),external_id,image_url,channels:selected,official_confirmed:true};
}
export function parseBatch(raw,channels,confirmed){
  const lines=String(raw).split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(!lines.length||lines.length>50)throw Error('Informe de 1 a 50 ofertas por lote.');
  const seen=new Set(), ids=new Set();
  return lines.map((line,i)=>{
    try{
      const parts=line.split('|').map(x=>x.trim());
      if(parts.length<3||parts.length>5)throw Error('Use link | nome | preço | código MLB (opcional) | imagem (opcional).');
      const [link,title,price,id,image]=parts;
      const offer=prepareOffer({link,title,price,id,image},channels,confirmed);
      if(seen.has(offer.affiliate_url)||(offer.external_id&&ids.has(offer.external_id)))throw Error('Oferta repetida no lote.');
      seen.add(offer.affiliate_url);if(offer.external_id)ids.add(offer.external_id);
      return offer;
    }catch(e){throw Error('Linha '+(i+1)+': '+e.message);}
  });
}
export function isFresh(row,now=Date.now()){const t=Date.parse(row.checked_at);return Number.isFinite(t)&&t<=now+60000&&t>=now-86400000;}
export function caption(row){return 'Achadinho Symba 🛍️\n'+row.title+'\n'+Number(row.price).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})+'\nPublicidade: posso receber comissão. Preço e disponibilidade sujeitos a alteração.\n'+row.affiliate_url;}
