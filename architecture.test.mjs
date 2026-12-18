import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { diagram } from './scripts/diagram.mjs';
import { verify, guides, version, render, generate } from './scripts/architecture.mjs';

test('both guides, snapshots and offline comparison match the current release',()=>{
  const {en,ko}=verify();
  assert.equal(en.releases[0].id,version);
  assert.equal(en.tools.length,ko.tools.length);
  assert.equal(generate(),en.releases.length*2+5);
});
test('rejects an undocumented version, missing evidence, divergent diagrams or inaccurate tool input',()=>{
  assert.throws(()=>verify(guides,'999.0.0'),/current version/);
  assert.throws(()=>diagram('999.0.0'),/Review/);
  assert.throws(()=>verify({...guides,ko:guides.ko.replace('- **검증**','- ')}),/검증/);
  assert.throws(()=>verify({...guides,en:guides.en.replace('B->>A:', 'A->>B:')}),/routes/);
  assert.throws(()=>verify({...guides,en:guides.en.replace('or '+String.fromCharCode(96)+'imageMode'+String.fromCharCode(96),'')}),/stat/);
});
test('historical capabilities remain scoped to their releases',()=>{
  assert.doesNotMatch(diagram('0.3.1'),/includeImages|Figma REST API/);
  assert.match(diagram('0.4.0'),/Figma REST API/);
  assert.doesNotMatch(diagram('0.4.1'),/Figma REST API/);
  assert.doesNotMatch(diagram('0.4.4'),/read_file/);
  assert.match(diagram('0.4.5'),/read_file/);
  assert.doesNotMatch(diagram('0.4.5'),/post_unconfirmed/);
  assert.match(diagram('0.4.6'),/post_unconfirmed/);
});
test('offline viewer switches languages, versions, previous state, size and I/O rows without network access',()=>{
  const html=render()['docs/bridge-architecture.html'];
  assert.doesNotMatch(html,/<script[^>]+src=|<iframe|<link |fetch\(/i);
  const node=()=>({
    children:[],classList:{toggle(){}}, setAttribute(k,v){this[k]=v},
    replaceChildren(){this.children=[]},appendChild(c){this.children.push(c)}
  });
  const nodes=Object.fromEntries([...html.matchAll(/ id="([\w-]+)"/g)].map(m=>[m[1],node()]));
  const document={documentElement:{}, getElementById:id=>nodes[id],createElement:node};
  runInNewContext(html.split('<script>')[1].split('</script>')[0],{document,navigator:{language:'ko-KR'}},{timeout:3000});
  const list=verify().en.releases;
  for(const lang of ['ko','en']){
    nodes[lang].onclick();
    assert.equal(document.documentElement.lang,lang);
    for(const [n,r] of list.entries()){
      nodes.version.onchange({target:{selectedIndex:n}});
      assert.equal(nodes.map.innerHTML,diagram(r.id,lang));
      assert.equal(nodes.before.disabled,n===list.length-1);
      if(!nodes.before.disabled){
        nodes.before.onclick();
        assert.equal(nodes.map.innerHTML,diagram(list[n+1].id,lang,false));
        nodes.after.onclick();
        assert.equal(nodes.map.innerHTML,diagram(r.id,lang));
      }
    }
  }
  nodes.zoom.onclick();
  assert.equal(nodes.zoom['aria-pressed'],'true');
  assert.equal(nodes.rows.children.length,verify().en.tools.length);
  assert.equal(nodes.changes.children.length,4);
});
