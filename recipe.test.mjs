import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRecipe } from './recipe.mjs';

// Only execute our own generated recipes with test data and a mock Plugin API.
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const run = (figma, name, args) => new AsyncFunction('figma', makeRecipe(name, args))(figma);

test('unknown operation cannot select an arbitrary function, FigJam cannot be edited', async () => {
  assert.throws(() => makeRecipe('constructor', {}), /Unknown/);
  for (const action of ['proto', 'tokens', 'flow']) {
    await assert.rejects(run({ editorType: 'figjam' }, action, {}), /Figma Design/);
  }
});

function prototypeFile() {
  const page = { type: 'PAGE', id: '0:1' }, calls = [];
  const nodes = new Map(['1:1', '1:2', '1:3'].map(id => [id, {
    id, type: 'FRAME', parent: page, reactions: [],
    async setReactionsAsync(next) {
      assert.ok(next.every(r => r.trigger && r.actions.length));
      this.reactions = Object.freeze(next);
      calls.push(id);
    }
  }]));
  return { editorType: 'figma', calls, nodes, getNodeByIdAsync: async id => nodes.get(id) };
}
const click = { from: '1:1', to: '1:2', trigger: 'click', transition: 'smart' };
const hover = { from: '1:1', to: '1:3', trigger: 'hover', transition: 'dissolve' };
test('prototype combines links per source, keeping existing interactions', async () => {
  const file = prototypeFile();
  const previous = { trigger: { type: 'ON_PRESS' }, actions: [{ type: 'BACK' }] };
  const source = file.nodes.get('1:1');
  source.reactions = Object.freeze([previous]);
  const links = [click, hover, { ...click, from: '1:3', transition: 'instant' }];
  const result = await run(file, 'proto', { links });
  assert.deepEqual(result, { sourceIds: ['1:1','1:3'], addedLinks: 3 });
  assert.deepEqual(file.calls, ['1:1', '1:3']);
  const [old, onClick, onHover] = source.reactions;
  assert.deepEqual(old, previous);
  assert.equal(onClick.trigger.type, 'ON_CLICK');
  assert.equal(onClick.actions[0].destinationId, '1:2');
  assert.equal(onClick.actions[0].transition.type, 'SMART_ANIMATE');
  assert.equal(onHover.trigger.type, 'ON_HOVER');
  assert.equal(onHover.actions[0].transition.type, 'DISSOLVE');
  assert.equal(file.nodes.get('1:3').reactions[0].actions[0].transition, null);
  await assert.rejects(run(file, 'proto', { links: [click] }), /already assigned/);
  assert.equal(file.calls.length, 2);
});

test('prototype preflights complete batch and restores earlier links if a later write fails', async () => {
  const file = prototypeFile();
  const second = { ...hover, from: '1:2' };
  const dest = file.nodes.get('1:3');
  const original = dest.parent;
  dest.parent = { id: '0:2', type: 'PAGE' };
  await assert.rejects(run(file, 'proto', { links: [click, second] }), /Invalid destination/);
  dest.parent = original;
  await assert.rejects(run(file, 'proto', { links: [click, click] }), /already assigned/);
  assert.deepEqual(file.calls, []);
  file.nodes.get('1:2').setReactionsAsync = async () => { throw Error('Rejected'); };
  await assert.rejects(run(file, 'proto', { links: [click, second] }), /Rejected/);
  assert.deepEqual(file.nodes.get('1:1').reactions, []);
  assert.deepEqual(file.calls, ['1:1', '1:1']);
});

function designFile() {
  let count = 0;
  const collections = [], variables = [], styles = [], fonts = [];
  function create(list, data) {
    const item = { id: 'id' + ++count, ...data, remove() { list.splice(list.indexOf(this), 1); } };
    list.push(item);
    return item;
  }
  return {
    editorType: 'figma', fonts, collections, styles, vars: variables,
    async loadFontAsync(font) { fonts.push(font); },
    async getLocalTextStylesAsync() { return styles; },
    createTextStyle: () => create(styles, {}),
    variables: {
      async getLocalVariableCollectionsAsync() { return collections; },
      async getLocalVariablesAsync() { return variables; },
      createVariableCollection: name => create(collections, { name, defaultModeId: 'mode' }),
      createVariable: (name, collection, resolvedType) => create(variables, {
        name, variableCollectionId: collection.id, resolvedType, valuesByMode: {},
        setValueForMode(mode, value) { this.valuesByMode[mode] = value; }
      })
    }
  };
}
const tokens = {
  collection: 'Example',
  colors: [{ name: 'Identity/Brand', value: '#CC6633' }],
  spacing: [{ name: 'Space/Medium', value: 16 }],
  textStyles: [{ name: 'Body', family: 'Noto Sans KR', style: 'Regular', size: 16, lineHeight: 24 }]
};
test('tokens creates and then reuses local variables and styles without updating other modes', async () => {
  const file = designFile();
  const result = await run(file, 'tokens', tokens);
  assert.equal(result.reused, 0);
  assert.deepEqual(file.vars[0].valuesByMode.mode, { r: 0.8, g: 0.4, b: 0.2, a: 1 });
  file.vars[1].valuesByMode.dark = 12;
  assert.deepEqual(file.styles[0].lineHeight, { unit: 'PIXELS', value: 24 });
  assert.deepEqual(await run(file, 'tokens', tokens), { ...result, reused: 3 });
  assert.deepEqual(file.vars[1].valuesByMode, { mode: 16, dark: 12 });
  assert.equal(file.collections.length, 1);
  assert.equal(file.vars.length, 2);
  assert.equal(file.styles.length, 1);
});

test('token or style conflicts prevent creation of any other requested items', async () => {
  const file = designFile();
  await run(file, 'tokens', tokens);
  const more = { ...tokens, colors: [{ name: 'Secondary', value: '#FEDCBA' }] };
  file.vars[1].valuesByMode.mode = 20;
  await assert.rejects(run(file, 'tokens', more), /Variable conflict/);
  file.styles[0].fontSize = 17;
  await assert.rejects(run(file, 'tokens', { ...more, spacing: [] }), /Text style conflict/);
  await assert.rejects(run(file, 'tokens', { ...more, colors: more.colors.concat(more.colors) }), /Duplicate/);
  assert.equal(file.vars.length, 2);
  assert.equal(file.styles.length, 1);
});

test('failed token creation removes only this operation’s new items', async () => {
  const file = designFile();
  await run(file, 'tokens', { collection: 'Other', colors: tokens.colors });
  file.createTextStyle = () => { throw Error('Styles unavailable'); };
  await assert.rejects(run(file, 'tokens', tokens), /Styles unavailable/);
  assert.deepEqual(file.collections.map(c => c.name), ['Other']);
  assert.equal(file.vars.length, 1);
});

function flowFile() {
  const page = { type: 'PAGE', children: [{ x: 800, width: 200, name: 'Existing' }] };
  let i = 0;
  function node(type) {
    const n = {
      type, children: [], id: '1:' + ++i, parent: page,
      // Approximate the text engine's HEIGHT mode, including wrapped CJK.
      set characters(s) {
        this.value = s;
        if (this.textAutoResize === 'HEIGHT') this.height = this.lineHeight.value *
          s.split('\n').reduce((sum,line) => sum + Math.max(1,Math.ceil(
            Array.from(line).length * this.fontSize / this.width)),0);
      },
      get characters() { return this.value; },
      remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
      appendChild(c) { c.remove(); c.parent = this; this.children.push(c); },
      resize(w,h) { this.width = w; this.height = h; }
    };
    page.children.push(n);
    return n;
  }
  return { ...designFile(), currentPage: page, createFrame: () => node('FRAME'),
    createText: () => node('TEXT'), createVector: () => node('VECTOR') };
}
const graph = {
  title: 'Example / Welcome',
  steps: [{ id: 'start', label: '환영' }, { id: 'choose', label: '"); throw Error("unsafe"); // <tag> ` \u2028' }],
  edges: [{ from: 'start', to: 'choose', label: '시작' }, { from: 'choose', to: 'start' },
    { from: 'choose', to: 'choose', label: '다시 선택' }]
};
test('flow creates an editable board, distinct paths, labels, cycles, and literal text', async () => {
  const file = flowFile();
  const result = await run(file, 'flow', graph);
  assert.equal(file.currentPage.children.length, 2);
  const board = file.currentPage.children[1];
  assert.equal(board.id, result.nodeId);
  assert.ok(board.x > 1000);
  const cards = board.children.filter(n => n.type === 'FRAME');
  const vectors = board.children.filter(n => n.type === 'VECTOR');
  assert.equal(cards.length, 2);
  assert.equal(vectors.length, 3);
  assert.deepEqual(vectors.map(v => v.id), result.edgeIds);
  for (const v of vectors) assert.doesNotMatch(v.vectorPaths[0].data, /NaN|undefined/);
  assert.equal(cards[1].children[1].characters, graph.steps[1].label);
  assert.ok(cards[0].children.some(n => n.characters.includes('시작')));
  await assert.rejects(run(file, 'flow', graph), /already exists/);
  assert.equal(file.currentPage.children.length, 2);
});

test('flow rejects broken references and cleans up the new board on a render error', async () => {
  const file = flowFile();
  await assert.rejects(run(file, 'flow', { ...graph, steps: graph.steps.slice(1) }), /Invalid flow/);
  file.createVector = () => { throw Error('Render failed'); };
  await assert.rejects(run(file, 'flow', graph), /Render failed/);
  assert.equal(file.currentPage.children.length, 1);
  assert.equal(file.currentPage.children[0].name, 'Existing');
});

// Examine the actual vectorPaths produced by the serialized Plugin API body.
// The second M starts the arrowhead, which is intentionally diagonal.
async function checkRoutes(data, allowCrossings = false) {
  const file = flowFile(), result = await run(file, 'flow', data);
  const board = file.currentPage.children[1];
  const cards = result.stepIds.map(s => board.children.find(n => n.id === s.nodeId));
  const vectors = result.edgeIds.map(id => board.children.find(n => n.id === id));
  assert.equal(cards.length, data.steps.length);
  assert.equal(vectors.length, data.edges?.length || 0);
  for (const c of cards) {
    assert.ok(c.x >= 0 && c.y >= 0 && c.x+c.width <= board.width && c.y+c.height <= board.height);
    for (const t of c.children.filter(n => n.type === 'TEXT')) {
      assert.ok(t.y >= 0 && t.y+t.height <= c.height);
      assert.ok(t.x >= 0 && t.x+t.width <= c.width);
    }
    for (const d of cards) if (c !== d) assert.ok(
      c.x+c.width <= d.x || d.x+d.width <= c.x || c.y+c.height <= d.y || d.y+d.height <= c.y,
      'cards overlap');
  }
  const segments = [];
  for (let i = 0; i < vectors.length; i++) {
    const v = vectors[i];
    const [line,head] = v.vectorPaths[0].data.split(' M ');
    assert.match(head, / L .* L /);
    const points = [...line.matchAll(/[ML] ([^ ]+) ([^ ]+)/g)].map(([,x,y]) => [+x+v.x,+y+v.y]);
    assert.ok(points.length === 2 || points.length === 4);
    for (let j = 1; j < points.length; j++) {
      const [x,y] = points[j-1], [u,w] = points[j];
      assert.ok((x===u) !== (y===w), 'nonzero orthogonal segment');
      const l = Math.min(x,u), r = Math.max(x,u), t = Math.min(y,w), b = Math.max(y,w);
      assert.ok(l >= 0 && r <= board.width && t >= 0 && b <= board.height);
      for (const [k,c] of cards.entries()) {
        // Ports on a diamond touch its slanted outline inside its frame.
        if (data.steps[k].kind === 'decision' &&
            [data.edges[i].from,data.edges[i].to].includes(data.steps[k].id)) continue;
        assert.ok(r <= c.x || l >= c.x+c.width || b <= c.y || t >= c.y+c.height,
          'route through '+c.name);
      }
      for (const s of segments) {
        if (i === s.i || r < s.l || l > s.r || b < s.t || t > s.b) continue;
        assert.ok((l === r) !== (s.l === s.r), 'overlapping routes');
        assert.ok(allowCrossings, 'unexpected crossing between '+i+' and '+s.i);
      }
      segments.push({i,l,r,t,b});
    }
  }
  return { board, cards, vectors };
}
const loop = {
  title: '신청 조건 확인',
  steps: ['start','decision','exception','step','step','end'].map((kind,i) => ({
    kind, id:'n'+i, label:['시작','조건을 충족했나요?','오류 안내','입력','검토','완료'][i]
  })),
  edges: [
    { from:'n0', to:'n1' }, { from:'n1', to:'n2', label:'아니요', kind:'exception' },
    { from:'n2', to:'n1', label:'재확인', kind:'return' }, { from:'n1', to:'n3', label:'예' },
    { from:'n3', to:'n4' }, { from:'n4', to:'n5' }, { from:'n5', to:'n0', label:'다시 시작' }
  ]
};

test('flow separates a six-step exception loop and seven routes with or without kind hints', async () => {
  const { board, cards, vectors } = await checkRoutes(loop);
  assert.equal(board.children.filter(n => n.name.startsWith('Legend / ')).length,6);
  assert.equal(cards[1].children[0].type,'VECTOR');
  assert.match(cards[1].children[0].vectorPaths[0].data,/ Z$/);
  assert.notDeepEqual(vectors[1].strokes, vectors[2].strokes);
  assert.notDeepEqual(cards[0].fills, cards[5].fills);
  assert.ok(cards[2].x > cards[1].x + cards[1].width);
  for (const i of [1,3,4,5]) assert.equal(cards[i].x,cards[0].x);
  const legacy = item => { const {kind,...rest} = item; return rest; };
  const old = await checkRoutes({ ...loop, steps:loop.steps.map(legacy), edges:loop.edges.map(legacy) });
  assert.ok(old.cards[2].x > old.cards[1].x);
  assert.ok(Buffer.byteLength(makeRecipe('flow',loop)) < 8192);
});

test('flow handles long labels with font fallback, wrap and dynamic row height', async () => {
  const long = structuredClone(loop);
  long.title = '가'.repeat(80);
  long.steps[1].label = '확인'.repeat(50);
  long.edges[1].label = '오류'.repeat(24);
  const {cards} = await checkRoutes(long);
  const decision = cards[1];
  assert.ok(decision.height > 500);
  for (const n of decision.children.filter(n => n.type === 'TEXT')) {
    assert.ok(n.y >= decision.height/4 && n.y+n.height <= decision.height*3/4);
  }
  const file = flowFile();
  file.loadFontAsync = async f => { if (f.family !== 'Inter') throw Error('No font'); };
  await run(file,'flow', { title:'One step',steps:[{id:'a', label:'First'}] });
  assert.equal(file.currentPage.children[1].children[0].fontName.family,'Inter');
});

test('flow reuses one lane across independent returns and keeps direct paths compact', async () => {
  const steps = Array.from({length:24},(_,i)=>({id:'s'+i,label:'Step '+i}));
  const edges = steps.slice(1).map((s,i)=>({from:steps[i].id,to:s.id}));
  for (let i = 1; i < steps.length; i+=2) edges.push({from:steps[i].id,to:steps[i-1].id});
  const { board, vectors } = await checkRoutes({title:'Many returns',steps,edges});
  assert.ok(board.width <= 520);
  assert.equal(new Set(vectors.slice(23).map(v=>v.x)).size,1);
  const reverse = {title:'Order',steps:steps.slice(0,5).reverse(),edges:edges.slice(0,4)};
  const { cards } = await checkRoutes(reverse);
  for (let i=1;i<cards.length;i++) assert.ok(cards[i].y < cards[i-1].y);
});

test('flow draws 48 routes with parallel labels without card collisions or shared segments', async () => {
  const steps = Array.from({length:24},(_,i)=>({id:'s'+i,label:'Step '+i}));
  const edges = Array.from({length:48},(_,i)=>({from:'s0',to:'s'+(1+i%23),label:'Case '+i}));
  await checkRoutes({title:'Fan out',steps,edges},true);
});
