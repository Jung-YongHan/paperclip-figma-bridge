import {test} from 'node:test';
import assert from 'node:assert/strict';
import {toolList} from './actions.mjs';
import {render,verify,version} from './scripts/architecture.mjs';
import {project,serialize} from './scripts/uml-project.mjs';

const sources=verify(), files=render();
function index(root) {
  const objects=new Map(), refs=new Set();
  function visit(o,parent) {
    if(!o||typeof o!=='object')return;
    if(Array.isArray(o)){for(const a of o)visit(a,parent);return}
    if(o.$ref){refs.add(o.$ref);return}
    assert.ok(o._type&&o._id);
    assert.ok(!objects.has(o._id),'unique model or view');
    if(parent)assert.equal(o._parent.$ref,parent._id);
    objects.set(o._id,o);
    for(const child of Object.values(o))visit(child,o);
  }
  visit(root);
  for(const id of refs)assert.ok(objects.has(id),'reference resolves '+id);
  return objects;
}
function review(lang){
  const root=JSON.parse(files['docs/architecture.'+lang+'.mdj']);
  const map=index(root);
  const get=v=>map.get(v.$ref);
  const all=[...map.values()], of=type=>all.filter(m=>m._type===type);
  const dg=of('UMLComponentDiagram');
  assert.equal(dg.length,sources[lang].releases.length);
  assert.equal(all.filter(d=>d.defaultDiagram).length,1);
  assert.ok(dg[0].defaultDiagram&&dg[0].name.endsWith(version));
  assert.equal(of('UMLSequenceDiagram').length,4);
  assert.equal(of('DFDDiagram').length,2);
  assert.equal(of('UMLInterface').length,4);
  assert.equal(of('UMLInterfaceRealization').length,4);
  const operations=of('UMLOperation');
  assert.equal(operations.length,toolList(true).length);
  for(const tool of toolList(true)){
    const op=operations.find(a=>a.name===tool.name);
    assert.ok(op.documentation.length>20);
    assert.equal(op.parameters.filter(p=>p.direction==='return').length,1);
    assert.deepEqual(op.parameters.filter(p=>p.direction==='in').map(p=>p.name),Object.keys(tool.inputSchema.properties));
  }
  for(const edge of all.filter(v=>v.head&&v.tail)){
    const m=get(edge.model);
    const target=end=>end._type==='UMLLinePartView'?get(end._parent):end;
    assert.equal(target(get(edge.tail)).model.$ref,m.source.$ref);
    assert.equal(target(get(edge.head)).model.$ref,m.target.$ref);
    assert.match(edge.points,/^\d+(\.\d+)?:\d+(\.\d+)?(;\d+(\.\d+)?:\d+(\.\d+)?)+$/);
  }
  for(const d of dg){
    const nodes=d.ownedViews.filter(v=>v._type==='UMLComponentView');
    for(const [i,n] of nodes.entries()){
      for(const a of nodes.slice(i+1))assert.ok(n.left+n.width<=a.left||a.left+a.width<=n.left||
        n.top+n.height<=a.top||a.top+a.height<=n.top,'component overlap');
      if(n.containerView)assert.ok(get(n.containerView).containedViews.some(v=>get(v)===n));
    }
    assert.equal(d.ownedViews.some(v=>v._type==='UMLDependencyView'&&get(v.model).name==='HTTPS POST'),
      !['0.2.0','0.3.0','0.3.1','0.4.0','0.4.1','0.4.2','0.4.3','0.4.4','0.4.5'].includes(d.name.split(' ').at(-1)));
  }
  return all.map(o=>[o._type, map.get(o._parent?.$ref)?._type, o.messageSort]);
}
test('bilingual editable StarUML views have matching native elements and consistent edge ownership',()=>{
  assert.deepEqual(review('ko'),review('en'));
});
test('StarUML export rejects unresolved or duplicate IDs and unreviewed releases',()=>{
  assert.throws(()=>serialize({_id:'model',foo:{$ref:'missing'}}),/Missing element/);
  assert.throws(()=>serialize({_id:'model',foo:{_id:'model'}}),/Duplicate/);
  assert.throws(()=>project({...sources.ko,releases:sources.ko.releases.slice(1)},'ko'),/UML version/);
});
