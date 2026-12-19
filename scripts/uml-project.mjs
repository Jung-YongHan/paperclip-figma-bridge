import { createHash } from "node:crypto";
import { obj,own,ref,board,title,classifier,dependency,textView } from './uml-views.mjs';
import { toolList } from '../actions.mjs';
import { sequence } from './uml-sequence.mjs';
import { dataflow } from './uml-dataflow.mjs';

// Append each released design here explicitly. Never infer historical features from the live schema.
const designs=['0.2.0','0.3.0','0.3.1','0.4.0','0.4.1','0.4.2','0.4.3','0.4.4','0.4.5','0.4.6','0.4.7','0.5.0'];
const notes=[
  ['Single remote job. A concurrent request can be rejected.','원격 작업 한 건만 실행하며 실행 중인 요청이 있으면 다음 요청을 거절합니다.'],
  ['Independent jobs can overlap. Writes lock their file.','독립 작업을 함께 실행하고 같은 파일을 편집하는 동안 다른 작업을 대기시킵니다.'],
  ['Both execution and waiting limits are configurable.','동시 실행 한도와 대기열 크기를 설정할 수 있습니다.'],
  ['Section coverage and partial results. Optional REST support.','하위 영역의 검수 범위와 부분 완료를 구분합니다. 선택형 REST 조회를 지원합니다.'],
  ['The current CLI session supplies saved responses. REST removed.','현재 CLI 실행에서 생성된 응답만 복구합니다. REST 조회를 제거했습니다.'],
  ['Recognize saved media and check the precise step directory.','미디어 저장 안내와 해당 실행 단계의 폴더를 대조합니다.'],
  ['Decode more screenshot formats. Retain verified sections.','스크린샷 형식 지원을 늘리고 이미 검수한 영역을 보존합니다.'],
  ['Verify viewer evidence and check digits for supported images.','뷰어의 이미지 열람 증거를 확인합니다. 지원하는 이미지에는 확인 숫자를 사용합니다.'],
  ['Agents can view temporary PNGs and release them immediately.','에이전트가 임시 PNG를 열람한 뒤 즉시 해제할 수 있습니다.'],
  ['The CLI reserves the upload. The bridge sends the image once.','CLI가 업로드를 예약하고 브리지가 이미지 본문을 한 번 전송합니다.'],
  ['Check the reservation and confirm hash-only responses through an independent read.','예약 검사를 수행하고 이미지 해시만 반환되면 별도 조회로 배치를 확인합니다.'],
  ['Check plan and request ID. Recover registration by key. Never recreate an uncertain file.','플랜과 요청 ID를 대조합니다. 키로 등록을 복구하고 결과 불명 시 재생성을 금지합니다.']
];

function snapshot(owner,release,t,brand,first){
  const {id:version,description}=release,i=designs.indexOf(version);
  if(i<0||!notes[i])throw Error('Missing reviewed UML view for '+version);
  const history=description.map((s,j)=>t(['Problem','Change','Evidence','Limits'],['문제','변경','검증','한계'])[j]+'   '+s).join('\n\n');
  const model=own(owner,'UMLModel','v'+version.replaceAll('.',''),version+' · '+release.title,{documentation:history});
  const name=t('Component diagram','전체 컴포넌트');
  const d=board(model,'overview',(first?'01   ':'')+name+'   /   '+version,first);
  d.documentation=history;
  title(d,brand+'   /   '+version+'      '+name,
    t('Dashed arrows point to the service used.    Green = added     Blue = modified     Amber = limitation',
      '점선 화살표는 사용하는 서비스 쪽을 가리킵니다.     초록 = 추가     파랑 = 수정     주황 = 제약'));
  const pkg=own(model,'UMLPackage','local','Bridge');
  const group=classifier(d,pkg,380,100,728,i>=11?882:709,'group');
  const status=(added,edits=[])=>i===added?'new':edits.includes(i)?'changed':'base';
  const items={};
  const box=(key,c,r,label,state,explanation)=>{
    const parent=c===1||c===2?pkg:model;
    const m=own(parent,'UMLComponent',key,label,{documentation:explanation});
    items[key]=classifier(d,m,38+394*c,158+174*r,230,72,state,parent===pkg?group:null);
  };
  const edge=(a,b,label,state='base',route=null)=>dependency(d,items[a],items[b],label,state,'UMLDependency',route);
  box('pc',0,0,'Paperclip',status(0),t('UX and UI agents use registered aliases.','UX·UI 디자이너가 등록된 별칭을 사용합니다.'));
  box('mcp',1,0,t('MCP endpoint','MCP 서버'),status(0,[2,3,8]),t('Local access, argument validation and file permissions.','로컬 인증, 입력 형식과 파일 권한을 확인합니다.'));
  box('queue',2,0,i?t('Job scheduler','작업 스케줄러'):t('Single job','단일 작업'),i?status(1,[2,3]):'limit',
    i?t('Default limits are 2 running and 16 waiting. File writes run exclusively.','기본 한도는 실행 2건과 대기 16건입니다. 같은 파일의 쓰기는 순서대로 처리합니다.'):history);
  box('agy',3,0,'Antigravity CLI',status(0,[4,9,10]),t('Sandboxed command using an existing Figma session.','기존 Figma 인증으로 샌드박스에서 실행합니다.'));
  box('figma',3,1,'Figma MCP',status(0),t('Authenticated Figma operations.','인증된 Figma 도구를 호출합니다.'));
  box('design',3,2,'Figma Design',status(0),t('Editable nodes, files, interactions and resources.','편집 가능한 노드, 파일, 상호작용과 리소스를 보관합니다.'));
  box('inspect',2,1,i>=3?t('Read coverage','검수 범위 판정'):t('Inline results','인라인 응답'),status(0,[3,4,6]),
    t('Assess observed structure, image coverage and incomplete reads.','구조와 이미지의 확인 범위 및 누락을 판정합니다.'));
  edge('pc','mcp','tools/call',status(0,[3]));
  edge('mcp','queue','jobId',status(0,[1,2]));
  edge('queue','agy','agy --sandbox');
  edge('agy','figma',t('Figma tools','Figma 도구'));
  edge('figma','design',t('Read / edit','조회 · 편집'));
  edge('queue','inspect',t('Read result','조회 결과'));
  if(i>=3){
    box('cache',1,1,t('Review image cache','검수 이미지 캐시'),status(3,[8]),t('Cache for review and handoff.','검수와 핸드오프 이미지 보관소입니다.'));
    edge('mcp','cache',i>=8?'stat · imageMode':'includeImages',status(3,[8]));
    edge('inspect','cache','PNG');
  }
  if(i>=8){
    box('preview',0,1,t('Local PNG reader','로컬 PNG 열람'),status(8),t('Read matching files on the same host, then release immediately.','같은 호스트에서 요청한 노드만 열고 즉시 해제합니다.'));
    edge('pc','preview','read_file',status(8));edge('preview','cache','file / release',status(8));
  }
  if(i>=4){
    box('recover',2,2,t('Response recovery','대용량 응답 복구'),status(4,[5,6]),t('Match conversation, step, file, node and tool.','대화, 실행 단계, 파일, 노드, 도구를 대조합니다.'));
    box('viewer',1,2,t('Image viewer','검수 뷰어'),status(4,[7]),t('Inspect a scoped copy. Only return supported observations.','검증한 복사본에서 관찰한 내용만 반환합니다.'));
    edge('inspect','recover',t('Tool event','도구 이벤트'),status(4,[5,6]));
    edge('recover','viewer',i>=7?t('View proof','열람 근거'):'PNG',status(4,[7]));
  }else if(i===3){
    box('rest',2,2,t('Optional REST reader','선택형 REST 조회'),status(3),history);
    edge('inspect','rest','REST',status(3));edge('rest','design',t('Separate token','별도 토큰'),status(3));
  }
  box('assets',0,3,t('Asset registry','등록 에셋 저장소'),status(0),t('Resolve a local asset alias and digest.','등록된 별칭으로 이미지와 해시를 조회합니다.'));
  box('place',1,3,t('Image placement','이미지 배치'),status(0,[9,10]),t('place accepts a registered asset. A replacement needs nodeId and replaceFill.','place는 등록 에셋을 받습니다. 교체에는 nodeId와 replaceFill이 필요합니다.'));
  box('upload',2,3,i>=9?t('HTTPS uploader','HTTPS 전송 모듈'):t('CLI upload request','CLI 업로드 요청'),i>=9?status(9):'limit',description[1]);
  box('endpoint',3,3,t('Figma upload service','Figma 업로드 서비스'),'base',t('A reservation and a placement receipt represent different stages.','주소 발급과 실제 배치 응답은 별개입니다.'));
  edge('place','assets',t('Asset alias','이미지 별칭'));
  edge('place','upload',i>=9?t('Verified image','검증된 이미지'):t('Staged copy','임시 사본'),status(0,[9,10]));
  edge('upload','endpoint',i>=9?'HTTPS POST':'upload_assets',i>=9?status(9):'limit');
  edge('endpoint','design',t('Image fill','이미지 채움'));
  const msg=i>=10?t('Check code and description. Match the POST hash to a verified node. Inspect toolCheck and placementProof.','설명과 검사 코드를 대조합니다. 전송 해시와 노드가 일치하는지 확인하고 toolCheck와 placementProof를 구분합니다.'):i>=9?t('The CLI calls upload_assets. The bridge sends the image. Check visualCheck after placement.','CLI가 upload_assets로 주소를 받으면 브리지가 전송합니다. 배치 후 visualCheck를 확인합니다.'):
    t('A request alone does not establish whether the image was placed.','요청만으로 실제 이미지 배치를 확인할 수 없습니다.');
  textView(d,'placement',{left:39,top:518,width:228,height:101},msg,true,13);
  if(i>=11){
    box('files',1,4,t('File policy and registry','파일 정책과 등록부'),status(11),description[1]);
    box('journal',2,4,t('Creation journal','생성 기록'),status(11),description[3]);
    box('fixed',3,4,t('Official MCP client','공식 MCP 호출'),status(11),description[1]);
    edge('files','journal','requestId',status(11));
    edge('journal','fixed','planKey',status(11));
    edge('fixed','figma','MCP',status(11),[[1450,890],[1500,890],[1500,368],[1450,368]]);
    edge('queue','files','alias',status(11),[[826,194],[792,194],[792,890],[662,890]]);
  }
  textView(d,'summary',{left:39,top:i>=11?1008:836,width:1408,height:48},t('Release','버전')+' '+version+'    '+t(...notes[i]),false,16);
  return {model,items};
}

function interfaces(root,items,t,contract){
  const owner=own(root,'UMLModel','io',t('02   MCP tool contracts','02   MCP 도구 입출력'));
  const d=board(owner,'contract',owner.name,false,'UMLClassDiagram');
  title(d,owner.name,t('Required and optional arguments and the returned evidence are recorded in each operation’s documentation.',
    '각 연산의 문서에 필수 인수, 선택 인수, 반환 내용을 기록했습니다.'));
  const sources=toolList(true);
  const service=classifier(d,items.mcp.m,538,118,242,70);
  const returns={ping:'Health',files:'FileList',assets:'AssetList',jobs:'QueuePage',stat:'Status'};
  const sets=[['Local',38,282,540,['ping','files','assets','jobs','stat']],
    ['Read',741,282,664,['who','peek','review','handoff']],
    ['Draft',38,596,540,['wire','draft','revise','edit','flow']],
    ['Design',741,596,664,['component','tokens','proto','place','create_file','register_file','reg_file']]];
  for(const [key,x,y,w,names] of sets){
    const api=own(owner,'UMLInterface',key,'I'+key+'Tools',{operations:[]});
    for(const name of names){
      const row=contract.find(r=>r[0]===name),schema=sources.find(s=>s.name===name).inputSchema;
      const fields=t(['Required','Optional','Output'],['필수','선택','출력']);
      const op=obj('UMLOperation',api._id+'_'+name,api._id,{name,parameters:[],
        documentation:fields.map((l,i)=>l+'   '+row[i+1]).join('\n')});
      api.operations.push(op);
      const param=(k,attrs)=>op.parameters.push(obj('UMLParameter',op._id+'_'+k,op._id,attrs));
      for(const [k,v] of Object.entries(schema.properties)){
        const optional=!schema.required.includes(k);
        const type=({integer:'int',number:'number',boolean:'bool',array:'List',string:'str'})[v.type]||'Value';
        param(k,{name:k,type,direction:'in',multiplicity:optional?'0..1':'1',documentation:t(optional?'Optional':'Required',optional?'선택':'필수')});
      }
      param('result',{direction:'return',type:returns[name]||'Job',documentation:row[3]});
    }
    const v=classifier(d,api,x,y,w,key==='Design'?222:194);
    Object.assign(v.v,{showType:true,showMultiplicity:false,showOperationSignature:true});
    const dest=x+w/2;
    const lane=x<500?610:700;
    const path=y===282?[[x<500?567:750,188],[dest,282]]:
      [[lane,188],[lane,693],[x<500?x+w:x,693]];
    dependency(d,service,v,'','base','UMLInterfaceRealization',path);
  }
  textView(d,'notice',{left:38,top:830,width:1372,height:55},
    t('Job means an accepted request. Use stat(jobId) for the final result. Draft and Design operations require draft mode and write access.',
    'Job은 요청 접수입니다. stat(jobId)에서 최종 결과를 확인합니다. Draft와 Design 연산은 초안 모드와 쓰기 권한이 필요합니다.'),false,15);
}

function interactions(root,items,t,qa){
  const owner=own(root,'UMLModel','timeline',t('03   Sequences','03   실행 순서'));
  function draw(key,name,roles,events){
    const participants=roles.map(k=>({key:k,name:items[k]?.m.name||k,typeId:items[k]?.m._id}));
    const messages=events.map(([from,to,label,reply])=>({from,to,label,reply:!!reply}));
    (owner.ownedElements??=[]).push(...sequence({id:owner._id+'_'+key,ownerId:owner._id,name,participants,messages}));
  }
  draw('read',t('01   Request and result','01   요청과 응답'),['pc','mcp','queue','agy','figma'],[
    ['pc','mcp','review(file, nodeId, sections)'],
    ['mcp','queue',t('Submit validated request','검증한 요청 접수')],
    ['queue','mcp','jobId + status',1],
    ['mcp','pc','jobId + status',1],
    ['queue','agy','agy --sandbox'],
    ['agy','figma','get_metadata / get_screenshot'],
    ['figma','agy',t('Metadata, PNG or size limit','메타데이터, PNG 또는 크기 제한'),1],
    ['agy','queue',t('Tool events and evidence','도구 이벤트와 검수 근거'),1],
    ['pc','mcp','stat(jobId)'],
    ['mcp','queue',t('Look up result','결과 조회')],
    ['queue','mcp',t('Scope and warnings','확인 범위와 경고'),1],
    ['mcp','pc','reported_completed / partial',1]
  ]);
  draw('image',t('02   Direct PNG inspection','02   PNG 직접 열람'),['pc','mcp','cache','preview'],[
    ['pc','mcp','stat(jobId, imageMode=file)'],['mcp','cache',t('Resolve cached target','대상 이미지 확인')],
    ['cache','mcp',t('Temporary path or unavailable','임시 경로 또는 제공 불가'),1],
    ['mcp','pc','ready + imageFiles[]',1],
    ['pc','preview','[ready] read_file(path)'],['preview','pc',t('PNG pixels or error','PNG 픽셀 또는 오류'),1],
    ['pc','mcp','stat(jobId, imageMode=release)'],['mcp','cache',t('Release this job’s PNGs','해당 작업의 PNG 해제')],
    ['cache','mcp','released / cleanup_failed',1],['mcp','pc','imageStatus',1]
  ]);
  draw('place',t('03   Image placement · 0.4.7','03   이미지 배치 · 0.4.7'),['pc','place','agy','figma','endpoint'],[
    ['pc','place','place(file, asset, …)'],
    ['place','agy',t('Reserve for verified target','등록 대상에 전송 예약')],
    ['agy','figma',t('[New] page inventory','[신규] 페이지 목록')],
    ['figma','agy',t('Ordered node IDs','노드 ID와 순서'),1],
    ['agy','figma',t('[Replace] use_figma + description','[교체] use_figma + description')],
    ['figma','agy',t('Eligible node and page','대상 노드와 페이지'),1],
    ['agy','figma','upload_assets'],
    ['figma','agy',t('Single-use endpoint','일회용 업로드 주소'),1],
    ['agy','place',t('Tool event and reservation','도구 이벤트와 예약 결과'),1],
    ['place','pc',t('[Rejected] before_post · toolCheck','[거부] before_post · toolCheck'),1],
    ['place','endpoint',t('[Checks pass] POST image once','[검증 통과] POST 이미지 1회')],
    ['endpoint','place',t('Receipt or receiptCheck','배치 응답 또는 receiptCheck'),1],
    ['place','agy',t('[Hash only] guarded read','[해시만 수신] 제한된 조회')],
    ['agy','figma','use_figma'],
    ['figma','agy',t('Page, node and hash','페이지, 노드와 해시'),1],
    ['agy','place','placementProof',1],
    ['place','agy',t('[Placed] Verify new node','[배치 확인] 노드 검수')],
    ['agy','figma','get_screenshot'],
    ['figma','agy','PNG',1],
    ['agy','place',t('Read evidence','조회 근거'),1],
    ['pc','place','stat(jobId)'],
    ['place','pc','uploadPhase + visualCheck',1]
  ]);
  draw('files',t('05   Managed files','05   파일 관리'),['pc','queue','files','journal','figma'],[
    ['pc','queue','create_file / register_file'],
    ['queue','pc','jobId',1],
    ['queue','files',t('Alias, policy and capacity','별칭·정책·용량')],
    ['files','figma','whoami'],
    ['figma','files','planKey + seat',1],
    ['files','journal','requestId'],
    ['journal','figma',t('New only · create_new_file','신규만 create_new_file')],
    ['figma','journal','file_key / outcome_unknown',1],
    ['journal','files',t('Known key only','확인된 키만 전달'),1],
    ['files','figma','get_metadata / use_figma'],
    ['figma','files',t('Access and editor','접근 권한과 편집기'),1],
    ['files','queue',t('Atomic registration','원자적 등록'),1],
    ['queue','pc','stat + files',1]
  ]);
  if(qa) draw('grade',qa.name,qa.roles,qa.events);
  else draw('grade',t('04   Offline QA','04   오프라인 판정'),['Export','Reader','Checks','Report'],[
    ['Export','Reader',t('One assignment as JSON','업무 한 건의 JSON')],
    ['Reader','Checks',t('Assignee and comments','담당자와 댓글')],
    ['Checks','Report',t('Evidence, conflicts, omissions','근거, 충돌, 누락')],
    ['Report','Reader',t('Local JSON result','로컬 JSON 결과'),1]
  ]);
}

export function project(data,lang,{brand='Paperclip Figma Bridge',qa,scope='bridge'}={}){
  const t=(en,ko)=>lang==='ko'?ko:en;
  const [latest,...earlier]=data.releases;
  if(data.releases.length!==designs.length||data.releases.some((r,i)=>r.id!==designs.at(-i-1)))throw Error('UML version list differs');
  const root={_type:'Project',_id:scope+'_'+lang,name:brand+'   /   '+latest.id+'   ·   '+lang.toUpperCase(),
    documentation:t('Start with the component diagram. Use the data flows for payload direction and the sequences for ordering.',
    '컴포넌트 그림에서 시작해 데이터 흐름도에서 입출력을, 시퀀스에서 실행 순서를 확인하세요.'),ownedElements:[]};
  const {model,items}=snapshot(root,latest,t,brand,true);
  model.name=t('01   System architecture','01   전체 구조')+' · '+latest.id;
  interfaces(root,items,t,data.tools);
  interactions(root,items,t,qa);
  root.ownedElements.push(dataflow({id:root._id+'_flows',ownerId:root._id,name:t('04   Data flow','04   데이터 흐름'),lang}));
  const past=own(root,'UMLModel','history',t('05   Earlier versions','05   이전 버전'),{
    documentation:t('Early designs may not correspond to public tags.','초기 설계 이력에 해당하는 공개 태그가 없을 수 있습니다.')});
  for(const r of earlier)snapshot(past,r,t,brand,false);
  return root;
}

// Deterministic, compact identifiers allow the same model to be regenerated
// without a project-wide diff. Preserve the parent and every cross-view link.
export function serialize(root){
  const ids=new Map(),refs=new Set(),encoded=new Set();
  const s=JSON.stringify(root,(k,v)=>{
    if(k!=='_id' && k!=='$ref')return v;
    if(typeof v!=='string'||!v)throw Error('Invalid reference');
    if(k==='_id'){
      if(ids.has(v))throw Error('Duplicate element '+v);
      ids.set(v,true);
    }else refs.add(v);
    const id=createHash('sha256').update(v).digest('base64').slice(0,19)+'=';
    if(k==='_id' && encoded.has(id))throw Error('Identifier collision');
    if(k==='_id')encoded.add(id);
    return id;
  });
  for(const ref of refs)if(!ids.has(ref))throw Error('Missing element '+ref);
  return s+'\n';
}
