import test from 'node:test';
import assert from 'node:assert/strict';
import { makeComponent } from './component.mjs';

const spec = {
  title: 'Example / Button', property: 'State',
  variants: [{ nodeId: '1:3', value: 'Default' }, { nodeId: '1:4', value: 'Disabled' }]
};
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const run = (figma, input = spec) => new AsyncFunction('figma', makeComponent(input))(figma);

function mock() {
  let id = 0;
  const page = {
    id: '1:1', type: 'PAGE', children: [],
    findOne(predicate) { return this.children.find(predicate); },
    appendChild(item) {
      if (item.parent) item.parent.children = item.parent.children.filter(c => c !== item);
      this.children.push(item);
      item.parent = this;
    }
  };
  function add(type, data) {
    const item = {
      type, id: '2:' + ++id, name: '', rotation: 0, children: [],
      width: 200, height: 48, x: 10, y: 20, ...data,
      get absoluteBoundingBox() { return { x: this.x, width: this.width }; },
      get variantProperties() { return this.parent.type === 'COMPONENT_SET' ? Object.fromEntries([this.name.split('=')]) : null; },
      resizeWithoutConstraints(w, h) { this.width = w; this.height = h; },
      clone() { return add('FRAME', { width: this.width, height: this.height }); },
      remove() {
        this.parent.children = this.parent.children.filter(c => c !== this);
        this.removed = true;
        for (const c of this.children) c.remove();
      }
    };
    page.appendChild(item);
    return item;
  }
  add('FRAME', { id: '1:3', x: 30, name: '입력 1' });
  add('FRAME', { id: '1:4', x: 350, name: '입력 2', width: 350, height: 90 });
  return {
    editorType: 'figma', currentPage: page,
    async getNodeByIdAsync(id) { return page.children.find(c => c.id === id); },
    createComponentFromNode(frame) {
      frame.remove();
      return add('COMPONENT', { width: frame.width, height: frame.height });
    },
    combineAsVariants(children) {
      const group = add('COMPONENT_SET', { appendChild: page.appendChild });
      for (const c of children) group.appendChild(c);
      return group;
    }
  };
}

test('component set uses separate copies, one row per state, and blocks duplicate names', async () => {
  const figma = mock();
  const sources = figma.currentPage.children.slice();
  const report = await run(figma);
  const [a,b,set] = figma.currentPage.children;
  assert.deepEqual([a,b], sources);
  assert.deepEqual([a.name, b.name, a.x, b.x, a.type, b.type], ['입력 1','입력 2',30,350,'FRAME','FRAME']);
  assert.equal(report.nodeId, set.id);
  assert.equal(report.type, 'COMPONENT_SET');
  assert.equal(set.name, spec.title);
  assert.ok(set.x > b.x + b.width);
  const [first,second] = set.children;
  assert.deepEqual(set.children.map(c=>c.name), ['State=Default', 'State=Disabled']);
  assert.ok(first.y + first.height < second.y && second.y + second.height < set.height);
  assert.ok(second.x + second.width < set.width);
  await assert.rejects(run(figma), /already exists/);
  assert.equal(figma.currentPage.children.length, 3);
});

test('single component preserves the literal title as data', async () => {
  const figma = mock();
  const title = 'a");throw Error("oops"); // <b> 입장';
  const r = await run(figma, { title, variants: [spec.variants[0]] });
  assert.equal(r.type, 'COMPONENT');
  assert.equal(r.name, title);
  assert.notEqual(r.nodeId, spec.variants[0].nodeId);
});

test('preflight stops invalid requests before the first clone', async () => {
  for (const changes of [{ locked:true },{ visible:false },{ rotation:45 },{ type:'INSTANCE' },{ parent:{ type:'PAGE',id:'3:4' } }]) {
    const figma = mock();
    const [a,b] = figma.currentPage.children;
    a.clone = () => assert.fail('preflight skipped');
    Object.assign(b, changes);
    await assert.rejects(run(figma), /source|current page/);
  }
  for (const changes of [{value:'Default'}, {nodeId:'1:3'}, {value:'Name=Value'}, {value:'X, Y'}]) {
    const figma = mock();
    await assert.rejects(run(figma, { ...spec, variants:[spec.variants[0], { ...spec.variants[1], ...changes }] }), /duplicate/);
    assert.equal(figma.currentPage.children.length, 2);
  }
});

test('component creation, combination and verification errors remove only newly created nodes', async () => {
  for (const mode of ['create','combine','verify']) {
    const figma = mock();
    const before = figma.currentPage.children.slice();
    if (mode === 'create') figma.createComponentFromNode = () => { throw Error('create'); };
    if (mode === 'combine') figma.combineAsVariants = () => { throw Error('combine'); };
    if (mode === 'verify') {
      const original = figma.combineAsVariants;
      figma.combineAsVariants = nodes => {
        const set = original(nodes);
        Object.defineProperty(nodes[0], 'variantProperties', { value: null });
        return set;
      };
    }
    await assert.rejects(run(figma), /create|combine|Inconsistent/);
    assert.deepEqual(figma.currentPage.children, before);
    assert.ok(before.every(n=>!n.removed));
  }
});
