import { DatabaseSync } from 'node:sqlite';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync, fsyncSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

export function privateFile(path, limit=262144) {
  let s;
  try { s=lstatSync(path); } catch(e) { if(e.code==='ENOENT')return; throw e; }
  if (!s.isFile() || s.size>limit || process.platform!=='win32' && (s.uid!==process.getuid() || s.mode&0o077))
    throw Error('Expected an owner-only regular file.');
  return s;
}
export function readPrivate(path,fallback) {
  if(!privateFile(path))return fallback;
  try { return JSON.parse(readFileSync(path,'utf8')); }
  catch { throw Error('Malformed private JSON. Inspect the backup before restoring.'); }
}
export function atomic(path,value) {
  const tmp=path+'.'+randomUUID();
  try {
    writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
    renameSync(tmp,path);
    if(process.platform!=='win32'){
      const fd=openSync(dirname(path),'r');
      try{fsyncSync(fd);}finally{closeSync(fd);}
    }
  }finally{rmSync(tmp,{force:true});}
}

// One short cross-process critical section, never held over a network call.
// The journal survives a process crash even if the JSON projection was not installed.
export function locked(root,fn) {
  const path=join(root,'local.requests.sqlite');
  if(!privateFile(path,Infinity)){
    try {closeSync(openSync(path,'wx',0o600));} catch(e){if(e.code!=='EEXIST')throw e;}
    privateFile(path,Infinity);
  }
  const db=new DatabaseSync(path);
  try{
    db.exec(`PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, data TEXT NOT NULL);`);
    const store={
      get:id=>JSON.parse(db.prepare('SELECT data FROM requests WHERE id=?').get(id)?.data??'null'),
      all:()=>db.prepare('SELECT data FROM requests').all().map(r=>JSON.parse(r.data)),
      put:r=>db.prepare('INSERT OR REPLACE INTO requests VALUES(?,?)').run(r.requestId,JSON.stringify(r))
    };
    const result=fn(store);
    db.exec('COMMIT');
    return result;
  }finally{db.close();}
}
