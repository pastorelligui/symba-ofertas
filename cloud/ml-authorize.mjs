// Execute apenas localmente. Nunca imprime tokens nem salva credenciais em arquivo.
import readline from "node:readline/promises";
import {Writable} from "node:stream";
import {makeAuth,readCallback,exchange,saveToken} from "./ml-oauth.mjs";
let muted=false;
const output=new Writable({write(chunk,enc,cb){if(!muted)process.stdout.write(chunk);cb();}});
output.isTTY=process.stdout.isTTY;
output.columns=process.stdout.columns || 80;
const rl=readline.createInterface({input:process.stdin,output,terminal:true});
async function ask(label,secret=false){
 if(!secret)return (await rl.question(label+": ")).trim();
 // Linha própria para evitar que o readline apague o rótulo no console Windows.
 process.stdout.write(label+" (entrada oculta; cole ou digite e pressione Enter):\n");
 muted=true;
 try{const value=(await rl.question("")).trim();if(!value)throw new Error(label+" não informado.");return value;}finally{muted=false;process.stdout.write("\n");}
}
try{
 const clientId=await ask("ML_CLIENT_ID");
 const clientSecret=await ask("ML_CLIENT_SECRET",true);
 const redirect=await ask("Redirect URI cadastrado (HTTPS)");
 const rawUrl=await ask("SUPABASE_URL (https://seu-projeto.supabase.co)");
 let supabase;try{supabase=new URL(rawUrl);}catch{throw new Error("SUPABASE_URL inválida. Informe a URL completa do projeto, começando com https://.");}
 if(supabase.protocol!=="https:"||!supabase.hostname.endsWith(".supabase.co")||supabase.pathname!=="/")throw new Error("Informe a URL HTTPS do projeto Supabase sem caminho.");
 const sbKey=await ask("SUPABASE_SERVICE_ROLE_KEY",true);
 if(!clientId||!clientSecret||!sbKey)throw new Error("Credenciais obrigatórias.");
 const sb=async(path,opts={})=>{
   const r=await fetch(new URL("/rest/v1/"+path,supabase),{...opts,headers:{apikey:sbKey,...(!sbKey.startsWith("sb_secret_")?{Authorization:"Bearer "+sbKey}:{}),"Content-Type":"application/json",...opts.headers},signal:AbortSignal.timeout(20000)});
   if(!r.ok)throw new Error("Supabase HTTP "+r.status+"; confira chave e migração.");
   return r.json();
 };
 await sb("symba_ml_oauth?select=id&limit=1");
 const session=makeAuth(clientId,redirect);
 console.log("\nAbra esta URL no navegador e autorize sua conta:\n"+session.url+"\n");
 const code=readCallback(await ask("Cole a URL completa de retorno (não envie no chat)",true),session);
 const token=await exchange({grant_type:"authorization_code",client_id:clientId,client_secret:clientSecret,code,redirect_uri:redirect,code_verifier:session.verifier});
 await saveToken(sb,token,clientSecret);
 console.log("Mercado Livre autorizado. Tokens criptografados salvos no Supabase.");
}catch(e){console.error(e.message);process.exitCode=1;}finally{rl.close();}
