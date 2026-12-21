import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import makeWASocket, {
  Browsers, BufferJSON, DisconnectReason, initAuthCreds, proto,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { whatsAppCampaignSlot, taggedWhatsAppLink } from '../../../cloud/whatsapp-campaign.mjs';
import {getApprovedML,eligibleML,preferMercadoLivre,mlDeliveryId,mlWhatsAppLink} from '../../../cloud/ml-approved.mjs';

class PilotError extends Error {}
class OfferUnavailable extends PilotError {}

const shopeeOfferId = /^\d{1,32}:\d{1,32}$/;
const deliveryGroupName = 'Symba Ofertas';
const localHour = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23',
});

function isCurrentSlot(slot) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:(22|52):00Z$/.test(slot)) return false;
  const time = Date.parse(slot);
  return Number.isFinite(time) && Date.now() >= time && Date.now() - time < 25 * 60000 &&
    Number(localHour.format(time)) >= 6 && Number(localHour.format(Date.now())) >= 6;
}

function safeErrorDetails(error) {
  const kind = ['TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError'].includes(error?.name)
    ? error.name : 'erro interno';
  const code = error?.code ?? error?.cause?.code;
  const networkCodes = ['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'];
  const frame = error?.stack?.split('\n').slice(1)
    .map(line => line.match(/\/(symba-pilot\.mjs|socket\.js|event-buffer\.js|libsignal\.js|generics\.js):(\d{1,5}):\d{1,5}/))
    .find(Boolean);
  return [kind, networkCodes.includes(code) ? code : null, frame ? frame[1] + ':' + frame[2] : null]
    .filter(Boolean).join(', ');
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new PilotError('Configuração ausente: ' + name);
  return value;
}

function database() {
  const base = new URL(required('SUPABASE_URL'));
  if (base.protocol !== 'https:' || !base.hostname.endsWith('.supabase.co') ||
      base.username || base.password || base.port) throw new PilotError('URL do Supabase inválida.');
  const key = required('SUPABASE_SERVICE_ROLE_KEY');
  return async (path, method = 'GET', body, prefer) => {
    const response = await fetch(new URL('/rest/v1/' + path, base), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        apikey: key,
        ...(!key.startsWith('sb_secret_') && { Authorization: 'Bearer ' + key }),
        'Content-Type': 'application/json',
        ...(prefer && { Prefer: prefer }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new PilotError('Supabase respondeu HTTP ' + response.status + '.');
    if (response.status === 204 || prefer?.split(',').includes('return=minimal')) return null;
    return response.json();
  };
}

async function loadSession(db, fresh = false) {
  const key = required('SYMBA_WHATSAPP_SESSION_KEY');
  if (!/^[0-9a-f]{64}$/i.test(key)) throw new PilotError('A chave da sessão precisa ter 64 dígitos hexadecimais.');
  const secret = Buffer.from(key, 'hex');
  const rows = fresh ? [] : await db('symba_whatsapp_session?id=eq.pilot&select=encrypted_state');
  let data = { creds: initAuthCreds(), keys: {}, groupId: null };
  if (rows.length) {
    const [iv, tag, ciphertext] = rows[0].encrypted_state.split('.').map(x => Buffer.from(x, 'base64'));
    const cipher = createDecipheriv('aes-256-gcm', secret, iv);
    cipher.setAuthTag(tag);
    data = JSON.parse(Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString(), BufferJSON.reviver);
  }

  let persistenceEnabled = Boolean(rows.length && data.creds.registered);
  let pending = Promise.resolve();
  let writeError;
  function save() {
    if (!persistenceEnabled || !data.creds.registered) return Promise.resolve();
    let encrypted;
    try {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', secret, iv);
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data, BufferJSON.replacer)), cipher.final()]);
      encrypted = [iv, cipher.getAuthTag(), ciphertext].map(x => x.toString('base64')).join('.');
    } catch (error) {
      writeError ||= new PilotError('Falha ao preparar a sessão para salvar (' + safeErrorDetails(error) + ').');
      return Promise.resolve();
    }
    pending = pending.then(async () => {
      await db('symba_whatsapp_session?on_conflict=id', 'POST',
        { id: 'pilot', encrypted_state: encrypted }, 'resolution=merge-duplicates,return=minimal');
    }).catch(error => { writeError ||= error; });
    return pending;
  }
  return {
    data,
    save,
    async confirmPairing() {
      if (!data.creds.registered) throw new PilotError('Conexão aberta sem confirmação do vínculo.');
      persistenceEnabled = true;
      await save();
    },
    async flush() {
      let current;
      do {
        current = pending;
        await current;
      } while (current !== pending);
      if (writeError) throw writeError;
    },
    auth: {
      creds: data.creds,
      keys: {
        async get(type, ids) {
          const bucket = data.keys[type] ?? {};
          return Object.fromEntries(ids.filter(id => Object.hasOwn(bucket, id)).map(id => {
            const value = bucket[id];
            return [id, type === 'app-state-sync-key' ? proto.Message.AppStateSyncKeyData.fromObject(value) : value];
          }));
        },
        async set(changes) {
          for (const [type, entries] of Object.entries(changes)) {
            const bucket = data.keys[type] ??= {};
            for (const [id, value] of Object.entries(entries)) {
              if (value == null) delete bucket[id];
              else bucket[id] = value;
            }
          }
          await save();
          if (writeError) throw writeError;
        },
      },
    },
  };
}

async function connect(session, pairing) {
  const transientCodes = new Set([408, 428, 503]);
  for (let attempt = 0; attempt < 2; attempt++) {
    const socket = makeWASocket({
      auth: session.auth,
      browser: Browsers.macOS('Chrome'),
      logger: pino({ level: 'silent' }),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
    });
    socket.ev.on('creds.update', update => {
      Object.assign(session.data.creds, update);
      void session.save();
    });
    let timer;
    let onUpdate;
    let pairingRequested = false;
    let phase = 'antes do desafio de pareamento';
    if (session.data.creds.registered) phase = 'ao restaurar a sessão';
    try {
      const status = await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new PilotError('Tempo de conexão ou pareamento esgotado.')), pairing ? 180000 : 45000);
        onUpdate = update => {
          if (update.isNewLogin && pairing) {
            phase = 'após o WhatsApp confirmar o dispositivo';
            console.log('WhatsApp confirmou o dispositivo. Aguardando abertura da conexão.');
          }
          if (update.connection === 'open') resolve('open');
          if (update.connection === 'close') {
            const code = update.lastDisconnect?.error?.output?.statusCode;
            resolve(Number.isInteger(code) ? code : 'closed');
          }
          if (update.qr && pairing && !session.data.creds.registered && !pairingRequested) {
            pairingRequested = true;
            phase = 'ao solicitar o código';
            socket.requestPairingCode(pairing.phone, pairing.code).then(() => {
              phase = 'aguardando a confirmação no celular';
              console.log('Código solicitado. Use o código do Secret em Aparelhos conectados no celular.');
            }, () => reject(new PilotError('O WhatsApp recusou o pedido de pareamento.')));
          } else if (update.qr && !pairing) {
            reject(new PilotError('O WhatsApp pediu novo pareamento.'));
          }
        };
        socket.ev.on('connection.update', onUpdate);
      });
      if (status === 'open') return socket;
      if (status === DisconnectReason.restartRequired && pairing) {
        console.log('O WhatsApp solicitou a reconexão após o pareamento.');
      }
      const retry = status === DisconnectReason.restartRequired ||
        (!pairingRequested && transientCodes.has(status));
      if (!retry || attempt !== 0) {
        const code = status === 'closed' ? 'sem código' : 'código ' + status;
        const error = new PilotError('O WhatsApp encerrou a conexão ' + phase + ' (' + code + ').');
        error.disconnectCode = status;
        throw error;
      }
      if (transientCodes.has(status)) {
        console.log('Conexão interrompida (código ' + status + '). Tentando novamente uma vez.');
      }
      await socket.end(undefined);
      await session.flush();
    } catch (error) {
      await socket.end(undefined);
      if (error instanceof PilotError) throw error;
      throw new PilotError('Falha ' + phase + ' (' + safeErrorDetails(error) + ').');
    } finally {
      clearTimeout(timer);
      socket.ev.off('connection.update', onUpdate);
    }
  }
}

async function downloadOfferPhoto(value,source='shopee') {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !(source==='mercadolivre'?/(^|\.)mlstatic\.com$/i.test(url.hostname):/(^|\.)(susercontent\.com|shopee\.com\.br|shopeemobile\.com)$/i.test(url.hostname))) {
    throw new OfferUnavailable('A oferta não tem uma URL de imagem válida para a origem. Escolha outra oferta.');
  }

  const maxBytes = 8 * 1024 * 1024;
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    const mimetype = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!response.ok || !response.body || !['image/jpeg', 'image/png', 'image/webp'].includes(mimetype) ||
        Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel();
      throw new OfferUnavailable('Imagem da oferta indisponível, incompatível ou acima de 8 MB.');
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) throw new OfferUnavailable('A imagem da oferta excede 8 MB.');
      chunks.push(chunk);
    }
    if (!size) throw new OfferUnavailable('A imagem da oferta está vazia.');
    return Buffer.concat(chunks, size);
  } catch (error) {
    if (error instanceof PilotError) throw error;
    throw new OfferUnavailable('Falha ao carregar a foto da oferta. Tente novamente ou escolha outra oferta.');
  }
}

function makeOfferThumbnail(photo) {
  const script = fileURLToPath(new URL('../../../cloud/whatsapp-thumbnail.py', import.meta.url));
  const result = spawnSync('python3', [script], { input: photo, timeout: 5000, maxBuffer: 65536 });
  if (result.error) throw new PilotError('Falha ao executar o gerador de miniaturas.');
  if (result.status !== 0 || !result.stdout?.length) {
    throw new OfferUnavailable('Não foi possível preparar a miniatura desta oferta.');
  }
  return result.stdout;
}

async function sendOffer(db, session, socket, groupId, id, slot, campaignActive = false, mlRow=null) {
  const ml=mlRow!==null;
  if(ml && (!slot||id!==mlDeliveryId(mlRow.id)||!eligibleML(mlRow,'whatsapp')))throw new OfferUnavailable('Oferta ML inválida ou expirada.');
  if (!ml&&!shopeeOfferId.test(id)) throw new PilotError('Informe o ID externo da oferta Shopee no formato loja:produto.');
  const filter = new URLSearchParams({ offer_id: 'eq.' + id, select: 'status' });
  const [previous] = await db('symba_whatsapp_deliveries?' + filter);
  if (previous) {
    if (previous.status === 'submitted') {
      console.log('Oferta já submetida. Nenhuma mensagem adicional.');
      return;
    }
    throw new PilotError('Envio anterior incerto. Confira o grupo antes de qualquer reenvio.');
  }

  const [offer] = ml?[{...mlRow,observed_at:mlRow.checked_at}]:await db('symba_offers?' + new URLSearchParams({
    source: 'eq.shopee', external_id: 'eq.' + id, limit: '1',
    select: 'title,affiliate_url,image_url,observed_at,price,price_max' + (campaignActive ? ',product_url' : ''),
  }));
  const timestamp = Date.parse(offer?.observed_at);
  const title = String(offer?.title ?? '').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 160);
  const price = Number(offer?.price);
  const url = URL.canParse(offer?.affiliate_url) ? new URL(offer.affiliate_url) : null;
  if (!(timestamp >= Date.now() - 86400000 && timestamp <= Date.now() + 60000) ||
      !title || !Number.isFinite(price) || price <= 0 || !url ||
      (!ml&&url.origin !== 'https://s.shopee.com.br') || url.username || url.password || url.href.length > 230) {
    throw new OfferUnavailable('Oferta inválida ou fora das últimas 24 horas.');
  }
  const value = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(price);
  const prefix = Number(offer.price_max) > price ? 'A partir de ' : '';
  const heading = ml ? 'Achadinho Symba 🛍️ | Mercado Livre' : slot ? 'Achadinho Symba 🛍️' : '🧪 Piloto Symba Ofertas';
  const jpegThumbnail = makeOfferThumbnail(await downloadOfferPhoto(offer.image_url,ml?'mercadolivre':'shopee'));
  const link = ml?mlWhatsAppLink(mlRow):campaignActive ? await taggedWhatsAppLink(offer.product_url, url.href) : url.href;
  const text = [heading, title, prefix + value, link,
    'Publicidade. Posso receber comissão. Preço e disponibilidade podem mudar.'].join('\n');

  if (slot && !isCurrentSlot(slot)) {
    console.log('Horário de envio expirado. Nenhuma mensagem enviada.');
    return;
  }
  if(ml&&!eligibleML(mlRow,'whatsapp'))throw new OfferUnavailable('Oferta ML expirou antes da reserva.');
  const reservation = await db('symba_whatsapp_deliveries?on_conflict=offer_id', 'POST',
    { offer_id: id, ...(slot && { scheduled_slot: slot }) }, 'resolution=ignore-duplicates,return=representation');
  if (!reservation.length) throw new PilotError('A oferta já foi reservada por outra execução.');
  try {
    const sent = await socket.sendMessage(groupId, {
      text,
      linkPreview: {
        'matched-text': link,
        'canonical-url': link,
        title,
        description: prefix + value + (ml?' no Mercado Livre':' na Shopee'),
        jpegThumbnail,
      },
    });
    if (!sent?.key?.id) throw new PilotError('ID ausente.');
    await session.flush();
    await db('symba_whatsapp_deliveries?' + filter, 'PATCH', { status: 'submitted' }, 'return=minimal');
  } catch {
    throw new PilotError('Resultado do envio incerto. Confira o grupo. A reserva foi mantida para evitar duplicatas.');
  }
  console.log(ml ? 'Oferta Mercado Livre com prévia de link submetida ao grupo Symba Ofertas.' : slot ? 'Oferta com prévia de link submetida ao grupo Symba Ofertas.' :
    'Oferta com prévia de link submetida ao WhatsApp. Confirme a chegada da mensagem no grupo de teste.');
}

const technologyTitle = /\b(?:fones?|bluetooth|celulares?|smartwatch(?:es)?|computador(?:es)?|teclados?|mouse|mouses|carregador(?:es)?|tablets?|notebooks?|eletronic[oa]s?|power\s?bank|monitores?|headsets?|webcams?|ssd|roteador(?:es)?)\b/;

async function findUnsentOffers(db, rankByPerformance = false, technologyOnly = false, attempted = new Set()) {
  const pageSize = 50;
  const query = new URLSearchParams({
    source: 'eq.shopee',
    select: technologyOnly ? 'external_id,title' : 'external_id',
    image_url: 'not.is.null',
    observed_at: 'gte.' + new Date(Date.now() - 86400000).toISOString(),
    order: rankByPerformance ? 'score.desc.nullslast,sales.desc.nullslast,external_id.asc' : 'observed_at.desc,external_id.asc',
    limit: String(pageSize),
  });
  const available = [];
  for (let offset = 0; available.length < 3; offset += pageSize) {
    query.set('offset', String(offset));
    const offers = await db('symba_offers?' + query);
    const ids = offers.filter(offer => !technologyOnly || technologyTitle.test(
      String(offer.title ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''),
    )).map(offer => String(offer.external_id ?? '')).filter(id => shopeeOfferId.test(id) && !attempted.has(id));
    if (ids.length) {
      const filter = new URLSearchParams({
        select: 'offer_id',
        offer_id: 'in.(' + ids.map(id => '"' + id + '"').join(',') + ')',
      });
      const deliveries = await db('symba_whatsapp_deliveries?' + filter);
      const blocked = new Set(deliveries.map(delivery => delivery.offer_id));
      available.push(...ids.filter(id => !blocked.has(id)).slice(0, 3 - available.length));
    }
    if (offers.length < pageSize) break;
  }
  return available;
}

async function run() {
  const mode = required('SYMBA_WHATSAPP_MODE');
  if (!['PAREAR', 'CONFERIR', 'CONFERIR_DESTINO', 'ENVIAR', 'AUTOMATICO'].includes(mode)) {
    throw new PilotError('Modo inválido.');
  }
  const automatic = mode === 'AUTOMATICO';
  const production = automatic || mode === 'CONFERIR_DESTINO';
  const groupName = production ? deliveryGroupName : required('SYMBA_WHATSAPP_TEST_GROUP');
  let slot;
  let campaignActive = false;
  let prioritizeTechnology = false;
  if (automatic) {
    slot = required('SYMBA_WHATSAPP_SLOT');
    if (!isCurrentSlot(slot)) {
      console.log('Horário de envio expirado ou inválido. Nenhuma mensagem enviada.');
      return;
    }
    const campaign = whatsAppCampaignSlot(slot);
    campaignActive = campaign.active;
    prioritizeTechnology = campaign.prioritizeTechnology;
    if (campaignActive && !campaign.allowed) {
      console.log('Horário fora da programação do teste.');
      return;
    }
  }
  const db = database();
  let session = await loadSession(db);
  let pairing;
  if (mode === 'PAREAR') {
    if (session.data.creds.registered) {
      let existing;
      try {
        existing = await connect(session);
      } catch (error) {
        if (error.disconnectCode !== DisconnectReason.loggedOut) throw error;
        console.log('O WhatsApp encerrou o vínculo anterior (401). Preparando novo pareamento.');
        session = await loadSession(db, true);
      }
      if (existing) {
        await existing.end(undefined);
        await session.flush();
        console.log('Sessão existente reconectou. Execute CONFERIR.');
        return;
      }
    }
    const phone = required('SYMBA_WHATSAPP_PAIR_PHONE');
    const code = required('SYMBA_WHATSAPP_PAIR_CODE');
    if (!/^[1-9]\d{7,14}$/.test(phone) || !/^[0-9A-HJKMNP-TV-Z]{8}$/.test(code)) {
      throw new PilotError('Confira o telefone internacional e o código de oito caracteres.');
    }
    pairing = { phone, code };
  } else if (!session.data.creds.registered) {
    throw new PilotError('Sessão indisponível. Execute PAREAR primeiro.');
  }

  if (automatic) {
    if (!session.data.deliveryGroupId) {
      throw new PilotError('Confirme o grupo Symba Ofertas no modo CONFERIR_DESTINO antes de agendar.');
    }
    const previous = await db('symba_whatsapp_deliveries?' + new URLSearchParams({
      scheduled_slot: 'eq.' + slot, select: 'status', limit: '1',
    }));
    if (previous.length) {
      console.log('Este horário já tem um envio registrado. Nenhuma mensagem adicional.');
      return;
    }
  }

  const socket = await connect(session, pairing);
  try {
    if (mode === 'PAREAR') {
      console.log('Conexão aberta. Salvando a sessão no Supabase.');
      await session.confirmPairing();
    } else await session.save();
    await session.flush();
    if (mode === 'PAREAR') {
      console.log('Sessão vinculada e salva. Execute CONFERIR em uma nova execução.');
      return;
    }

    const groups = Object.values(await socket.groupFetchAllParticipating());
    const matches = groups.filter(group => group.subject === groupName);
    const [group] = matches;
    if (matches.length !== 1 || !group.id.endsWith('@g.us') || group.isCommunity ||
        group.isCommunityAnnounce || !group.participants?.length || (!production && group.participants.length > 5)) {
      throw new PilotError(production
        ? 'O número vinculado precisa participar de um único grupo chamado Symba Ofertas.'
        : 'Use um único grupo fechado de teste, com o nome exato do Secret e até cinco participantes.');
    }
    if (production) {
      if (session.data.deliveryGroupId && session.data.deliveryGroupId !== group.id) {
        throw new PilotError('O grupo encontrado tem um ID diferente do destino cadastrado.');
      }
      if (mode === 'CONFERIR_DESTINO') {
        session.data.deliveryGroupId = group.id;
        await session.save();
        await session.flush();
        console.log('Grupo Symba Ofertas confirmado para o agendamento. Nenhuma mensagem enviada.');
        return;
      }
      // O grupo e o slot continuam compartilhados, nunca criar um envio adicional.
      if(process.env.SYMBA_ML_WHATSAPP_ENABLED==='true'&&!prioritizeTechnology&&preferMercadoLivre(Date.parse(slot))){
        let mlRows=[];
        try{mlRows=await getApprovedML(db,'whatsapp');}catch{console.log('Fila ML indisponível; mantendo Shopee.');}
        for(const row of mlRows.slice(0,3)){
          if(!isCurrentSlot(slot))return;
          try{await sendOffer(db,session,socket,group.id,mlDeliveryId(row.id),slot,false,row);return;}
          catch(e){if(!(e instanceof OfferUnavailable))throw e;console.log('Oferta ML não elegível; buscando outra.');}
        }
      }
      const attempted = new Set();
      for (const technologyOnly of prioritizeTechnology ? [true, false] : [false]) {
        const ids = await findUnsentOffers(db, true, technologyOnly, attempted);
        for (const id of ids) {
          if (!isCurrentSlot(slot)) {
            console.log('Horário de envio expirado. Nenhuma mensagem enviada.');
            return;
          }
          try {
            await sendOffer(db, session, socket, group.id, id, slot, campaignActive);
            return;
          } catch (error) {
            if (!(error instanceof OfferUnavailable)) throw error;
            attempted.add(id);
            console.log('Oferta ignorada: ' + error.message);
          }
        }
        if (technologyOnly) console.log('Sem oferta de tecnologia elegível. Buscando no catálogo geral.');
      }
      console.log('Nenhuma oferta recente com foto disponível para um novo envio.');
      return;
    }
    if (mode === 'CONFERIR' && !session.data.groupId) {
      session.data.groupId = group.id;
      await session.save();
      await session.flush();
    }
    if (session.data.groupId !== group.id) throw new PilotError('O grupo de teste não corresponde ao grupo conferido.');
    if (mode === 'CONFERIR') {
      console.log('Sessão restaurada e grupo conferido. Nenhuma mensagem enviada.');
      const ids = await findUnsentOffers(db);
      for (const id of ids) console.log('ID disponível para teste: ' + id);
      if (!ids.length) console.log('Nenhuma oferta recente com foto disponível para um novo envio.');
      return;
    }
    await sendOffer(db, session, socket, group.id, required('SYMBA_WHATSAPP_OFFER_ID'));
  } finally {
    await socket.end(undefined);
    await session.flush();
  }
}

run().catch(error => {
  console.error('Piloto WhatsApp: ' + (error instanceof PilotError ? error.message : 'falha ao executar (' + safeErrorDetails(error) + ').'));
  process.exitCode = 1;
});

