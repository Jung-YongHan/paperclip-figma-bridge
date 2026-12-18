// Temporary local previews for trusted same-host clients. Inputs are already
// validated screenshot bytes, never a client path, a URL or a provider file.
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync,
  realpathSync, rmdirSync, unlinkSync, writeFileSync
} from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { imageType } from './assets.mjs';

const info = path => lstatSync(path, { bigint:true, throwIfNoEntry:false });
const same = (a,b) => a && b && a.dev===b.dev && a.ino===b.ino && a.uid===b.uid && a.birthtimeNs===b.birthtimeNs;
const owned = s => s && s.uid === BigInt(process.getuid());
function check(value) {
  if (!value) throw Error('Preview unavailable.');
}
function directory(path, privateOnly=false) {
  const s=info(path);
  check(s?.isDirectory() && owned(s) && !(s.mode & (privateOnly?0o077n:0o022n)) &&
    realpathSync.native(path)===path && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(path));
  return s;
}
function workDir(root) {
  check(typeof process.getuid==='function' && constants.O_NOFOLLOW && info(root)?.isDirectory());
  const base=realpathSync.native(root);
  directory(base);
  const work=join(base,'work');
  const anchor=directory(work);
  return {work, verify(){check(same(anchor,directory(work)));}};
}
function privateFile(s) {
  return s?.isFile() && owned(s) && s.nlink===1n && (s.mode & 0o777n)===0o400n;
}

// Only names minted by this installation qualify for crash recovery. No
// recursive removal or probing arbitrary data under work/ or Antigravity.
function signature(secret, stem) {
  return createHmac('sha256',secret).update('preview-v1/'+stem).digest('hex').slice(0,32);
}
const pattern=/^preview-(\d{1,12})-(\d{1,16})-([0-9a-f]{32})-([0-9a-f]{32})$/;
export function cleanOrphans(root,secret,now=Date.now()) {
  let work;
  try { work=workDir(root); } catch { return; }
  for (const name of readdirSync(work.work)) {
    const match=pattern.exec(name);
    if (!match || signature(secret,name.slice(0,-33))!==match[4]) continue;
    if (Number(match[2])>now) {
      // Do not interfere with another live server using the same installation.
      try { process.kill(Number(match[1]),0); continue; }
      catch (e) { if (e.code!=='ESRCH') continue; }
    }
    try {
      work.verify();
      const dir=join(work.work,name), anchor=directory(dir,true);
      const files=readdirSync(dir);
      if (files.some(f=>!/^image-[01]\.png$/.test(f) || !privateFile(info(join(dir,f))))) continue;
      for (const file of files) {
        work.verify();
        check(same(anchor,directory(dir,true)) && privateFile(info(join(dir,file))));
        unlinkSync(join(dir,file));
      }
      work.verify();
      if (same(anchor,directory(dir,true))) rmdirSync(dir);
    } catch { /* Never follow or remove replacement trees. */ }
  }
}

export function stagePreview(root,secret,images,expires) {
  check(images.length>0 && images.length<=2 && Number.isSafeInteger(expires));
  for (const {id,png} of images) {
    check(/^\d{1,18}:\d{1,18}$/.test(id) && Buffer.isBuffer(png) && imageType(png)==='png');
  }
  const parent=workDir(root);
  const stem='preview-'+process.pid+'-'+expires+'-'+randomBytes(16).toString('hex');
  const dir=join(parent.work,stem+'-'+signature(secret,stem));
  const files=[];
  mkdirSync(dir,{mode:0o700});
  const anchor=directory(dir,true);
  function verify() {
    parent.verify();
    check(same(anchor,directory(dir,true)));
  }
  function paths() {
    verify();
    for (const {path,saved} of files) {
      const actual=info(path);
      check(privateFile(actual) && same(actual,saved) && actual.size===saved.size &&
        actual.ctimeNs===saved.ctimeNs && actual.mtimeNs===saved.mtimeNs &&
        realpathSync.native(path)===path);
    }
    return files.map(({path,nodeId})=>({nodeId,path}));
  }
  function dispose() {
    try {
      parent.verify();
      if (!info(dir)) return true;
      verify();
      for (const {path,saved} of files) {
        verify();
        const s=info(path);
        if (privateFile(s) && same(saved,s)) unlinkSync(path);
      }
      verify();
      rmdirSync(dir);
      return true;
    } catch { return false; }
  }
  try {
    for (const [index,{id,png}] of images.entries()) {
      verify();
      const path=join(dir,'image-'+index+'.png');
      const flags=constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY;
      const fd=openSync(path,flags,0o400);
      try {
        const file={nodeId:id,path,saved:fstatSync(fd,{bigint:true})};
        files.push(file);
        check(privateFile(file.saved));
        writeFileSync(fd,png);
        file.saved=fstatSync(fd,{bigint:true});
        check(file.saved.size===BigInt(png.length));
      } finally { closeSync(fd); }
    }
    return {paths,dispose};
  } catch {
    if (!dispose()) throw Object.assign(Error('Preview cleanup failed.'),{cleanupFailed:true});
    throw Error('Preview unavailable.');
  }
}
