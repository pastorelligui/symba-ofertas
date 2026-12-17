import { createHash } from 'node:crypto';

const localSlot = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short',
});
const campaignHours = new Set([
  '08:22', '09:52', '11:22', '12:52', '14:22',
  '15:22', '16:52', '18:22', '19:52', '21:22',
]);
const petTitle = /\b(cachorr[oa]s?|caes|canin[oa]s?|gat[oa]s?|felin[oa]s?|cachorrinh[oa]s?|gatinh[oa]s?|veterinari[oa]s?)\b|\b(?:para (?:seus? )?pets?|linha pet|areia sanitaria|tapete higienico)\b/;

export function petCampaignSlot(slot) {
  const [date, hour] = localSlot.format(Date.parse(slot)).split(' ');
  return {
    active: date >= '2026-12-18' && date <= '2026-12-24',
    allowed: campaignHours.has(hour),
  };
}

export function isPetOffer(title) {
  return typeof title === 'string' && petTitle.test(
    title.toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''),
  );
}

export async function taggedWhatsAppLink(productUrl, fallback) {
  try {
    const appId = process.env.SHOPEE_APP_ID;
    const secret = process.env.SHOPEE_APP_SECRET;
    const origin = new URL(productUrl);
    if (!appId || !secret || origin.protocol !== 'https:' || origin.username || origin.password ||
        origin.port || !/(^|\.)shopee\.com\.br$/i.test(origin.hostname)) throw new Error('invalid config');

    const body = JSON.stringify({
      query: 'mutation{generateShortLink(input:{originUrl:' + JSON.stringify(origin.href) +
        ',subIds:["symba","whatsapp","petdec26"]}){shortLink}}',
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHash('sha256').update(appId + timestamp + body + secret).digest('hex');
    const response = await fetch('https://open-api.affiliate.shopee.com.br/graphql', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'SHA256 Credential=' + appId + ', Timestamp=' + timestamp + ', Signature=' + signature,
      },
      body,
    });
    if (!response.ok) throw new Error('affiliate API error');
    const result = await response.json();
    const link = new URL(result.data?.generateShortLink?.shortLink);
    if (result.errors?.length || link.protocol !== 'https:' || link.username || link.password || link.port ||
        !['s.shopee.com.br', 'shope.ee', 'shp.ee'].includes(link.hostname) || link.href.length >= 230) {
      throw new Error('invalid affiliate link');
    }
    console.log('Link de afiliado identificado como whatsapp/petdec26.');
    return link.href;
  } catch {
    console.log('Identificação de campanha indisponível. Usando o link original de afiliado.');
    return fallback;
  }
}
