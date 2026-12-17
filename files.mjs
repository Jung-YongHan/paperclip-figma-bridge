import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';

export const ALIAS = '^[a-z][a-z0-9_-]{0,47}$';
export function canonicalUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw Error('Invalid Figma Design URL.'); }
  const match = /^\/(?:design|file)\/([A-Za-z0-9]{6,128})(?:\/[^/]*)?\/?$/.exec(u.pathname);
  if (!match || u.protocol !== 'https:' || !['www.figma.com','figma.com'].includes(u.hostname) ||
      u.port || u.username || u.password) throw Error('Only a Figma Design file is allowed.');
  return 'https://www.figma.com/design/' + match[1] + '/Bridge-Design';
}
function checkName(alias) {
  if (typeof alias !== 'string' || !new RegExp(ALIAS).test(alias) || ['test','constructor','prototype'].includes(alias))
    throw Error('Use a distinct lowercase alias. The original test file is reserved.');
}
function registry(root, config) {
  const path = join(root,'local.files.json');
  const files = new Map([['test',{fileUrl:canonicalUrl(config.fileUrl),write:true}]]);
  if (!existsSync(path)) return files;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 32768 || (process.platform !== 'win32' && (stat.mode & 0o077))) throw Error();
    const rows = JSON.parse(readFileSync(path,'utf8'));
    if (!Array.isArray(rows) || rows.length>64) throw Error();
    for (const {alias,fileUrl,write} of rows) {
      checkName(alias);
      if (files.has(alias) || typeof write!=='boolean' || fileUrl!==canonicalUrl(fileUrl) ||
          [...files.values()].some(f=>f.fileUrl===fileUrl)) throw Error();
      files.set(alias,{fileUrl,write});
    }
    return files;
  } catch { throw Error('Check local.files.json structure and private permissions (600).'); }
}
export function resolveFile(root,config,alias='test') {
  const file = registry(root,config).get(alias);
  if (!file) throw Error('Unregistered file. Check files before requesting a job.');
  return file;
}
export function listFiles(root,config,drafts=false) {
  return [...registry(root,config)].map(([alias,entry])=>({alias,default:alias==='test',writable:drafts && entry.write}));
}
export function changeFile(root,config,action,alias,raw,write=false) {
  checkName(alias);
  const files = registry(root,config);
  if (action==='add') {
    const fileUrl=canonicalUrl(raw);
    if (files.size >=65 || files.has(alias) || [...files.values()].some(f=>f.fileUrl===fileUrl))
      throw Error('Duplicate alias, file or full registry. Remove the old registration first.');
    files.set(alias,{fileUrl,write:write===true});
  } else if (action==='remove' && files.has(alias)) files.delete(alias);
  else throw Error('Unknown entry or action.');
  files.delete('test');
  const dest = join(root,'local.files.json'), tmp=dest+'.'+randomUUID();
  try {
    writeFileSync(tmp,JSON.stringify([...files].map(([alias,f])=>({alias,...f})),null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(tmp,dest);
  } finally { if(existsSync(tmp)) unlinkSync(tmp); }
}
if (fileURLToPath(import.meta.url)===process.argv[1]) {
  try {
    const root=dirname(fileURLToPath(import.meta.url));
    const config=JSON.parse(readFileSync(join(root,'local.config.json'),'utf8'));
    const [command='list',alias,...options]=process.argv.slice(2);
    if(command==='add' && alias && (options.length===0 || (options.length===1 && options[0]==='--write'))) {
      const rl=createInterface({input:process.stdin,output:process.stdout});
      let raw;
      try{raw=(await rl.question('Figma DESIGN file URL: ')).trim();}finally{rl.close();}
      changeFile(root,config,'add',alias,raw,options.includes('--write'));
    } else if(command==='remove' && alias && !options.length) changeFile(root,config,'remove',alias);
    else if(command!=='list'||alias) throw Error('node files.mjs list | add ALIAS [--write] | remove ALIAS');
    console.table([...registry(root,config)].map(([alias,f])=>({alias,writeWhenDraftsEnabled:f.write,fileUrl:f.fileUrl})));
  }catch(e){console.error(e instanceof SyntaxError?'Invalid local configuration.':e.message);process.exitCode=1;}
}
