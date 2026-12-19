// StarUML DFD extension model. A flow belongs to its source node.
// The diagram owns the views. All connectors use a single, axis-aligned segment.
export function dataflow({id,ownerId,name,lang}) {
  const t=(en,ko)=>lang==='ko'?ko:en;
  const ref=$ref=>({$ref});
  const item=(_type,_id,parent,props)=>({_type,_id,_parent:ref(parent),...props});
  const model=item('DFDDataFlowModel',id,ownerId,{name,ownedElements:[]});
  const font='Arial;14;0', ink='#263C51';
  function sheet(key,title) {
    const keyId=id+'-'+key;
    const diag=item('DFDDiagram',keyId,id,{name:title,ownedViews:[]});
    model.ownedElements.push(diag);
    const nodes=new Map();
    function node(code,kind,number,col,row,en,ko) {
      const label=t(en,ko), uid=keyId+'-'+code, vid=uid+'-v';
      const type='DFD'+kind;
      const proc=kind==='Process', store=kind==='DataStore';
      const data=item(type,uid,id,{name:label,...(number?{id:number}:{})});
      model.ownedElements.push(data);
      const width=204,height=proc?88:66,left=146+col*418,top=48+row*232+(proc?0:11);
      const subViews=[];
      const offset=store?48:9;
      subViews.push(item('LabelView',vid+'-n',vid,{
        font,left:left+offset,top:top+(proc?35:11),width:width-offset-9,height:32,
        text:label,wordWrap:true
      }));
      if(number)subViews.push(item('LabelView',vid+'-i',vid,{
        font,left:left+5,top:top+(store?10:5),width:store?32:width-10,height:16,text:number
      }));
      const view=item(type+'View',vid,keyId,{
        model:ref(uid),font,left,top,width,height,subViews,
        lineColor:ink,fillColor:proc?'#EDF6FF':store?'#F0F8F3':'#FFFFFF',
        nameLabel:ref(vid+'-n'),...(number?{idLabel:ref(vid+'-i')}:{})
      });
      diag.ownedViews.push(view);
      nodes.set(code,{data,view,x:left+width/2,y:top+height/2});
    }
    function flow(from,to,en,ko,lane=0) {
      const a=nodes.get(from),b=nodes.get(to);
      const label=t(en,ko),fid=keyId+'-'+from+'-to-'+to,vid=fid+'-v';
      const line=item('DFDDataFlow',fid,a.data._id,{
        name:label,source:ref(a.data._id),target:ref(b.data._id)
      });
      (a.data.ownedElements??=[]).push(line);
      const horizontal=a.y===b.y,dx=Math.sign(b.x-a.x),dy=Math.sign(b.y-a.y);
      if(dx && dy)throw Error('DFD flow requires aligned endpoints');
      const x1=a.x+dx*a.view.width/2+(horizontal?0:lane),y1=a.y+dy*a.view.height/2+(horizontal?lane:0);
      const x2=b.x-dx*b.view.width/2+(horizontal?0:lane),y2=b.y-dy*b.view.height/2+(horizontal?lane:0);
      const side=lane<0?-1:1;
      // StarUML polar offsets are relative to the direction of the edge.
      const alpha=horizontal?dx*(lane>0?-1:1)*Math.PI/2:dy*side*Math.PI/2;
      const width=horizontal?204:174,height=19,distance=horizontal?16:102;
      const left=(x1+x2-width)/2+(horizontal?0:side*distance);
      const top=(y1+y2-height)/2-(horizontal?(lane>0?-distance:distance):0);
      const sub=item('EdgeLabelView',vid+'-n',vid,{
        model:ref(fid),font:'Arial;13;0',left,top,width,height,alpha,distance,
        hostEdge:ref(vid),edgePosition:1,text:label,wordWrap:true
      });
      diag.ownedViews.push(item('DFDDataFlowView',vid,keyId,{
        model:ref(fid),subViews:[sub],font:'Arial;13;0',lineColor:ink,
        tail:ref(a.view._id),head:ref(b.view._id),lineStyle:2,
        points:x1+':'+y1+';'+x2+':'+y2,nameLabel:ref(sub._id)
      }));
    }
    return {node,flow};
  }
  {
    const {node,flow}=sheet('read',t('01 · Review and PNG access','01 · 화면 검수와 PNG 열람'));
    node('agent','ExternalEntity','',0,0,'Paperclip agent','Paperclip 에이전트');
    node('gate','Process','1.1',1,0,'Validate and schedule','요청 검증 및 작업 배정');
    node('cli','Process','1.2',2,0,'Run Antigravity CLI','Antigravity CLI 실행');
    node('figma','ExternalEntity','',3,0,'Figma MCP','Figma MCP');
    node('serve','Process','1.7',0,1,'Serve status and PNGs','상태와 PNG 제공');
    node('registry','DataStore','D1',1,1,'File registry','등록 파일 목록');
    node('spill','DataStore','D2',2,1,'Private CLI output','작업별 임시 응답');
    node('capture','Process','1.3',3,1,'Capture CLI responses','CLI 응답 수집');
    node('cache','DataStore','D3',0,2,'Job results and PNGs','작업 결과와 PNG 캐시');
    node('report','Process','1.6',1,2,'Assess read coverage','검수 범위 판정');
    node('recover','Process','1.5',2,2,'Verify scope and pixels','복구 범위와 픽셀 검증');
    node('parse','Process','1.4',3,2,'Parse tool events','도구 이벤트 분석');
    flow('agent','gate','review · file, node, sections','review · 파일, 노드, 영역');
    flow('registry','gate','Alias and file key','별칭과 파일 키');
    flow('gate','cli','Scoped read request','검증된 조회 요청');
    flow('cli','figma','Node and screenshot request','노드와 화면 조회 요청');
    flow('figma','capture','Metadata and PNG','메타데이터와 PNG');
    flow('capture','spill','Oversized response','대용량 응답');
    flow('capture','parse','CLI event stream','CLI 이벤트 기록');
    flow('spill','recover','Saved result','저장된 응답');
    flow('parse','recover','Inline data and references','인라인 응답과 참조');
    flow('recover','report','Layers and observations','레이어와 관찰 결과');
    flow('report','cache','Coverage and image nodes','검수 범위와 이미지 노드');
    flow('cache','serve','Report and cached PNG','보고서와 PNG',-30);
    flow('serve','cache','Release request','캐시 해제 요청',30);
    flow('agent','serve','stat · jobId, imageMode','stat · jobId, imageMode',-30);
    flow('serve','agent','Status and file path','상태와 임시 경로',30);
  }
  {
    const {node,flow}=sheet('place',t('02 · Registered image placement','02 · 등록 이미지 배치'));
    node('agent','ExternalEntity','',0,0,'Paperclip agent','Paperclip 에이전트');
    node('gate','Process','2.1',1,0,'Validate write access','쓰기 권한 검증');
    node('cli','Process','2.2',2,0,'Reserve and read back','예약과 독립 조회');
    node('figma','ExternalEntity','',3,0,'Figma MCP','Figma MCP');
    node('serve','Process','2.7',0,1,'Return job status','작업 상태 반환');
    node('registry','DataStore','D4',1,1,'Files and assets','등록 파일과 에셋');
    node('scope','Process','2.4',2,1,'Verify target and digest','대상과 해시 대조');
    node('event','Process','2.3',3,1,'Validate CLI event','CLI 이벤트 검증');
    node('jobs','DataStore','D5',0,2,'Placement results','배치 결과');
    node('report','Process','2.6',1,2,'Assess visual evidence','시각 검수 결과 판정');
    node('post','Process','2.5',2,2,'Transfer and verify receipt','전송과 응답 대조');
    node('upload','ExternalEntity','',3,2,'Figma upload service','Figma 업로드 서비스');
    flow('agent','gate','place · file, asset, target','place · 파일, 에셋, 대상');
    flow('registry','gate','Aliases and permissions','별칭과 권한');
    flow('gate','cli','Target + description','대상과 검사 설명');
    flow('cli','figma','use_figma / upload_assets','use_figma / upload_assets');
    flow('figma','event','Upload URL or node proof','일회용 주소 또는 노드 근거');
    flow('event','scope','Session and evidence','세션과 검증 근거');
    flow('registry','scope','Image bytes and digest','이미지와 해시');
    flow('scope','post','Verified URL and bytes','검증된 주소와 이미지');
    flow('post','upload','HTTPS POST · image','HTTPS POST · 이미지',-17);
    flow('upload','post','Hash and optional node ID','해시와 선택적 노드 ID',17);
    flow('post','report','Receipt or readback proof','배치 응답 또는 조회 근거');
    flow('report','jobs','uploadPhase · visualCheck','uploadPhase · visualCheck');
    flow('jobs','serve','Result and node ID','결과와 노드 ID');
    flow('serve','agent','Status / toolCheck','상태 / toolCheck');
  }
  {
    const {node,flow}=sheet('files',t('03 · File registration and recovery','03 · 파일 등록과 복구'));
    node('agent','ExternalEntity','',0,0,'Designer','디자이너');
    node('gate','Process','3.1',1,0,'Validate alias and policy','별칭·정책 확인');
    node('auth','Process','3.2',2,0,'Check plan and seat','플랜과 좌석 확인');
    node('remote','ExternalEntity','',3,0,'Official Figma MCP','공식 Figma MCP');
    node('list','DataStore','D6',0,1,'Files + backup','등록 목록·백업');
    node('save','Process','3.5',1,1,'Verify and register','검증 후 등록');
    node('journal','DataStore','D7',2,1,'SQLite requests','SQLite 요청 기록');
    node('send','Process','3.3',3,1,'Create at most once','최대 한 번 생성');
    flow('agent','gate','alias, requestId / URL','별칭, requestId / URL');
    flow('gate','auth','Approved destination','허용 대상');
    flow('auth','remote','whoami','whoami',-16);
    flow('remote','auth','planKey + seat','플랜 키와 좌석',16);
    flow('auth','journal','Approved request','허용 요청');
    flow('journal','send','New request only','신규 요청만',-16);
    flow('send','remote','create_new_file','create_new_file',-18);
    flow('remote','send','file_key + file_url','file_key + file_url',18);
    flow('send','journal','Receipt or unknown','결과 또는 미확정',16);
    flow('journal','save','Known key · no replay','확인된 키만 복구');
    flow('gate','save','Approved existing file','사전 승인 파일');
    flow('save','list','Atomic replacement','원자적 교체');
    flow('list','agent','files + stat','files + stat');
  }
  return model;
}
