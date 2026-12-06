import crypto from "node:crypto";
const TOKEN_URL="https://api.mercadolibre.com/oauth/token";
const key=(secret)=>crypto.scryptSync(secret,"symba-ml-oauth-v1",32);
export function seal(value,secret){
 const iv=crypto.randomBytes(12), c=crypto.createCipheriv("aes-256-gcm",key(secret),iv);
 return [iv,c.update(JSON.stringify(value),"utf8"),c.final(),c.getAuthTag()].map(x=>x.toString("base64url")).join(".");
}
export function unseal(value,secret){
 const [iv,a,b,tag]=value.split(".").map(x=>Buffer.from(x,"base64url"));
 const d=crypto.createDecipheriv("aes-256-gcm",key(secret),iv);d.setAuthTag(tag);
 return JSON.parse(Buffer.concat([d.update(Buffer.concat([a,b])),d.final()]).toString("utf8"));
}
export async function exchange(params,request=fetch){
 const r=await request(TOKEN_URL,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded",Accept:"application/json"},body:new URLSearchParams(params),signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw new Error("OAuth Mercado Livre: HTTP "+r.status+" (verifique autorização e credenciais).");
 const data=await r.json();
 const missing=[];
 if(typeof data.access_token!=="string"||!data.access_token)missing.push("access_token");
 if(typeof data.refresh_token!=="string"||!data.refresh_token)missing.push("refresh_token");
 if(!(Number(data.expires_in)>0))missing.push("expires_in");
 if(missing.length)throw new Error("Resposta OAuth incompleta. Campos ausentes ou invalidos: "+missing.join(", ")+". Confira os fluxos OAuth e a permissao de renovacao no aplicativo.");
 return {access_token:data.access_token,refresh_token:data.refresh_token,expires_at:Date.now()+Number(data.expires_in)*1000};
}
export async function readToken({sb,clientId,clientSecret,request=fetch}){
 const rows=await sb("symba_ml_oauth?id=eq.1&select=token_cipher");
 if(!rows.length)return null;
 const current=unseal(rows[0].token_cipher,clientSecret);
 if(current.expires_at>Date.now()+120000)return current.access_token;
 const next=await exchange({grant_type:"refresh_token",client_id:clientId,client_secret:clientSecret,refresh_token:current.refresh_token},request);
 await saveToken(sb,next,clientSecret);
 return next.access_token;
}
export async function saveToken(sb,token,secret){
 await sb("symba_ml_oauth?on_conflict=id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify([{id:1,token_cipher:seal(token,secret),updated_at:new Date().toISOString()}])});
}
export function makeAuth(clientId,redirect){
 const u=new URL(redirect);if(u.protocol!=="https:"||u.search||u.hash)throw new Error("Redirect URI deve ser HTTPS, sem query ou fragmento.");
 const state=crypto.randomBytes(24).toString("base64url"),verifier=crypto.randomBytes(48).toString("base64url");
 const auth=new URL("https://auth.mercadolivre.com.br/authorization");
 auth.search=new URLSearchParams({response_type:"code",client_id:clientId,redirect_uri:redirect,state,code_challenge:crypto.createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256"}).toString();
 return {url:auth.toString(),state,verifier,redirect};
}
export function readCallback(raw,session){
 const u=new URL(raw), expected=new URL(session.redirect);
 if(u.origin!==expected.origin||u.pathname!==expected.pathname||u.searchParams.get("state")!==session.state||!u.searchParams.get("code"))throw new Error("Retorno OAuth inválido: confira endereço, state e code.");
 return u.searchParams.get("code");
}
