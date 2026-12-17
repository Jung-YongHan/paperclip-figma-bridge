// The emitted program runs inside Figma Design via use_figma. Arguments stay data.
export function makeComponent({ title, property = 'State', variants }) {
  const data = JSON.stringify(JSON.stringify({ title, property, variants }))
    .replace(/[\u2028\u2029\x60<>]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return 'return await (' + buildComponent.toString() + ')(JSON.parse(' + data + '));';
}

async function buildComponent({ title, property, variants }) {
  if (figma.editorType !== 'figma') throw Error('Requires Figma Design');
  const label = s => typeof s === 'string' && s.trim() && !/[\r\n,=]/.test(s);
  if (typeof title !== 'string' || !title.trim() || !label(property) ||
      !Array.isArray(variants) || !variants.length || variants.length > 12) throw Error('Invalid component request');
  title = title.trim();
  property = property.trim();
  const page = figma.currentPage;
  const sources = [], ids = new Set(), values = new Set();
  for (const { nodeId, value } of variants) {
    if (!label(value) || values.has(value.trim()) || ids.has(nodeId)) throw Error('Invalid or duplicate variant');
    const src = await figma.getNodeByIdAsync(nodeId);
    if (!src || src.type !== 'FRAME' || src.rotation !== 0) throw Error('Expected an unrotated source frame ' + nodeId);
    let p = src;
    while (p && p.type !== 'PAGE') {
      if (p.locked || p.visible === false || ['COMPONENT','COMPONENT_SET','INSTANCE'].includes(p.type)) {
        throw Error('Locked, hidden or nested component source ' + nodeId);
      }
      p = p.parent;
    }
    if (!p || p.id !== page.id) throw Error('Sources must be on current page ' + page.id);
    sources.push(src);
    ids.add(nodeId);
    values.add(value.trim());
  }
  if (figma.currentPage.id !== page.id) throw Error('Current page changed');
  for (const src of sources) {
    for (let p = src.parent; p && p.id !== page.id; p = p.parent) {
      if (ids.has(p.id)) throw Error('Nested source frames');
    }
  }
  if (page.findOne(n => ['COMPONENT','COMPONENT_SET'].includes(n.type) && n.name.trim() === title)) {
    throw Error('Component already exists on this page');
  }
  let right = 0;
  for (const n of page.children) {
    for (const box of [n.absoluteBoundingBox, n.absoluteRenderBounds]) {
      if (box) right = Math.max(right, box.x + box.width);
    }
  }
  const x = Math.ceil(right) + 160, y = 0;
  const labels = Array.from(values);
  const created = [], components = [];
  let result;
  try {
    let top = y;
    for (let i = 0; i < sources.length; i++) {
      const copy = sources[i].clone();
      created.push(copy);
      if (copy.parent.id !== page.id) page.appendChild(copy);
      copy.x = x;
      copy.y = top;
      const c = figma.createComponentFromNode(copy);
      created.push(c);
      components.push(c);
      c.name = sources.length === 1 ? title : property + '=' + labels[i];
      c.x = x;
      c.y = top;
      top += c.height + 32;
    }
    result = components[0];
    if (components.length > 1) {
      result = figma.combineAsVariants(components, page);
      created.push(result);
      result.name = title;
      const w = Math.max(...components.map(c => c.width));
      result.resizeWithoutConstraints(w + 64, top - y + 32);
      result.x = x;
      result.y = y;
      let dy = 32;
      for (let i = 0; i < components.length; i++) {
        const c = components[i];
        c.name = property + '=' + labels[i];
        c.x = 32;
        c.y = dy;
        dy += c.height + 32;
      }
      for (let i = 0; i < components.length; i++) {
        const actual = components[i].variantProperties;
        if (!actual || actual[property] !== labels[i]) throw Error('Inconsistent variant properties');
      }
    }
    return {
      nodeId: result.id, pageId: page.id, type: result.type, name: result.name,
      components: components.map((c, i) => ({ sourceId: sources[i].id, nodeId: c.id, name: c.name }))
    };
  } catch (err) {
    let partial = false;
    for (const item of created.reverse()) {
      try { if (!item.removed) item.remove(); } catch { partial = true; }
    }
    if (partial) throw Error('Could not clean up all newly created nodes. Inspect the page before retrying.');
    throw err;
  }
}
