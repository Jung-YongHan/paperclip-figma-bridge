// Standalone Plugin API functions. Sent as source to Figma MCP's use_figma.
// https://developers.figma.com/docs/figma-mcp-server/write-to-canvas/
// No function may depend on Node globals, imports, or module-scope bindings.
export function makeRecipe(name, args) {
  const fn = name === 'proto' ? proto : name === 'tokens' ? tokens : name === 'flow' ? flow : null;
  if (!fn) throw new Error('Unknown Figma recipe');
  // Encode the validated input as a string literal, never as executable JS.
  const data = JSON.stringify(JSON.stringify(args)).replace(/[\u2028\u2029`<>]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return "if (figma.editorType !== 'figma') throw Error('Requires Figma Design');\n" +
    'return await (' + fn.toString() + ')(JSON.parse(' + data + '));';
}

// https://developers.figma.com/docs/plugins/api/Reaction/
async function proto({ links }) {
  const sources = new Map();
  const nodes = new Map();
  const page = n => {
    while (n && n.type !== 'PAGE') n = n.parent;
    return n && n.id;
  };
  const duplicate = (items, type) => items.some(r => r.trigger && r.trigger.type === type);
  for (const { from, to, trigger, transition } of links) {
    if (from === to || !['click', 'hover'].includes(trigger) ||
        !['instant', 'dissolve', 'smart'].includes(transition)) throw Error('Invalid prototype link');
    for (const id of [from, to]) {
      if (!nodes.has(id)) nodes.set(id, await figma.getNodeByIdAsync(id));
    }
    const src = nodes.get(from), dest = nodes.get(to);
    if (!src || src.locked || typeof src.setReactionsAsync !== 'function' ||
        !Array.isArray(src.reactions)) throw Error('Unsupported or locked source ' + from);
    if (!dest || !['FRAME', 'COMPONENT', 'INSTANCE'].includes(dest.type) ||
        !dest.parent || !['PAGE','SECTION'].includes(dest.parent.type) ||
        !page(dest) || page(dest) !== page(src)) throw Error('Invalid destination ' + to);
    if (!sources.has(from)) {
      const before = src.reactions;
      if (before.some(r => !r.trigger || !(r.actions && r.actions.length))) {
        throw Error('Cannot safely preserve incomplete or legacy reactions on ' + from);
      }
      sources.set(from, { src, before, after: before.slice() });
    }
    const plan = sources.get(from);
    const type = trigger === 'click' ? 'ON_CLICK' : 'ON_HOVER';
    if (duplicate(plan.after, type)) throw Error('Trigger already assigned on ' + from);
    plan.after.push({ trigger: { type }, actions: [{
      type: 'NODE', navigation: 'NAVIGATE', destinationId: to,
      transition: transition === 'instant' ? null : {
        type: transition === 'smart' ? 'SMART_ANIMATE' : 'DISSOLVE',
        easing: { type: 'EASE_IN_AND_OUT' }, duration: 0.3
      }
    }] });
  }
  // setReactionsAsync replaces the whole list. Check for intervening edits.
  const applied = [];
  try {
    for (const plan of sources.values()) {
      if (JSON.stringify(plan.src.reactions) !== JSON.stringify(plan.before)) {
        throw Error('Reactions changed while preparing ' + plan.src.id);
      }
      await plan.src.setReactionsAsync(plan.after);
      plan.applied = JSON.stringify(plan.src.reactions);
      applied.push(plan);
    }
  } catch (err) {
    const check = [];
    for (const plan of applied.reverse()) {
      try {
        if (JSON.stringify(plan.src.reactions) === plan.applied) await plan.src.setReactionsAsync(plan.before);
        else check.push(plan.src.id);
      } catch (_) { check.push(plan.src.id); }
    }
    if (check.length) throw Error(String(err) + ' / check reactions on ' + check.join(', '));
    throw err;
  }
  return { sourceIds: Array.from(sources.keys()), addedLinks: links.length };
}

// https://developers.figma.com/docs/plugins/api/figma-variables/
async function tokens({ collection, colors = [], spacing = [], textStyles = [] }) {
  const api = figma.variables;
  function findOne(items, name) {
    const hits = items.filter(item => item.name === name);
    if (hits.length > 1) throw Error('Ambiguous local name: ' + name);
    return hits[0];
  }
  const variables = colors.map(c => {
    if (!/^#[a-f0-9]{6}$/i.test(c.value)) throw Error('Invalid color');
    const [r, g, b] = [1, 3, 5].map(i => parseInt(c.value.slice(i, i+2), 16) / 255);
    return { name: c.name, type: 'COLOR', value: { r, g, b, a: 1 } };
  }).concat(spacing.map(s => ({ name: s.name, type: 'FLOAT', value: s.value })));
  for (const group of [variables, textStyles]) {
    if (new Set(group.map(item => item.name)).size !== group.length) throw Error('Duplicate token or style');
  }
  const equal = (a, b) => typeof a === 'number' && Math.abs(a - b) < 0.000001;
  const fonts = new Map();
  for (const s of textStyles) {
    const fontName = { family: s.family, style: s.style };
    fonts.set(JSON.stringify(fontName), fontName);
  }
  for (const fontName of fonts.values()) await figma.loadFontAsync(fontName);
  const [collections, all, styles] = await Promise.all([
    api.getLocalVariableCollectionsAsync(), api.getLocalVariablesAsync(), figma.getLocalTextStylesAsync()
  ]);
  let target = findOne(collections, collection);
  if (target && target.isExtension) throw Error('Requires a local base collection');
  const local = target ? all.filter(v => v.variableCollectionId === target.id) : [];
  for (const v of variables) {
    v.existing = findOne(local, v.name);
    if (!v.existing) continue;
    const existing = v.existing.valuesByMode[target.defaultModeId];
    if (v.existing.resolvedType !== v.type || !(v.type === 'FLOAT' ? equal(existing, v.value) :
        existing && ['r','g','b','a'].every(k => equal(k === 'a' && existing.a === undefined ? 1 : existing[k], v.value[k])))) {
      throw Error('Variable conflict: ' + v.name);
    }
  }
  for (const s of textStyles) {
    const style = s.existing = findOne(styles, s.name);
    if (style && (style.fontName.family !== s.family || style.fontName.style !== s.style ||
        !equal(style.fontSize, s.size) || style.lineHeight.unit !== 'PIXELS' ||
        !equal(style.lineHeight.value, s.lineHeight))) throw Error('Text style conflict: ' + s.name);
  }
  const added = [], variableIds = [], textStyleIds = [];
  try {
    if (!target && variables.length) {
      target = api.createVariableCollection(collection);
      added.push(target);
    }
    for (const v of variables) {
      const item = v.existing || api.createVariable(v.name, target, v.type);
      if (!v.existing) {
        added.push(item);
        item.setValueForMode(target.defaultModeId, v.value);
      }
      variableIds.push(item.id);
    }
    for (const s of textStyles) {
      const item = s.existing || figma.createTextStyle();
      if (!s.existing) {
        added.push(item);
        item.name = s.name;
        item.fontName = { family: s.family, style: s.style };
        item.fontSize = s.size;
        item.lineHeight = { unit: 'PIXELS', value: s.lineHeight };
      }
      textStyleIds.push(item.id);
    }
  } catch (err) {
    const check = [];
    for (const item of added.reverse()) {
      const id = item.id;
      try { item.remove(); } catch (_) { check.push(id); }
    }
    if (check.length) throw Error(String(err) + ' / check additions ' + check.join(', '));
    throw err;
  }
  return { collectionId: target ? target.id : null, variableIds, textStyleIds,
    reused: variables.concat(textStyles).filter(v => v.existing).length };
}

// Editable cards and vector routes on the current Design page. Routes are
// ordinary paths, not FigJam-only connectors or live prototype interactions.
async function flow({ title, steps, edges = [] }) {
  const order = new Map(steps.map((s,i) => [s.id, i + 1]));
  if (!order.size || order.size !== steps.length ||
      edges.some(e => !order.has(e.from) || !order.has(e.to))) throw Error('Invalid flow graph');
  const font = { family: 'Noto Sans KR', style: 'Regular' };
  try { await figma.loadFontAsync(font); }
  catch (_) { font.family = 'Inter'; await figma.loadFontAsync(font); }
  const page = figma.currentPage;
  const existing = page.children;
  if (existing.some(n => n.name === title)) throw Error('Flow name already exists');
  const left = existing.reduce((x, n) => {
    const bounds = n.absoluteBoundingBox || n;
    return Math.max(x, bounds.x + bounds.width + 120);
  }, 0);
  const ink = { r: 0.12, g: 0.16, b: 0.19 };
  const accent = { r: 0.64, g: 0.26, b: 0.12 };
  const cool = { r: 0.08, g: 0.39, b: 0.38 };
  const paint = color => [{ type: 'SOLID', color }];
  function label(parent, name, value, x, y, width, size, color) {
    const n = figma.createText();
    parent.appendChild(n);
    n.name = name;
    n.fontName = font;
    n.fontSize = size;
    n.lineHeight = { unit: 'PIXELS', value: Math.round(size * 1.5) };
    n.fills = paint(color);
    n.resize(width, 24);
    n.textAutoResize = 'HEIGHT';
    n.characters = value;
    n.x = x; n.y = y;
    return n;
  }
  const board = figma.createFrame();
  const stepIds = [], edgeIds = [];
  try {
    board.name = title;
    board.x = left; board.y = 0;
    board.fills = paint({ r: 0.98, g: 0.97, b: 0.95 });
    board.cornerRadius = 24;
    const width = 496 + edges.length * 24;
    const heading = label(board, 'Flow title', title, 40, 32, width - 80, 26, ink);
    let y = 64 + heading.height;
    for (const step of steps) {
      const card = figma.createFrame();
      board.appendChild(card);
      card.name = step.id + ' / ' + step.label;
      card.x = 40; card.y = y;
      card.fills = paint({ r: 1, g: 1, b: 1 });
      card.cornerRadius = 16;
      const no = label(card, 'Step number', String(order.get(step.id)), 20, 18, 42, 18, accent);
      const name = label(card, 'Step label', step.label, 68, 18, 310, 18, ink);
      let h = 24 + Math.max(name.height, no.height);
      for (const e of edges.filter(e => e.to === step.id)) {
        const n = label(card, 'Incoming', '←  ' + order.get(e.from), 68, h, 310, 13, cool);
        e.end = y + h + n.height / 2;
        h += n.height + 4;
      }
      for (const e of edges.filter(e => e.from === step.id)) {
        const text = (e.label ? e.label + '   ' : '') + '→  ' + order.get(e.to);
        const n = label(card, 'Outgoing', text, 68, h, 310, 14, accent);
        e.start = y + h + n.height / 2;
        h += n.height + 4;
      }
      card.resize(400, h + 14);
      y += card.height + 20;
      stepIds.push({ id: step.id, nodeId: card.id });
    }
    board.resize(width, y + 20);
    edges.forEach((e, i) => {
      const line = figma.createVector();
      board.appendChild(line);
      line.name = e.from + ' → ' + e.to;
      const y0 = Math.min(e.start, e.end - 5);
      const a = e.start - y0, b = e.end - y0, lane = 28 + 24 * i;
      line.vectorPaths = [{ windingRule: 'NONE', data:
        'M 0 ' + a + ' L ' + lane + ' ' + a + ' L ' + lane + ' ' + b +
        ' L 0 ' + b + ' M 7 ' + (b-5) + ' L 0 ' + b + ' L 7 ' + (b+5) }];
      line.fills = [];
      line.strokes = paint(e.start < e.end ? cool : accent);
      line.strokeWeight = 2;
      line.x = 440; line.y = y0;
      edgeIds.push(line.id);
    });
    return { nodeId: board.id, stepIds, edgeIds };
  } catch (err) {
    board.remove();
    throw err;
  }
}
