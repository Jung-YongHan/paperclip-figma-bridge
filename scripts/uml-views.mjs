// Native StarUML elements and views. Model ownership and canvas containment
// are distinct. Every view below refers back to a model, except annotations.
export const ref = $ref=>({$ref});
export function obj(_type,_id,parent,fields={}) {
  return {_type,_id,_parent:ref(parent),...fields};
}
export function own(parent,type,key,name,fields={}) {
  const item=obj(type,parent._id+'_'+key,parent._id,{name,...fields});
  (parent.ownedElements??=[]).push(item);
  return item;
}
export const ink='#183247', line='#445D71';
const palette={
  base:['#FFFFFF',line],new:['#DDF5EB','#00745E'],changed:['#E5EDFF','#325AB2'],
  limit:['#FFF2DC','#A95B16'],group:['#F6F8FB','#718497']
};
const font='Arial;14;0';
const box=(left,top,width,height)=>({left,top,width,height});
const style={font,fontColor:ink,lineColor:line,parentStyle:false};
export function textView(d,id,rect,text,note=false,size=15,color=ink){
  d.ownedViews.push(obj(note?'UMLNoteView':'UMLTextView',d._id+'_'+id,d._id,{
    ...style,...rect,text,font:'Arial;'+size+';'+(size>17?1:0),fontColor:color,
    fillColor:note?'#FFF9E9':'#FFFFFF',lineColor:'#AD9155',horzAlign:0,wordWrap:true
  }));
}
export function classifier(d,m,x,y,w,h,state='base',group=null){
  const id=m._id+'_'+d._id+'_v',model=ref(m._id);
  const pack=m._type==='UMLPackage', isInterface=m._type==='UMLInterface';
  const [fillColor,lineColor]=palette[state];
  const v=obj(m._type+'View',id,d._id,{...style,...box(x,y,w,h),model,
    lineColor,fillColor,containerChangeable:true,subViews:[]});
  if(group){
    v.containerView=ref(group.v._id);
    (group.v.containedViews??=[]).push(ref(id));
  }
  if(!pack) Object.assign(v,{stereotypeDisplay:isInterface?'label':'decoration-label',
    suppressOperations:!isInterface,suppressAttributes:true,showVisibility:false});
  const nameId=id+'_name';
  const comp=obj('UMLNameCompartmentView',nameId,id,{model,font,parentStyle:true,
    ...box(x,y,pack||isInterface?w:w-24,40),subViews:[]});
  const st=isInterface?'interface':m.stereotype;
  for(const [i,key] of ['stereotypeLabel','nameLabel','namespaceLabel','propertyLabel'].entries()){
    const labelId=nameId+'_'+i;
    const text=[st?'«'+st+'»':'',m.name,'',''][i];
    const row=obj('LabelView',labelId,nameId,{font:i===1?'Arial;14;1':font,parentStyle:true,
      ...box(x+5,y+5+(i===1&&st?18:0),comp.width-10,16),visible:!!text,text});
    comp.subViews.push(row);comp[key]=ref(labelId);
  }
  v.subViews.push(comp);v.nameCompartment=ref(nameId);
  if(!pack) for (const type of ['Attribute','Operation','Reception','TemplateParameter']){
    const key=type[0].toLowerCase()+type.slice(1)+'Compartment';
    const childId=id+'_'+key, visible=!!(type==='Operation' && m.operations?.length);
    const child=obj('UML'+type+'CompartmentView',childId,id,{model,font,parentStyle:true,
      ...box(x,y+40,w,visible?h-40:10),visible});
    if(visible)child.subViews=m.operations.map((op,i)=>obj('UMLOperationView',childId+'_'+i,childId,{
      model:ref(op._id),font,...box(x+6,y+47+19*i,w-12,16),horizontalAlignment:0,
      text:op.name+'('+op.parameters.filter(p=>p.direction!=='return').map(p=>p.name).join(', ')+')'
    }));
    v.subViews.push(child);v[key]=ref(childId);
  }
  d.ownedViews.push(v);return {m,v};
}
export function dependency(d,a,b,name='',state='base',kind='UMLDependency',route=null) {
  const key='to_'+b.m._id;
  const m=own(a.m,kind,key,name,{source:ref(a.m._id),target:ref(b.m._id)});
  const id=m._id+'_v',model=ref(m._id),col=palette[state][1];
  const middle=o=>[o.left+o.width/2,o.top+o.height/2];
  const ends=(from,to)=>{
    const [x,y]=middle(from),[u,v]=middle(to);
    const f=Math.max(Math.abs(u-x)/(from.width/2),Math.abs(v-y)/(from.height/2));
    return [Math.round(x+(u-x)/f),Math.round(y+(v-y)/f)];
  };
  const points=route||[ends(a.v,b.v),ends(b.v,a.v)];
  const [[x,y],[r,s]]=points;
  const vertical=x===r;
  const edge=obj(kind+'View',id,d._id,{...style,model,subViews:[],lineColor:col,
    tail:ref(a.v._id),head:ref(b.v._id),points:points.map(p=>p.join(':')).join(';'),
    showVisibility:false});
  for(const [i,key] of ['nameLabel','stereotypeLabel','propertyLabel'].entries()){
    const label=id+'_'+i,visible=!!name&&i===0;
    const width=Math.max(6,Array.from(name).reduce((n,c)=>n+(c.codePointAt(0)>255?14:8),6));
    const offset=vertical?width/2+10:16;
    edge.subViews.push(obj('EdgeLabelView',label,id,{...style,model,hostEdge:ref(id),visible,
      font:'Arial;13;0',fontColor:col,edgePosition:1,text:i===0?name:'',
      ...box((x+r)/2-width/2+(vertical?offset:0),(y+s)/2-(vertical?0:offset)-7,width,14),
      alpha:Math.PI/2*(vertical?Math.sign(s-y):Math.sign(r-x)),distance:offset}));
    edge[key]=ref(label);
  }
  d.ownedViews.push(edge);return m;
}
export function board(parent,key,name,first=false,type='UMLComponentDiagram') {
  return own(parent,type,key,name,{ownedViews:[],defaultDiagram:first});
}
export function title(d,label,sub){
  textView(d,'title',box(38,23,1450,38),label,false,23);
  textView(d,'subtitle',box(38,61,1450,26),sub,false,14,'#466076');
}
