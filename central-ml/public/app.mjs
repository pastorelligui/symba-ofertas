import {CHANNELS,prepareOffer,parseBatch,caption,isFresh} from './validation.mjs';
import {config} from './config.mjs';
const $=id=>document.getElementById(id);
let session=null,rows=[],mode='single';
const labels={pending:'A revisar',approved:'Aprovada',rejected:'Rejeitada'};
const message=(id,text,error=false)=>{$(id).textContent=text;$(id).className='message '+(error?'error':'ok');};
const selected=()=>[...$('channels').querySelectorAll('input:checked')].map(x=>x.value);
function clearSession(){session=null;rows=[];$('workspace').hidden=true;$('login').hidden=false;$('logout').hidden=true;$('offers').replaceChildren();$('offerForm').reset();$('caption').textContent='Preencha uma oferta para visualizar a legenda.';}
async function api(path,{method='GET',body,auth=true,prefer}={}){
  if(!config.url||!config.key)throw Error('Central ainda não configurada. Configure o Supabase de teste.');
  const headers={apikey:config.key,'Content-Type':'application/json'};
  if(auth){if(!session?.access_token)throw Error('Entre novamente.');headers.Authorization='Bearer '+session.access_token;}
  if(prefer)headers.Prefer=prefer;
  const res=await fetch(config.url+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000),cache:'no-store',redirect:'error'});
  const data=res.status===204?null:await res.json();
  if(!res.ok){
    if(res.status===401&&auth){clearSession();message('loginMsg','Sessão expirada. Entre novamente.',true);}
    if(data?.code==='23505')throw Error('Oferta repetida: link ou código MLB já cadastrado. Nenhuma oferta deste lote foi salva.');
    if(res.status===401||res.status===400&&path.startsWith('/auth/'))throw Error('Não foi possível entrar. Confira os dados.');
    if(res.status===403)throw Error('Acesso não autorizado.');
    if(data?.code==='P0001')throw Error('A oferta não pode ser aprovada: confira a validade do preço.');
    throw Error('Falha ao consultar ou salvar no Supabase (HTTP '+res.status+').');
  }
  return data;
}
for(const [key,label] of Object.entries(CHANNELS)){
  const l=document.createElement('label');l.className='check';const c=document.createElement('input');c.type='checkbox';c.value=key;c.checked=['instagram','instagram_story','threads','whatsapp','vitrine'].includes(key);c.defaultChecked=c.checked;l.append(c,document.createTextNode(label));$('channels').append(l);
}
$('loginForm').addEventListener('submit',async e=>{
  e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;message('loginMsg','Autenticando…');
  try{
    session=await api('/auth/v1/token?grant_type=password',{method:'POST',body:{email:$('email').value.trim(),password:$('password').value},auth:false});
    $('password').value='';
    const admins=await api('/rest/v1/symba_ml_admins?select=user_id&limit=1');
    if(admins.length!==1)throw Error('Esta conta não está autorizada para a central.');
    $('login').hidden=true;$('workspace').hidden=false;$('logout').hidden=false;await load();
  }catch(ex){clearSession();message('loginMsg',ex.message,true);}finally{$('password').value='';b.disabled=false;}
});
$('logout').addEventListener('click',async()=>{const b=$('logout');b.disabled=true;try{await api('/auth/v1/logout',{method:'POST'});}catch{}finally{clearSession();b.disabled=false;message('loginMsg','Sessão encerrada.');}});
function setMode(next){mode=next;$('single').hidden=mode!=='single';$('batch').hidden=mode!=='batch';for(const id of ['singleTab','batchTab'])$(id).setAttribute('aria-pressed',String(id===mode+'Tab'));for(const input of $('single').querySelectorAll('input'))input.disabled=mode!=='single';$('batchText').disabled=mode!=='batch';updatePreview();}
$('singleTab').addEventListener('click',()=>setMode('single'));$('batchTab').addEventListener('click',()=>setMode('batch'));
function getSingle(){return {link:$('link').value,title:$('title').value,price:$('price').value,id:$('productId').value,image:$('image').value};}
function updatePreview(){try{const offer=mode==='single'?prepareOffer(getSingle(),selected(),true):parseBatch($('batchText').value,selected(),true)[0];$('caption').textContent=caption(offer);$('copy').disabled=false;}catch{$('caption').textContent='Preencha uma oferta válida para visualizar a legenda.';$('copy').disabled=true;}}
$('offerForm').addEventListener('input',updatePreview);
$('copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('caption').textContent);$('copy').textContent='Copiado';setTimeout(()=>$('copy').textContent='Copiar legenda',1500);}catch{message('formMsg','Não foi possível copiar automaticamente. Selecione o texto da prévia.',true);}});
$('offerForm').addEventListener('submit',async e=>{
  e.preventDefault();const b=$('save');b.disabled=true;
  try{
    const data=mode==='single'?[prepareOffer(getSingle(),selected(),$('confirm').checked)]:parseBatch($('batchText').value,selected(),$('confirm').checked);
    const saved=await api('/rest/v1/symba_ml_imports',{method:'POST',body:data,prefer:'return=representation'});
    message('formMsg',saved.length+' oferta(s) enviada(s) para revisão.');$('offerForm').reset();updatePreview();await load();
  }catch(ex){message('formMsg',ex.message,true);}finally{b.disabled=false;}
});
const make=(tag,text,cl)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cl)el.className=cl;return el;};
function render(){
  for(const key of Object.keys(labels))$(key).textContent=rows.filter(r=>r.status===key).length;
  const filter=$('filter').value, show=rows.filter(r=>filter==='all'||r.status===filter);$('offers').replaceChildren();
  if(!show.length){$('offers').append(make('div','Nenhuma oferta neste filtro. Importe um link oficial para começar.','empty'));return;}
  for(const r of show){
    const row=make('article',undefined,'offer'),info=make('div',undefined,'offer-main'),actions=make('div',undefined,'offer-actions');
    info.append(make('span',labels[r.status]??r.status,'tag '+r.status),make('strong',r.title),make('div',Number(r.price).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})+' · '+(r.external_id||'Sem código MLB')+' · '+new Date(r.checked_at).toLocaleString('pt-BR'),'meta'),make('div',(r.channels||[]).map(c=>CHANNELS[c]||c).join(' · ')+' · '+(isFresh(r)?'Preço conferido nas últimas 24h':'Preço desatualizado'),'meta'));
    try{const u=new URL(r.affiliate_url);if(u.protocol==='https:'&&['meli.la','mercadolivre.com','www.mercadolivre.com','mercadolivre.com.br','www.mercadolivre.com.br','produto.mercadolivre.com.br'].includes(u.hostname)){const a=make('a','Abrir link oficial');a.href=r.affiliate_url;a.target='_blank';a.rel='noopener noreferrer';info.append(a);}}catch{}
    if(r.status==='pending'){
      for(const status of ['approved','rejected']){
        const b=make('button',status==='approved'?'Aprovar':'Rejeitar',status==='approved'?'primary':'quiet');b.disabled=status==='approved'&&!isFresh(r);
        b.addEventListener('click',async()=>{
          actions.querySelectorAll('button').forEach(x=>x.disabled=true);
          try{const updated=await api('/rest/v1/symba_ml_imports?id=eq.'+encodeURIComponent(r.id)+'&status=eq.pending',{method:'PATCH',body:{status},prefer:'return=representation'});if(updated.length!==1)throw Error('A oferta já foi revisada. Atualize a fila.');message('queueMsg',status==='approved'?'Oferta aprovada na revisão. Nada será publicado.':'Oferta rejeitada.');await load();}catch(e){message('queueMsg',e.message,true);render();}
        });actions.append(b);
      }
    }
    row.append(info,actions);$('offers').append(row);
  }
}
async function load(){try{rows=await api('/rest/v1/symba_ml_imports?select=*&order=checked_at.desc&limit=500');render();}catch(e){message('queueMsg',e.message,true);}}
$('reload').addEventListener('click',load);$('filter').addEventListener('change',render);
if(!config.url||!config.key){$('loginForm').querySelector('button').disabled=true;message('loginMsg','Aguardando configuração do ambiente de teste.',true);}
