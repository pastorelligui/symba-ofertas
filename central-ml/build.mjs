import fs from 'node:fs/promises';
const url=process.env.SYMBA_PUBLIC_SUPABASE_URL||'';
const key=process.env.SYMBA_PUBLIC_SUPABASE_KEY||'';
if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url))throw Error('Configure SYMBA_PUBLIC_SUPABASE_URL com a URL HTTPS do projeto de teste.');
let safeKey=/^sb_publishable_[A-Za-z0-9_-]+$/.test(key);
if(!safeKey){try{safeKey=JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString()).role==='anon'&&key.split('.').length===3;}catch{}}
if(!safeKey)throw Error('Use exclusivamente a chave publishable ou anon; chaves privilegiadas são recusadas.');
await fs.rm(new URL('./dist',import.meta.url),{recursive:true,force:true});
await fs.cp(new URL('./public',import.meta.url),new URL('./dist',import.meta.url),{recursive:true});
await fs.writeFile(new URL('./dist/config.mjs',import.meta.url),'export const config = '+JSON.stringify({url,key})+';\n');
await fs.writeFile(new URL('./dist/_headers',import.meta.url),`/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https://*.mlstatic.com; connect-src 'self' ${url}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cache-Control: no-store
  X-Robots-Tag: noindex, nofollow
`);
console.log('Central estática preparada (somente configuração pública).');
