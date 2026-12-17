// Standalone Plugin API functions. Sent as source to Figma MCP's use_figma.
// https://developers.figma.com/docs/figma-mcp-server/write-to-canvas/
// Only the three serialized functions must be independent of module bindings.
export function makeRecipe(name, args) {
  const fn = name === 'proto' ? proto : name === 'tokens' ? tokens : name === 'flow' ? flow : null;
  if (!fn) throw new Error('Unknown Figma recipe');
  if (name === 'flow') args = planFlow(args);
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

// Plan in the bridge, before serializing. Send only the geometry and text
// needed by use_figma. Row heights depend on Figma's actual font metrics.
function planFlow({ title, steps = [], edges = [] }) {
  const index = new Map(steps.map((s,i) => [s.id, i]));
  if (!index.size || index.size !== steps.length ||
      edges.some(e => !index.has(e.from) || !index.has(e.to))) return null;
  const nodes = steps.map(s => ({
    ...s, kind: s.kind || 'step', incoming: [], outgoing: [], row: 0, col: 0, depth: 1
  }));
  const links = edges.map(e => {
    const a = nodes[index.get(e.from)], b = nodes[index.get(e.to)];
    const link = { a, b, kind: e.kind, label: e.label || '' };
    a.outgoing.push(link);
    b.incoming.push(link);
    return link;
  });
  // Break cycles only for ranking. Keep every arrow, including explicit returns.
  function visit(node) {
    if (node.mark) return;
    node.mark = 1;
    for (const e of node.outgoing) {
      if (e.b.mark === 1) e.kind = 'return';
      if (e.kind !== 'return') visit(e.b);
    }
    node.mark = 2;
    node.next = node.outgoing.filter(e => e.kind !== 'return');
    node.depth += Math.max(0, ...node.next.map(e => e.b.depth));
  }
  nodes.filter(n => n.kind === 'start' || n.incoming.every(e => e.kind === 'return')).forEach(visit);
  nodes.forEach(visit);
  for (const n of nodes) {
    n.prev = n.incoming.filter(e => e.kind !== 'return');
    // Keep the longer ordinary branch on the main path. Prefer the side
    // column for exceptions and for short detours that immediately return.
    const priority = e => e.kind === 'exception' || e.b.kind === 'exception' ? -1 :
      !e.b.next.length && e.b.outgoing.some(r => r.b === n) ? 0 : e.b.depth;
    n.main = n.next.slice().sort((a,b) => priority(b) - priority(a))[0]?.b;
  }
  const pending = new Set(nodes), rows = [];
  while (pending.size) {
    const ready = [...pending].filter(n => n.prev.every(e => !pending.has(e.a)));
    for (const n of ready) {
      const parents = n.prev.map(e => e.a);
      n.row = parents.length ? Math.max(...parents.map(p => p.row + 1)) : rows.length;
      n.col = Number(n.kind === 'exception' || (parents.length > 0 &&
        !n.prev.some(e => !e.a.col && e.a.main === n && e.kind !== 'exception')));
      while (rows[n.row]?.[n.col]) n.row++;
      (rows[n.row] ||= [])[n.col] = n;
      pending.delete(n);
    }
  }
  // A straight run uses no gutter. All other paths use a single vertical
  // lane outside the cards. Distinct ports avoid shared horizontal segments.
  const ports = rows.map(() => []), direct = new Set();
  for (const e of links) {
    const { a, b } = e;
    e.kind ||= b.kind === 'exception' ? 'exception' : 'forward';
    if (a.col === b.col && b.row === a.row + 1 && !direct.has(a) && e.kind !== 'return') {
      direct.add(a);
      continue;
    }
    ports[a.row].push({ e, key: 'y0' });
    ports[b.row].push({ e, key: 'y1' });
  }
  // Upper connections get the upper ports even if the edges arrive out of order.
  const oppositeRow = ({e,key}) => (key === 'y0' ? e.b : e.a).row;
  for (const list of ports) {
    list.sort((a,b) => oppositeRow(a)-oppositeRow(b));
    list.forEach(({e,key}, i) => { e[key] = (2*i + 1 - list.length)*9; });
  }
  // In each gutter use abstract x,y values (only ordering matters). Minimize
  // crossings first, then reuse lanes for disjoint spans. Outer gutters
  // provide an alternative to cutting across another branch or return.
  const gutters = [[], [], []];
  const between = (x,a,b) => Math.min(a,b) <= x && x <= Math.max(a,b);
  for (const e of links.filter(e => e.y0 !== undefined)
    .sort((a,b) => Math.abs(a.a.row-a.b.row) - Math.abs(b.a.row-b.b.row))) {
    const { a, b } = e;
    const y = a.row * 10000 + e.y0, end = b.row * 10000 + e.y1;
    const choices = a.col !== b.col ? [1] : a.col ? [2,1] : [0,1];
    let best;
    for (const g of choices) {
      const routes = gutters[g];
      const startX = a.col < g ? -100 : 100, endX = b.col < g ? -100 : 100;
      const lanes = new Set(routes.map(r => r.x));
      for (let x = -lanes.size - 1; x <= lanes.size + 1; x++) {
        let cost = (lanes.has(x) ? 0 : 10) + Math.abs(x) + (g === choices[0] ? 0 : 2);
        for (const r of routes) {
          if (r.x === x && Math.max(Math.min(y,end), Math.min(r.y,r.end)) <=
              Math.min(Math.max(y,end), Math.max(r.y,r.end))) { cost = Infinity; break; }
          if (between(y,r.y,r.end) && between(r.x,startX,x)) cost += 100;
          if (between(end,r.y,r.end) && between(r.x,endX,x)) cost += 100;
          if (between(r.y,y,end) && between(x,r.startX,r.x)) cost += 100;
          if (between(r.end,y,end) && between(x,r.endX,r.x)) cost += 100;
        }
        if (!best || cost < best.cost) best = { cost, g, x, startX, endX, y, end };
      }
    }
    gutters[best.g].push(best);
    e.route = best;
  }
  const cardWidth = 360;
  let width = 32;
  const columns = [];
  for (let g = 0; g < 3; g++) {
    const lanes = [...new Set(gutters[g].map(r => r.x))].sort((a,b) => a-b);
    for (const r of gutters[g]) r.x = width + 36 + lanes.indexOf(r.x)*20;
    if (lanes.length) width += 72 + (lanes.length-1)*20;
    else if (g === 1 && nodes.some(n => n.col)) width += 72;
    columns.push(width);
    if (nodes.some(n => n.col === g)) width += cardWidth;
  }
  width += 32;
  return {
    title, width, cardWidth,
    steps: nodes.map(n => [n.id, n.label, n.kind, n.row, columns[n.col]]),
    links: links.map(e => [index.get(e.a.id), index.get(e.b.id), e.label, e.kind,
      ...(e.route ? [e.route.x, e.y0, e.y1] : [])])
  };
}

// All cards, annotations and arrows are native Design layers.
async function flow(plan) {
  if (!plan) throw Error('Invalid flow graph');
  const { title, width, cardWidth: w, steps, links } = plan;
  const page = figma.currentPage;
  if (page.children.some(n => n.name === title)) throw Error('Flow name already exists');
  const left = page.children.reduce((x,n) => {
    const b = n.absoluteBoundingBox || n;
    return Math.max(x, b.x + b.width + 120);
  }, 0);
  const font = { family: 'Noto Sans KR', style: 'Regular' };
  try { await figma.loadFontAsync(font); }
  catch (_) { font.family = 'Inter'; await figma.loadFontAsync(font); }
  const palette = {
    start: [0x11674f,0xe2f6ed], step: [0x20508c,0xeaf3ff],
    decision: [0x8d5109,0xfff2cf], exception: [0xa62a45,0xffe8ed],
    end: [0x56429b,0xeeeaff], return: [0x923b83], forward: [0x375573]
  };
  const paint = c => [{ type:'SOLID', color:{ r:(c>>16)/255, g:((c>>8)&255)/255, b:(c&255)/255 } }];
  function text(parent,name,value,x,y,width,size,color) {
    const n = figma.createText();
    parent.appendChild(n);
    n.fontName = font;
    n.fontSize = size;
    n.lineHeight = { unit:'PIXELS', value:Math.round(size*1.4) };
    n.textAlignHorizontal = 'CENTER';
    n.fills = paint(color);
    n.resize(width,24);
    n.textAutoResize = 'HEIGHT';
    n.characters = value;
    n.name = name;
    n.x = x; n.y = y;
    return n;
  }
  const board = figma.createFrame();
  try {
    board.name = title;
    board.x = left; board.y = 0;
    board.fills = paint(0xfafcfe);
    board.cornerRadius = 24;
    let y = 42 + text(board,'Flow title',title,32,26,width-64,25,0x192c45).height;
    const keys = ['start','step','decision','exception','end','return'];
    const names = /[가-힣]/.test(title+steps.map(s=>s[1]).join(''))
      ? ['시작','단계','조건','예외','종료','복귀'] : ['Start','Step','Decision','Exception','End','Return'];
    const count = width >= 580 ? 6 : 3, unit = (width-48)/count;
    keys.forEach((k,i) => text(board,'Legend / '+k,'●  '+names[i],
      24+i%count*unit,y+Math.floor(i/count)*26,unit,13,palette[k][0]));
    y += 26*6/count+28;
    const rows = [], cards = steps.map(([id,label,kind,row,x],i) => {
      const c = figma.createFrame();
      board.appendChild(c);
      c.name = id+' / '+label;
      c.x = x;
      const [ink,fill] = palette[kind], diamond = kind === 'decision';
      c.fills = diamond ? [] : paint(fill);
      c.clipsContent = false;
      const shape = diamond ? figma.createVector() : c;
      if (diamond) {
        c.appendChild(shape);
        shape.name = 'Decision';
        shape.fills = paint(fill);
      }
      shape.strokes = paint(ink);
      const pad = diamond ? 90 : 18;
      let h = 0, radius = 0;
      function add(name,value,size,color) {
        h += text(c,name,value,pad,h,w-pad*2,size,color).height+4;
      }
      add('Step number',String(i+1).padStart(2,'0'),14,ink);
      add('Step label',label,18,0x192c45);
      for (const [a,b,caption,type,lane,p,q] of links) {
        if (a === i && caption) add('Outgoing',caption+'  →  '+String(b+1).padStart(2,'0'),14,palette[type][0]);
        if (lane && a === i) radius = Math.max(radius,Math.abs(p));
        if (lane && b === i) radius = Math.max(radius,Math.abs(q));
      }
      h -= 4;
      const height = Math.max(2*radius + 42, diamond ? h*2+32 : h+34);
      c.resize(w,height);
      if (!diamond) c.cornerRadius = kind === 'start' || kind === 'end' ? Math.min(60,height/2-radius) : 14;
      for (const n of c.children) if (n.type === 'TEXT') n.y += (height-h)/2;
      if (diamond) {
        shape.vectorPaths = [{windingRule:'NONZERO',data:'M 0 '+height/2+' L '+w/2+' 0 L '+w+' '+height/2+' L '+w/2+' '+height+' Z'}];
        shape.x = 0; shape.y = 0;
      }
      (rows[row] || (rows[row]=[])).push(c);
      return c;
    });
    for (const row of rows) {
      const height = Math.max(...row.map(c=>c.height));
      for (const c of row) c.y = y+(height-c.height)/2;
      y += height+56;
    }
    board.resize(width,y-20);
    function port(i,lane,offset) {
      const c = cards[i], side = lane < c.x ? -1 : 1;
      const shrink = steps[i][2] === 'decision' ? w*Math.abs(offset)/c.height : 0;
      return [c.x+w/2+side*(w/2-shrink), c.y+c.height/2+offset];
    }
    const edgeIds = links.map(([a,b,caption,type,lane,p,q]) => {
      const s = cards[a], t = cards[b];
      const start = lane ? port(a,lane,p) : [s.x+w/2,s.y+s.height];
      const [x,y] = lane ? port(b,lane,q) : [t.x+w/2,t.y];
      const dx = lane ? Math.sign(x-lane) : 0, dy = lane ? 0 : 1;
      const path = lane ? [start,[lane,start[1]],[lane,y],[x,y]] : [start,[x,y]];
      const head = [[x-9*dx-5*dy,y-9*dy-5*dx],[x,y],[x-9*dx+5*dy,y-9*dy+5*dx]];
      const all = path.concat(head);
      const u = Math.min(...all.map(p=>p[0])), v = Math.min(...all.map(p=>p[1]));
      const draw = pts => pts.map(([a,b],i)=>(i?'L ':'M ')+(a-u)+' '+(b-v)).join(' ');
      const line = figma.createVector();
      board.appendChild(line);
      line.name = steps[a][0]+' → '+steps[b][0]+(caption?' / '+caption:'');
      line.vectorPaths = [{windingRule:'NONE',data:draw(path)+' '+draw(head)}];
      line.fills = [];
      line.strokes = paint(palette[type][0]);
      line.strokeWeight = 2;
      line.x = u; line.y = v;
      return line.id;
    });
    const stepIds = steps.map(([id],i)=>({id,nodeId:cards[i].id}));
    return { nodeId: board.id, stepIds, edgeIds };
  } catch (err) {
    board.remove();
    throw err;
  }
}
