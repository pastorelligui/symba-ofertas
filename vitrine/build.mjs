import fs from 'node:fs';
const url=process.env.SYMBA_PUBLIC_URL || 'https://cqhbtygrwughqoxcrspj.supabase.co';
const key=process.env.SYMBA_PUBLIC_KEY || '';
if(url!=='https://cqhbtygrwughqoxcrspj.supabase.co')throw Error('URL Supabase inesperada');
if(!key.startsWith('sb_publishable_'))throw Error('Defina SYMBA_PUBLIC_KEY com uma chave publishable (sb_publishable_). Nunca use service_role.');
fs.writeFileSync(new URL('./config.js',import.meta.url),'window.SYMBA_CONFIG = '+JSON.stringify({url,key})+';\n');
