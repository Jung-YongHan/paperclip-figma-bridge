import { ALIAS,fileInfo } from './files.mjs';
import { validateAssetName } from './assets.mjs';

const obj=(properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
const str=(maxLength,pattern)=>({type:'string',minLength:1,maxLength,...(pattern?{pattern}:{})});
const opt=(...values)=>({type:'string',enum:values});
const num=(minimum,maximum,type='number')=>({type,minimum,maximum});
const arr=(items,maxItems,minItems=1)=>({type:'array',items,minItems,maxItems});
const file=str(48,ALIAS), nodeId=str(37,'^[0-9]{1,18}:[0-9]{1,18}$');
const title=str(80,'^[^\\r\\n]+$');
const brief={...str(2400),description:'Up to 2400 Unicode code points. Shorten longer instructions before submitting.'};
const sections={...arr(nodeId,12),uniqueItems:true,
  description:'Optional IDs of 1–12 distinct sections inside the target. Requires nodeId. Exclude the target itself.'};
const screen=obj({file,title,width:num(240,2560,'integer'),height:num(240,3000,'integer'),brief},['title','width','height','brief']);
const part=str(48,'^[^,=\\r\\n]+$'), id=str(32,'^[a-zA-Z][a-zA-Z0-9_-]*$');
const family=str(80), style=str(60), name=str(96,'^[^\\r\\n]+$');
const platform=opt('web','ios','android','all');
const tools=[];
function define(name,description,schema=obj(),write=false,destructive=false) {
  tools.push({name,description:description+(Object.hasOwn(expected,name)?' Asynchronous. Use stat with jobId.':''),
    inputSchema:schema,annotations:{readOnlyHint:!write,destructiveHint:destructive,
      ...(write?{idempotentHint:false}:{}),openWorldHint:Object.hasOwn(expected,name)||['create_file','register_file'].includes(name)}});
}
// Each subarray is a requirement. One reported tool in every subarray must match.
export const expected={
  who:[['whoami']],peek:[['get_metadata']],
  review:[['get_screenshot'],['get_metadata','get_design_context']],
  handoff:[['get_design_context'],['get_screenshot']],
  draft:[['use_figma']],wire:[['use_figma']],revise:[['use_figma']],edit:[['use_figma']],
  flow:[['use_figma']],component:[['use_figma']],proto:[['use_figma']],tokens:[['use_figma']],
  place:[['upload_assets'],['get_screenshot']]
};
define('ping','Check bridge health and draft mode locally. No AI or Figma call.');
define('files','List bridge registrations, effective permissions and supported operations. Not a Figma workspace search. If omitted, file defaults to test.');
define('assets','List private registered image aliases, mime types, sizes and digests. No paths or file contents.');
define('who','Read Figma identity, plan and seat without identifiers.');
define('peek','Inspect file metadata or a node such as 12:34. For large nodes, include known section IDs.',obj({file,nodeId,sections}));
define('review','Visual QA using rendered screenshot and layer metadata. Optional sections and same-file reference node. Keep jobId private; report only queueRef.',obj({file,nodeId,sections,compareId:nodeId,platform,focus:str(600)},['nodeId']));
define('handoff','Read a design and produce an engineering handoff with layout, tokens, states and acceptance checks. Keep jobId private; report only queueRef.',obj({file,nodeId,platform},['nodeId']));
define('stat','Poll queued/running jobs at least 5 seconds apart. Never resubmit uncertain writes. For cached review/handoff PNGs on the same trusted host, request imageMode=file, read only the returned imageFiles with read_file, then imageMode=release. Keep paths and jobId private.',
  obj({jobId:str(36,'^[0-9a-f-]{36}$'),
    includeImages:{type:'boolean',description:'Return cached PNGs as MCP image blocks. Omit when using imageMode.'},
    imageMode:{...opt('file','release'),description:'After completion or partial only. file stages temporary PNGs until the original expiry (up to 5 minutes). release discards both files and cached images immediately.'}
  },['jobId']));
define('jobs','List running and queued jobs locally. Defaults to offset 0 and limit 50. Visual jobs show queueRef only. Use your original jobId with stat.',
  obj({offset:num(0,Number.MAX_SAFE_INTEGER,'integer'),limit:num(1,100,'integer')}));
define('draft','Append one editable high-fidelity screen in a registered draft file.',screen,true);
define('wire','Append one low-fidelity Auto Layout wireframe. Include the scenario and state.',screen,true);
define('revise','Clone the specified frame, apply feedback to the copy under a new title, preserve the original.',obj({file,nodeId,title,brief},['nodeId','title','brief']),true);
define('edit','Replace exact text in one unlocked TEXT node. Requires its current string. Prefer revise for layout changes.',
  obj({file,nodeId,before:str(1000),after:str(1000)},['nodeId','before','after']),true,true);
define('flow','Draw an editable flow in Figma Design. Optional step and edge kinds distinguish decisions, exceptions and returns.',
  obj({file,title,steps:arr(obj({id,label:str(100),kind:opt('start','step','decision','exception','end')},['id','label']),24),
    edges:arr(obj({from:id,to:id,label:str(48),kind:opt('forward','exception','return')},['from','to']),48,0)},['title','steps']),true);
define('component','Create a local component or a variant set from copies of existing frames. Property defaults to State.',
  obj({file,title,property:part,variants:arr(obj({nodeId,value:part},['nodeId','value']),12)},['title','variants']),true);
define('tokens','Create or reuse local color and spacing variables in one collection and local text styles. Refuse mismatched values.',
  obj({file,collection:title,colors:arr(obj({name,value:str(7,'^#[0-9a-fA-F]{6}$')},['name','value']),48,0),
    spacing:arr(obj({name,value:num(0,4096)},['name','value']),40,0),
    textStyles:arr(obj({name,family,style,size:num(1,512),lineHeight:num(1,1024)},['name','family','style','size','lineHeight']),20,0)},['collection']),true);
define('proto','Append a prototype link per source and trigger to a same-page frame. No existing trigger replacement.',
  obj({file,links:arr(obj({from:nodeId,to:nodeId,trigger:opt('click','hover'),transition:opt('instant','dissolve','smart')},
    ['from','to','trigger','transition']),24)},['links']),true);
define('place','Upload one registered image into a new frame, or set an unlocked empty rectangle fill with nodeId and replaceFill=true. Never resubmit after uncertain placement. Check uploadPhase and visualCheck.',
  obj({file,asset:str(48,ALIAS),nodeId,replaceFill:{type:'boolean'}},['asset']),true,true);

define('create_file','Create one approved blank file and register it. Asynchronous. Poll stat. Reuse requestId. Never retry an unknown outcome.',
  obj({alias:file,name:str(100,'^[^\\r\\n]+$'),editorType:opt('design','figjam','slides'),
    requestId:str(96,'^[a-zA-Z0-9_-]+$'),target:file},['alias','name','requestId']),true);
define('register_file','Register an approved Figma URL read-only. Asynchronous. Poll stat.',
  obj({alias:file,url:str(2048,'^https://(www[.])?figma[.]com/(design|board|slides|file)/')},['alias','url']),true);
// Some runners prefix app tools and drop the schema above 64 characters.
// Both spellings share the immutable contract and the same admission path.
const registration=tools.find(t=>t.name==='register_file');
tools.push({...registration,name:'reg_file',description:'Short alias for register_file. '+registration.description});
export const toolList=drafts=>tools.filter(t=>drafts||t.annotations.readOnlyHint);
export const isWrite=name=>tools.some(t=>t.name===name && !t.annotations.readOnlyHint);
const bad=()=>{ throw Error('Invalid arguments. Check names, sizes, IDs and values. URLs, paths and executable instructions are not accepted.'); };
function check(s,v,path) {
  if(s.type==='object'){
    if(!v||typeof v!=='object'||Array.isArray(v)||s.required.some(k=>!Object.hasOwn(v,k))) bad();
    for(const [k,x] of Object.entries(v)){
      if(!Object.hasOwn(s.properties,k)) bad();
      // Append schema-approved names only. Never echo supplied keys or values.
      check(s.properties[k],x,path+'.'+k);
    }
  } else if(s.type==='array'){
    if(!Array.isArray(v)) bad();
    if(v.length<s.minItems||v.length>s.maxItems)
      throw Error(path+' has '+v.length+' items. Minimum '+s.minItems+', maximum '+s.maxItems+'.');
    for(let i=0;i<v.length;i++) check(s.items,v[i],path+'['+i+']');
    if(s.uniqueItems&&new Set(v).size!==v.length) throw Error(path+' must contain distinct IDs.');
  } else if(s.type==='string'){
    if(typeof v!=='string') bad();
    // JSON Schema maxLength counts Unicode code points, not UTF-16 code units.
    if(s.maxLength!==undefined && (v.length>s.maxLength || v.length<s.minLength)){
      const length=Array.from(v).length;
      if(length<s.minLength||length>s.maxLength)
        throw Error(path+' has '+length+' characters. Minimum '+s.minLength+', maximum '+s.maxLength+'.');
    }
    if(path==='register_file.url'||path==='reg_file.url'){fileInfo(v);return;}
    if(!v.trim()||(s.enum&&!s.enum.includes(v))||
       (s.pattern&&!new RegExp(s.pattern).test(v))||
       /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]|(?:https?|file|ssh|data|javascript|ftp):(?:\/\/)?|figma\.com\/|(?:^|\s)(?:~\/|\/(?:Users|etc|private|home|var|tmp)\/|\.\.\/)|\b(?:figd_|ya29\.|sk-proj-)\S+/i.test(v)) bad();
  } else if(s.type==='boolean'){if(typeof v!=='boolean') bad();}
  else if(!Number.isFinite(v)||v<s.minimum||v>s.maximum||(s.type==='integer'&&!Number.isInteger(v))) bad();
}
const unique=values=>{if(new Set(values).size!==values.length)bad();};
export function validate(name,a,drafts) {
  const t=toolList(drafts).find(t=>t.name===name);
  if(!t)throw Error('Tool unavailable. Writes require --drafts.');
  check(t.inputSchema,a,t.name);
  if(name==='stat' && a.imageMode && Object.hasOwn(a,'includeImages'))
    throw Error('Choose imageMode or includeImages, not both.');
  if((name==='peek'||name==='review')&&a.sections){
    if(!a.nodeId) throw Error(name+'.sections requires nodeId.');
    if(a.sections.includes(a.nodeId)) throw Error(name+'.sections must exclude the target nodeId.');
  }
  if(name==='edit' && a.before===a.after) bad();
  if(name==='review' && a.compareId===a.nodeId) bad();
  if(name==='place'){
    validateAssetName(a.asset);
    if(Boolean(a.nodeId)!==(a.replaceFill===true))bad();
  }
  if(name==='flow'){
    const ids=a.steps.map(s=>s.id);
    unique(ids);
    unique((a.edges||[]).map(e=>JSON.stringify([e.from,e.to,e.label||''])));
    for(const e of a.edges||[])if(e.from===e.to||!ids.includes(e.from)||!ids.includes(e.to))bad();
  }
  if(name==='component'){
    unique(a.variants.map(v=>v.nodeId));
    unique(a.variants.map(v=>v.value.trim()));
  }
  if(name==='proto'){
    unique(a.links.map(v=>v.from+'-'+v.trigger));
    if(a.links.some(v=>v.from===v.to))bad();
  }
  if(name==='tokens'){
    const vars=[...(a.colors||[]),...(a.spacing||[])], styles=a.textStyles||[];
    if(!vars.length&&!styles.length)bad();
    unique(vars.map(x=>x.name.trim()));
    unique(styles.map(x=>x.name.trim()));
    if(vars.some(v=>/[.{}$]/.test(v.name)||v.name.trim()!==v.name))bad();
  }
  return a;
}
