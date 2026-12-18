// Native StarUML sequence views. A message's model links lifelines, but its
// visible arrow must link their UMLLinePartView children.
const ref = id => ({ $ref: id });
const element = (_type, _id, parent, fields={}) => ({ _type, _id, _parent:ref(parent), ...fields });
const font = 'Arial;14;0';
const view = (type,id,parent,fields) => element(type,id,parent,{font,parentStyle:false,...fields});
const box = (left,top,width,height) => ({left,top,width,height});
const labelWidth = text => 4 + Array.from(text).reduce((n,c) =>
  n + (c.charCodeAt(0)>255 ? 14 : /[MW@%]/.test(c) ? 13 : /[ijlt .,:]/.test(c) ? 5 : 9), 0);
const caption = (id,parent,text,x,y,bold=false) => view('LabelView',id,parent,{
  ...box(x,y,labelWidth(text),16), text,visible:!!text,font:bold?'Arial;14;1':font
});

function frame(id,name,width,height) {
  const key=id+'_frame';
  return view('UMLFrameView',key,id,{
    ...box(24,24,width,height), model:ref(id), lineColor:'#486071',
    subViews:[caption(key+'_name',key,name,58,30),caption(key+'_kind',key,'sd',30,30,true)],
    nameLabel:ref(key+'_name'),frameTypeLabel:ref(key+'_kind')
  });
}

function lifelineView(diagram,lane,width,bottom) {
  const {x,modelId,lineId,name}=lane;
  const parent=modelId+'_view', header=parent+'_header', model=ref(modelId);
  const left=x-width/2, top=70, h=44;
  const compartment=view('UMLNameCompartmentView',header,parent,{
    ...box(left,top,width,h), model,
    subViews:[
      caption(header+'_st',header,'',left,top),
      caption(header+'_name',header,': '+name,left+6,top+14,true),
      caption(header+'_ns',header,'',left,top),
      caption(header+'_prop',header,'',left,top)
    ],
    stereotypeLabel:ref(header+'_st'),nameLabel:ref(header+'_name'),
    namespaceLabel:ref(header+'_ns'),propertyLabel:ref(header+'_prop')
  });
  compartment.subViews[1].width=width-12;
  const line=view('UMLLinePartView',lineId,parent,{
    ...box(x,top+h,1,bottom-top-h),model,lineColor:'#64798B'
  });
  return view('UMLSeqLifelineView',parent,diagram,{
    ...box(left,top,width,bottom-top),model,showType:true,
    fillColor:'#F1F6FA',lineColor:'#314B60',fontColor:'#183347',
    subViews:[compartment,line],nameCompartment:ref(header),linePart:ref(lineId)
  });
}

function messageView(diagram,m,source,target,y,pitch) {
  const id=m._id+'_view',model=ref(m._id);
  const a=source.x,b=target.x,dir=Math.sign(b-a);
  // Center the caption in a lane gap even when an arrow spans an even
  // number of gaps. Store the corresponding polar offset for re-layout.
  const along=(Math.abs(b-a)/pitch)%2 ? 0 : -pitch/2;
  const center=(a+b)/2+dir*along;
  const edgeLabel=(suffix,text,dy)=>view('EdgeLabelView',id+suffix,id,{
    model,hostEdge:ref(id),edgePosition:1,visible:!!text,text,
    ...box(center-labelWidth(text)/2,y-dy-8,labelWidth(text),16),
    alpha:Math.atan2(dir*dy,along),distance:Math.hypot(along,dy)
  });
  const activation=view('UMLActivationView',id+'_act',id,{
    ...box(b-7,y,14,24),model,visible:false
  });
  return view('UMLSeqMessageView',id,diagram,{
    model,head:ref(target.lineId),tail:ref(source.lineId),points:a+':'+y+';'+b+':'+y,
    lineColor:m.messageSort==='reply'?'#526B7C':'#17384E',
    subViews:[edgeLabel('_name',m.name,15),edgeLabel('_st','',30),edgeLabel('_prop','',-15),activation],
    nameLabel:ref(id+'_name'),stereotypeLabel:ref(id+'_st'),propertyLabel:ref(id+'_prop'),
    activation:ref(activation._id)
  });
}

// Append the returned entries to ownerId's ownedElements. A participant's
// optional typeId binds its role to an existing classifier in the project.
export function sequence({id,ownerId,name,participants,messages}) {
  if(!id||!ownerId||!name||participants.length<2||!messages.length) throw Error('Incomplete sequence');
  const collaboration=element('UMLCollaboration',id+'_collab',ownerId,{name,ownedElements:[],attributes:[]});
  const interaction=element('UMLInteraction',id+'_interaction',collaboration._id,{
    name,ownedElements:[],messages:[],participants:[]
  });
  const diagram=element('UMLSequenceDiagram',id,interaction._id,{
    name,ownedViews:[],showSequenceNumber:false,showActivation:false
  });
  collaboration.ownedElements.push(interaction);
  interaction.ownedElements.push(diagram);
  const result=[collaboration],lanes=new Map();
  const width=Math.max(172,...participants.map(p=>2*Math.ceil((labelWidth(p.name)+40)/2)));
  const pitch=8*Math.ceil(Math.max(260,width+40,...messages.map(m=>labelWidth(m.label)+46))/8);
  const bottom=158+(messages.length-1)*54+50;
  const span=width+80+pitch*(participants.length-1);
  diagram.ownedViews.push(frame(id,name,Math.max(span,labelWidth(name)+70),bottom));
  participants.forEach(({key,name,typeId},i)=>{
    if(!key||!name||lanes.has(key)) throw Error('Invalid or duplicate lifeline');
    const prefix=id+'_p'+i;
    const type=typeId||prefix+'_type';
    if(!typeId) result.push(element('UMLClass',type,ownerId,{name}));
    const role=element('UMLAttribute',prefix+'_role',collaboration._id,{name:key,type:ref(type)});
    collaboration.attributes.push(role);
    const line=element('UMLLifeline',prefix,interaction._id,{represent:ref(role._id),isMultiInstance:false});
    interaction.participants.push(line);
    const lane={modelId:line._id,lineId:prefix+'_line',x:64+width/2+i*pitch,name};
    lanes.set(key,lane);
    diagram.ownedViews.push(lifelineView(id,lane,width,bottom));
  });
  messages.forEach(({from,to,label,reply=false,async=false},i)=>{
    const source=lanes.get(from),target=lanes.get(to);
    if(!source||!target||source===target||!label) throw Error('Invalid message '+(i+1)+' in '+id);
    const msg=element('UMLMessage',id+'_m'+i,interaction._id,{
      name:label,source:ref(source.modelId),target:ref(target.modelId),
      messageSort:reply?'reply':async?'asynchCall':'synchCall'
    });
    interaction.messages.push(msg);
    diagram.ownedViews.push(messageView(id,msg,source,target,158+i*54,pitch));
  });
  return result;
}
