import { locked } from './storage.mjs';
import { policy, registry, fileInfo, checkRoom, saveRegistry, listFiles, checkName } from './files.mjs';
import { remote } from './remote.mjs';

function destination(p,args){
  const id=args.target??p.defaultTarget??(p.targets.length===1?p.targets[0].id:null);
  const t=p.targets.find(x=>x.id===id);
  if(!p.enabled||!t||!p.editors.includes(args.editorType))throw Error('Creation disabled or destination/editor not allowed.');
  return t;
}
function approval(p,s,f){
  const match=x=>x.fileKey===f.fileKey&&x.editorType===f.editorType;
  const a=p.approved.find(match);
  if(a&&p.editors.includes(f.editorType))return a;
  const r=s.all().find(x=>x.phase==='done'&&match(x));
  if(r&&p.editors.includes(f.editorType)&&p.targets.some(x=>x.planKey===r.planKey&&x.projectId===r.projectId))return r;
  throw Error('Registration requires prior administrator approval or verified creation history.');
}
function result(f,alias){return {alias,url:f.fileUrl,editorType:f.editorType};}
function same(r,a){return r.alias===a.alias&&r.name===a.name&&r.editorType===a.editorType&&r.target===a.target;}
const uncertain={ok:false,outcomeUnknown:true,message:'Creation unconfirmed. Verify in Figma. Do not recreate.'};

export function management(root,config,connect=remote){
  // Pending jobs include queued work. Cross-process exclusion starts at the
  // durable send fence after whoami. The service owns one queue per registry.
  const pending=new Map();
  function submit(queue,name,args){
    const create=name==='create_file';
    checkName(args.alias);
    if(create)args.editorType??='design';
    const other=[...pending.values()].find(x=>x.args.alias===args.alias||create&&x.args.requestId===args.requestId);
    if(other){
      if(create&&other.args.requestId===args.requestId&&same(other.args,args))return queue.stat(other.jobId);
      throw Error('Duplicate pending alias or request.');
    }
    const f=create?null:fileInfo(args.url);
    const known=locked(root,s=>{
      const r=create?s.get(args.requestId):null;
      if(r){
        if(!same(r,args))throw Error('Request ID already bound to different arguments.');
        if(r.phase==='sent'||r.phase==='done')return snapshot(r);
        if(r.phase==='created'){destination(policy(root),args);return;}
      }
      const p=policy(root);
      if(create)destination(p,args);
      else approval(p,s,f);
      checkRoom(registry(root,config),args.alias,f?.fileKey,s,p.limit);
    });
    if(known)return known;
    const job=queue.submit({name,key:f?.fileUrl??'alias:'+args.alias,args,write:true});
    pending.set(job.jobId,{args,jobId:job.jobId});
    return job;
  }
  function snapshot(r){
    const status=r.phase==='sent'?'outcome_unknown':r.phase==='created'?'partial':'reported_completed';
    return {jobId:r.jobId,operation:'create_file',file:r.alias,status,
      result:status==='outcome_unknown'?uncertain:{ok:r.phase==='done',...result(r,r.alias),partial:r.phase==='created'}};
  }
  function recover(id){
    return locked(root,s=>{
      const r=s.all().find(x=>x.jobId===id||x.recoveryJobId===id);
      if(!r)throw Error('Job not found or expired.');
      return {...snapshot(r),jobId:id};
    });
  }
  async function execute(job,a,signal){
    const create=job.operation==='create_file';
    let stage='authentication';
    let sent=false,confirmed=false,f;
    try{
      const m=connect(signal);
      let p=policy(root),record,access;
      if(create){
        stage='plan and Full seat';
        const t=destination(p,a);
        const plans=await m.plans();
        if(!plans.some(x=>x.key===t.planKey&&x.seat==='Full'))throw Error();
        const previous=locked(root,s=>s.get(a.requestId));
        if(previous){
          if(!same(previous,a)||previous.planKey!==t.planKey||previous.projectId!==t.projectId)throw Error();
          if(previous.phase!=='created')return snapshot(previous).result;
          record=previous;
          f=fileInfo(record.fileUrl);
        }else{
          stage='creation authorization or capacity';
          record={...a,planKey:t.planKey,projectId:t.projectId,jobId:job.jobId,phase:'sent',startedAt:new Date().toISOString()};
          f=await m.create(a,t,()=>{
            locked(root,s=>{
              const current=policy(root);
              const selected=destination(current,a);
              if(s.get(a.requestId)||selected.planKey!==t.planKey||selected.projectId!==t.projectId)throw Error();
              checkRoom(registry(root,config),a.alias,null,s,current.limit);
              s.put(record);
            });
            sent=true;
          });
          if(!sent)throw Error();
          Object.assign(record,f,{phase:'created'});
          locked(root,s=>s.put(record));
        }
        confirmed=true;
        access={name:a.name,write:p.write};
      }else{
        f=fileInfo(a.url);
        access=locked(root,s=>approval(p,s,f));
      }
      const write=create&&access.write===true&&f.editorType==='design';
      stage='file access and editor';
      const info=await m.inspect(f,write);
      if(!info.read||write&&!info.writeProbe||info.editorType!==f.editorType)throw Error();
      signal.throwIfAborted();
      stage='registration';
      const alias=a.alias;
      return locked(root,s=>{
        p=policy(root);
        if(create){
          const t=destination(p,a);
          if(t.planKey!==record.planKey||t.projectId!==record.projectId)throw Error();
        }else approval(p,s,f);
        const files=registry(root,config);
        const existing=files.get(alias);
        if(!(create&&existing?.fileUrl===f.fileUrl&&s.get(a.requestId)?.phase==='created')){
          checkRoom(files,alias,f.fileKey,s,p.limit,a.requestId);
          files.set(alias,{fileUrl:f.fileUrl,editorType:f.editorType,write:write&&p.write,
            name:access.name||info.name||alias,registeredAt:new Date().toISOString()});
          saveRegistry(root,files);
        }
        const entry=listFiles(root,config,true).find(x=>x.alias===alias);
        if(!entry)throw Error();
        if(create)s.put({...record,phase:'done',recoveryJobId:job.jobId});
        return {ok:true,...result(f,alias),...entry,metadata:info};
      });
    }catch{
      if(confirmed)return {ok:false,partial:true,...result(f,a.alias),message:'File created. Restore access and replay identical request for registration only.'};
      if(sent)return uncertain;
      return {ok:false,outcomeUnknown:false,message:'Could not verify '+stage+'. No new creation sent.'};
    }
  }
  return {submit,execute,recover,forget:job=>pending.delete(job.jobId)};
}
