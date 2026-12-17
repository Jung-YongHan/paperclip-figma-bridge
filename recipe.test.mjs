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
