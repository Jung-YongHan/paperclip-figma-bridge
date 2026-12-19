// Pure renderer shared by GitHub SVGs and the offline viewer.
// The explicit release list prevents a new release from inheriting an
// unreviewed snapshot. A documentation-only bump can reuse its predecessor.
export function diagram(version, lang='en', highlight=true) {
  const versions=['0.2.0','0.3.0','0.3.1','0.4.0','0.4.1','0.4.2','0.4.3','0.4.4','0.4.5','0.4.6','0.4.7','0.5.0'];
  const i=versions.indexOf(version);
  if(i<0)throw Error('Review the architecture snapshot for '+version);
  const t=(en,ko)=>lang==='ko'?ko:en;
  const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const xs=[26,315,604,893,1182], w=250, h=106, ink='#152f41', dim='#415c70',
    neutral='#557487', fresh='#007668', edit='#3b55bd', warn='#a34a2c';
  const q=i>=1, sections=i>=3, spill=i>=4, viewer=i>=7, preview=i>=8, send=i>=9;
  const height=i>=11?1280:send?1052:922;
  const out=[];
  function text(x,y,s,size=15,fill=dim,bold=400,a='middle'){
    out.push(`<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${bold}" text-anchor="${a}">${esc(s)}</text>`);
  }
  function rect(x,y,width,height,color,stroke='none',radius=10){
    out.push(`<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${color}" stroke="${stroke}" />`);
  }
  function arrow(d,type=0){
    const c=[neutral,fresh,edit,warn][type];
    out.push(`<path d="${d}" fill="none" stroke="${c}" stroke-width="${type?2.8:2}"${type===3?' stroke-dasharray="6 4"':''} marker-end="url(#tip${type})"/>`);
  }
  function across(y,from,to,type=0){
    const right=from<to;
    arrow('M'+(xs[from]+(right?w:0))+' '+y+'H'+(xs[to]+(right?0:w)),type);
  }
  function tile(j,y,title,rows,k=0){
    const x=xs[j], c=[neutral,fresh,edit,warn][k];
    rect(x,y,w,h,['#ffffff','#e1f6f0','#ebf0ff','#fff1e9'][k],k?c:'#cad8df',9);
    if(k)rect(x+2,y+10,4,86,c,'none',2);
    text(x+15,y+26,title,17,k?c:ink,700,'start');
    rows.forEach((r,b)=>text(x+15,y+50+b*20,r,14.5,dim,400,'start'));
  }
  const state=(first,updates=[])=>!highlight?0:i===first?1:updates.includes(i)?2:0;
  const title=t('System architecture','전체 아키텍처')+'   /   v'+version;
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1458 ${height}" width="1458" height="${height}" role="img" aria-labelledby="title desc" font-family="Inter, Apple SD Gothic Neo, Noto Sans CJK KR, Arial, sans-serif"><title id="title">${title}</title><desc id="desc">${t('Requests go from Paperclip through the local bridge and the authenticated CLI to Figma. Follow the return arrows for data and results.','Paperclip에서 로컬 브리지와 인증된 CLI를 거쳐 Figma로 요청합니다. 반대 방향의 화살표는 데이터와 작업 결과의 반환 경로입니다.')}</desc><defs>`);
  [neutral,fresh,edit,warn].forEach((c,n)=>out.push(`<marker id="tip${n}" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0L10 5L0 10Z" fill="${c}"/></marker>`));
  out.push('</defs>');
  rect(0,0,1458,height,'#ffffff','none',0);
  text(22,31,title,21,ink,700,'start');
  text(22,56,t('Request →   ·   Result ←   ·   Full configuration with draft tools enabled','요청 →   ·   결과 ←   ·   초안 편집 도구를 활성화한 전체 구성'),14,dim,400,'start');
  const legends=highlight?[t('Unchanged','유지'),t('Added','추가'),t('Changed','수정'),t('Constraint','제약')]:[];
  legends.forEach((s,j)=>{const x=905+136*j;rect(x,24,12,12,[neutral,fresh,edit,warn][j],'none',3);text(x+18,36,s,14,dim,500,'start')});
  const containers=[
    [12,278,'Paperclip',t('UX and UI agents','UX·UI 에이전트')],
    [301,567,'Bridge',t('Local MCP server  ·  file access and scheduling','로컬 MCP 서버  ·  파일 접근과 실행 순서 관리')],
    [879,278,'Antigravity',t('Authenticated CLI','인증된 CLI')],
    [1168,278,'Figma',t('MCP and design file','MCP와 디자인 파일')]];
  for(const [j,[x,b,name,role]] of containers.entries()){
    rect(x,77,b,466,j===1?'#e8f0f4':'#f2f5f7');
    text(x+b/2,105,name,19,ink,700);
    text(x+b/2,127,role,14);
  }
  const y=144;
  tile(0,y,t('01   Tool request','01   도구 요청'),['tools/call  ·  '+(i>=11?'21':sections?'18':'17')+t(' tools','개 도구'),t('File alias, node ID, brief','파일 별칭, 노드 ID, 요구사항'),t('Asset alias for placement','이미지 배치 시 에셋 별칭')],state(0,[3]));
  tile(1,y,t('Input checks','입력 검증'),['127.0.0.1  ·  /mcp',t('Bridge token and schema','브리지 토큰과 입력 형식'),t('draftMode + writable','편집 모드와 쓰기 권한')],state(0));
  tile(2,y,q?t('Job queue','작업 대기열'):t('Single job','단일 작업'),q?[t('Defaults  2 active / 16 waiting','기본 실행 2건 / 대기 16건'),t('Exclusive writes per file','쓰는 동안 같은 파일은 대기'),i>=2?t('Both limits configurable','두 한도 모두 설정 가능'):t('CLI concurrency 1–4','CLI 동시 실행 1~4건')]:[t('One active job at a time','한 번에 한 작업만 실행'),t('Busy rejects new jobs','실행 중 새 요청 거절'),'jobId'],q?state(1,[2]):3);
  tile(3,y,t('Scoped command','작업별 명령'),['agy --sandbox',t('Registered file + arguments','등록 파일과 실행 인수'),t('Existing Figma sign-in','기존 Figma 인증 사용')],state(0));
  tile(4,y,t('Read or edit','조회 또는 편집'),['get_metadata · whoami','get_screenshot · use_figma','get_design_context'],state(0,[3]));
  for(let j=0;j<4;j++)across(y+53,j,j+1,j===1?state(1,[2]):0);
  arrow('M1307 250V285');
  const z=285;
  tile(4,z,t('Tool result','도구 응답'),[t('Layers, properties, PNG','레이어, 속성, PNG'),t('Node IDs and file links','노드 ID와 파일 링크'),t('Permission or size errors','권한 오류 또는 크기 제한')]);
  tile(3,z,t('Execution output','실행 결과'),[spill?'JSON / stream-json':'JSON',spill?t('Tool events + temp files','도구 이벤트와 임시 응답'):t('Inline report','인라인 결과 보고'),t('Scoped working directory','작업 전용 폴더')],state(0,[4]));
  tile(2,z,t('Evidence checks','근거 확인'),[sections?t('Whole frame and sections','전체 화면과 하위 영역'):t('Check returned IDs','반환된 ID 대조'),spill?t('Validate event and path','호출과 경로 검증'):t('Read inline evidence','인라인 응답 확인'),i>=6?t('Decode metadata + PNG','구조 정보와 PNG 해석'):i===5?t('Decode layer metadata','레이어 구조 복구'):t('Assess available data','확인 가능한 범위 판정')],state(0,[3,4,5,6]));
  tile(1,z,t('Job state','작업 상태'),[q?'queued → running':'running','reported_completed'+(sections?' / partial':''),t('Failure or uncertain write','실패 또는 쓰기 결과 불명')],state(0,[1,3]));
  tile(0,z,t('02   Poll and review','02   진행 조회와 검토'),['stat(jobId)  ·  ≥ 5s',t('Status, IDs, observations','상태, ID, 관찰 결과'),q?t('Hold uncertain writes','불명확한 쓰기 보류'):t('Inspect before any retry','다시 쓰기 전 반영 확인')],state(0,[3]));
  for(let j=4;j>1;j--)across(z+53,j,j-1,j===3?state(0,[4,5,6]):0);
  across(z+30,0,1);across(z+72,1,0);
  arrow('M640 250V267H512V285');text(547,262,'jobId',13,dim,500,'start');
  const a=426;
  tile(0,a,t('Local requests','로컬 조회'),[sections?'ping · files · assets · jobs':'ping · files · assets',preview?'stat · inline / file / release':sections?'stat  ·  includeImages':'stat  ·  jobId',preview?t('read_file on this host','같은 컴퓨터에서 직접 열람'):t('Client reads the result','작업별 결과 확인')],state(0,[3,8]));
  tile(1,a,t('Local stores','로컬 저장소'),[t('File and asset registries','파일과 에셋 등록 정보'),i>=11?t('SQLite creation journal','SQLite 생성 기록'):t('Job history in memory','메모리 내 작업 이력'),sections?t('Active and queued jobs','실행 목록과 대기 순번'):t('Current job state','현재 작업 상태')],state(0,[1,3]));
  across(a+40,0,1);across(a+70,1,0);
  tile(2,a,preview?t('Temporary PNG','검수용 임시 PNG'):sections?t('Image cache','검수 이미지 캐시'):t('Inline data','인라인 응답'),preview?[t('Target and reference only','대상과 비교 기준만 제공'),t('Valid for up to 5 minutes','최대 5분 보관'),t('release clears the preview','release로 즉시 해제')]:sections?[t('Cached review images','검수 이미지 보관'),t('MCP image blocks','MCP 이미지 블록'),t('Client display may vary','클라이언트 표시 방식에 의존')]:[t('Use tool evidence','도구가 반환한 근거'),t('No section recovery','영역 분할 복구 미지원'),t('Large images may be lost','큰 이미지 누락 가능')],preview?state(8):sections?state(3):3);
  if(sections){across(a+52,2,1,state(3,[8]));arrow('M729 391V426')}
  tile(3,a,viewer?t('Viewer verification','뷰어 열람 확인'):spill?t('Viewer attempt','뷰어 열람 시도'):t('CLI observations','CLI 관찰'),viewer?[t('Check digits if supported','지원 시 확인 숫자 추가'),t('Inspect pixels in viewer','뷰어로 픽셀 직접 확인'),t('Return observations','관찰 내용과 숫자 반환')]:spill?[t('Decode eligible files','검증된 응답 해석'),t('Opening still needs proof','열람 근거는 별도 확인'),t('Missing views stay partial','미확인 범위는 부분 판정')]:[t('Available tool output','사용 가능한 도구 응답'),t('No scoped file recovery','작업별 파일 복구 미지원'),t('Report observed scope','본 범위만 보고')],spill?state(4,[7]):0);
  if(spill){
    arrow('M810 391V414H920V426',state(4,[7]));
    arrow('M957 426V402H835V391',state(4,[7]));
  }
  else arrow('M1018 426V391');
  tile(4,a,t('Design state','디자인 상태'),[t('Editable frames and fills','프레임과 이미지 채움'),t('Variables and components','변수와 컴포넌트'),t('Links and interactions','프로토타입과 상호작용')]);
  arrow('M1262 391V426');arrow('M1352 426V391');
  text(22,581,t('03   Image placement','03   이미지 배치'),19,ink,700,'start');
  text(1435,581,i>=11?t('The bridge submits the approved image directly','브리지가 검증한 이미지를 직접 전송'):send?t('Only the image POST goes directly from the bridge to Figma','이미지 본문 전송만 Bridge에서 Figma로 직접 연결'):t('The CLI is responsible for the upload','CLI에 이미지 업로드를 위임'),15,send?fresh:dim,600,'end');
  const b=600;
  tile(0,b,'place',[t('File + registered asset','파일과 등록 이미지'),t('Optional target node','교체할 때 대상 노드 지정'),'nodeId + replaceFill']);
  tile(1,b,t('Registered image','등록 이미지'),[t('Local copy and digest','로컬 등록 사본과 해시'),t('No path from the agent','에이전트 경로 입력 금지'),t('Check file access','파일 쓰기 권한 확인')]);
  tile(2,b,send?t('Scope and integrity','대상과 무결성 검증'):t('Staged file','임시 파일 전달'),i>=10?[t('Check tool and target','도구와 대상 대조'),t('Verify endpoint + digest','전송 주소와 해시 검증'),t('Block file reads','파일 읽기 차단')]:send?[t('Check session and target','실행 세션과 대상 대조'),t('Validate upload endpoint','업로드 주소 검증'),t('Recheck image digest','이미지 해시 재확인')]:[t('Copy to job directory','작업 폴더에 임시 복사'),t('Pass the local path','CLI에 파일 위치 전달'),t('Delegate the upload','업로드 수행 요청')],send?state(9,[10]):0);
  tile(3,b,send?t('Reserve only','업로드 주소 요청'):t('Attempt upload','업로드 시도'),i>=10?[t('Optional eager loading','선택적 스키마 사전 로딩'),'use_figma + description','upload_assets × 1']:send?[t('Inspect fill if requested','교체 시 빈 사각형 확인'),t('Call upload_assets once','upload_assets 한 번 호출'),t('Return the tool event','확인된 도구 응답 반환')]:['upload_assets',t('Use the staged copy','임시 사본 사용'),t('No bridge POST step','Bridge 전송 단계 없음')],send?state(-1,[9,10]):3);
  tile(4,b,'Figma MCP',['upload_assets',t('Reservation for this target','등록 대상에 대한 전송 예약'),t('Single-use URL','일회용 업로드 주소')]);
  for(let j=0;j<4;j++)across(b+36,j,j+1);
  across(b+72,4,3);if(send)across(b+72,3,2,state(9));
  if(send){
    arrow('M729 706V757H1307V706',state(9));
    arrow('M1344 706V805H690V706',state(9));
    text(1018,746,t('HTTPS POST  ·  Registered image bytes once','HTTPS POST  ·  등록 이미지 본문 한 번 전송'),16,fresh,700);
    text(1018,794,i>=10?t('Node + hash from receipt or verified readback','응답 또는 독립 조회로 노드와 해시 대조'):t('Private receipt  ·  Node ID + image hash','내부 검증용 응답  ·  노드 ID와 이미지 해시'),15,fresh,650);
    tile(0,737,t('Placement status','배치 결과'),[i>=10?'before_post · toolCheck':'before_post',i>=10?'post_unconfirmed · receiptCheck':'post_unconfirmed','placed + visualCheck'],state(9,[10]));
    tile(1,737,t('Follow-up','후속 확인'),[i>=10?'placementProof':t('Check receipt and node','응답과 노드 대조'),t('Review via CLI if placed','배치 시 CLI로 별도 검수'),t('Never retry an unclear write','결과 불명 시 재전송 금지')],state(9,[10]));
    arrow('M639 706V805H565',state(9));across(805,1,0,state(9));
    text(729,870,t('04   Independent offline QA    /    No Figma connection or automatic dispatch','04   별도 오프라인 판정    /    Figma 호출과 자동 재배정 없음'),16,ink,700);
    const fields=[t('Exported comments','내보낸 댓글'),t('Assignment check','업무와 작성자 대조'),t('Earlier evidence','기존 근거 유지'),t('Conflicts and gaps','충돌과 누락 판정'),t('Local JSON report','로컬 JSON 보고서')];
    fields.forEach((f,j)=>{const tone=i===9?fresh:neutral;rect(xs[j],889,w,54,i===9?'#e1f6f0':'#f4f7fa',tone);text(xs[j]+w/2,922,f,16,tone,650);if(j)across(916,j-1,j,i===9?1:0)});
    text(729,978,t('Mock tests cover transfer logic. Check the real placement and pixels separately.','모의 시험으로 전송 로직을 확인했습니다. 실제 배치와 이미지 열람은 별도 검증이 필요합니다.'),16,dim);
  }else{
    text(729,747,t('The bridge did not submit the bytes. A reservation alone could leave the result uncertain.','Bridge가 직접 파일을 보내지 않았습니다. 업로드 주소가 발급돼도 실제 전송 여부가 불명확할 수 있었습니다.'),16,warn,650);
    if(i===3){
      rect(315,780,w,65,'#e1f6f0',fresh); rect(1182,780,w,65,'#e1f6f0',fresh);
      text(440,818,t('Bridge · optional read','Bridge · 선택형 조회'),16,ink,600);
      text(1307,818,'Figma REST API',16,ink,600);
      arrow('M565 807H1182',state(3));arrow('M1182 823H565',state(3));
      text(874,797,t('Independent request with a separate token','독립 조회 요청 · 별도 토큰 사용'),15,fresh,650);
      text(874,845,t('Metadata and image data','메타데이터와 이미지'),15,dim);
    }else text(729,807,i===4?t('Removed the optional REST reader. Recovery uses the current CLI session.','선택형 REST 조회를 제거하고 현재 CLI 세션의 응답만 복구합니다.'):t('Image transfer and screenshot inspection are separate operations.','이미지 배치와 검수용 스크린샷 열람은 별도 작업입니다.'),16,dim);
  }
  if(i>=11){
    const k=state(11),y=1054;
    text(729,1029,t('05   Managed files    /    Official MCP with the existing Antigravity OAuth session','05   파일 관리    /    기존 Antigravity OAuth 인증으로 공식 MCP 직접 호출'),17,ink,700);
    tile(0,y,t('Designer','디자이너'),['create_file · requestId','register_file / reg_file · URL',t('files · bridge scope','files · 브리지 등록 목록')],k);
    tile(1,y,t('Policy and queue','정책과 대기열'),['alias · editor · limit',t('Approved key or history','승인 키 또는 생성 이력'),t('Plan + default project','플랜과 기본 프로젝트')],k);
    tile(2,y,t('Request journal','요청 기록'),['SQLite · requestId',t('Reserve before send','발송 전 예약'),t('Save key before register','등록 전 키 저장')],k);
    tile(3,y,t('Fixed MCP calls','고정 MCP 호출'),['whoami · planKey',t('create_new_file once','create_new_file 1회'),'get_metadata / use_figma'],k);
    tile(4,y,t('Figma response','Figma 응답'),['file_key + file_url',t('Editor and access','편집기 및 접근 확인'),t('Design · FigJam · Slides','Design · FigJam · Slides')],k);
    for(let j=0;j<4;j++){across(y+35,j,j+1,k);across(y+77,j+1,j,k);}
    text(729,1193,t('Confirmed key → register only → atomic local.files.json + backup → files / stat → peek','키 확인 → 등록만 복구 → local.files.json 원자적 교체와 백업 → files / stat → peek'),16,fresh,700);
    text(729,1223,t('Missing reply → outcome_unknown → block duplicate request and alias across restarts','응답 유실 → outcome_unknown → 재시작해도 동일 요청과 별칭의 중복 생성 차단'),15,warn,650);
  }
  text(729,height-28,t('Arrows show the direction of data flow. Each snapshot includes the capabilities available at that point.','각 버전에서 사용할 수 있었던 기능을 표시했습니다. 화살표는 데이터가 이동하는 방향입니다.'),14,dim);
  out.push('</svg>');
  return out.join('\n');
}
