// Windows PowerShell bridge. JSON is supplied via stdin, never command-line arguments.
import {readFileSync} from "node:fs";
import {makeAuth,readCallback,exchange,saveToken} from "./ml-oauth.mjs";
try {
 const input=JSON.parse(readFileSync(0,"utf8").replace(/^\uFEFF/,""));
 const {clientId,clientSecret,redirect,sbUrl,sbKey,session,callback}=input;
 if(!clientId||!clientSecret||!sbKey)throw new Error("Credenciais obrigatorias.");
 const base=new URL(sbUrl);
 if(base.protocol!=="https:"||!base.hostname.endsWith(".supabase.co")||base.pathname!=="/"||base.search||base.hash||base.username||base.password)throw new Error("SUPABASE_URL invalida.");
 const sb=async(path,opts={})=>{
  const r=await fetch(new URL("/rest/v1/"+path,base),{...opts,headers:{apikey:sbKey,...(!sbKey.startsWith("sb_secret_")?{Authorization:"Bearer "+sbKey}:{}),"Content-Type":"application/json",...opts.headers},signal:AbortSignal.timeout(20000)});
  if(!r.ok)throw new Error("Supabase HTTP "+r.status+"; confira chave e migracao.");
  return r.json();
 };
 if(process.argv[2]==="start"){
  await sb("symba_ml_oauth?select=id&limit=1");
  console.log(JSON.stringify(makeAuth(clientId,redirect)));
 }else if(process.argv[2]==="finish"){
  if(!session||session.redirect!==redirect)throw new Error("Sessao invalida.");
  await sb("symba_ml_oauth?select=id&limit=1");
  const code=readCallback(callback,session);
  const token=await exchange({grant_type:"authorization_code",client_id:clientId,client_secret:clientSecret,code,redirect_uri:redirect,code_verifier:session.verifier});
  await saveToken(sb,token,clientSecret);
  console.log("Mercado Livre autorizado. Tokens criptografados salvos no Supabase.");
 }else throw new Error("Modo invalido.");
}catch(e){
 console.error(e.code==="ERR_INVALID_URL"?"URL invalida. Confira o endereco e tente novamente.":e.message);
 process.exitCode=1;
}
