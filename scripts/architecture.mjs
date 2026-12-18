// Build the offline comparison and GitHub images from the two architecture guides.
import { readFileSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { toolList } from '../actions.mjs';
import { project, serialize } from './uml-project.mjs';
import { diagram } from './diagram.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = name => readFileSync(resolve(root, name), 'utf8');
export const version = JSON.parse(read('package.json')).version;
export const guides = { en: read('ARCHITECTURE.md'), ko: read('ARCHITECTURE.ko.md') };
const labels = {en:['Problem','Change','Evidence','Limits'],ko:['문제','변경','검증','한계']};
const plain = s => s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[\x60*]/g, '').trim();

function topology(s) {
  const graphs = [...s.matchAll(/\x60{3}mermaid\n([\s\S]*?)\n\x60{3}/g)];
  if (!graphs.length) throw Error('Missing Mermaid diagram');
  return graphs.map(([,g]) => g.split('\n').map(line => line.trim()
    .replace(/\[".*?"\]|\|".*?"\|/g,'')
    .replace(/^(participant \w+) as .*$/, '$1')
    .replace(/:.*$/, '').replace(/^(alt|else|opt|loop) .*$/, '$1')));
}

function contracts(s, lang) {
  const rows = s.split('\n').filter(l=>l.startsWith('| ' + String.fromCharCode(96)))
    .map(l=>l.split('|').slice(1,-1).map(c=>c.trim())).filter(r=>r.length===4);
  const tools = toolList(true);
  if (rows.length !== tools.length) throw Error(lang+' tool count differs from actions.mjs');
  const keys = value => [...value.matchAll(/\x60(\w+)\x60/g)].map(m=>m[1]).sort();
  for (const {name,inputSchema:schema} of tools) {
    const row = rows.find(r=>plain(r[0])===name);
    const required = [...schema.required].sort();
    const optional = Object.keys(schema.properties).filter(k=>!required.includes(k)).sort();
    if (!row || !row[3] || !isDeepStrictEqual(keys(row[1]),required) ||
        !isDeepStrictEqual(keys(row[2]),optional)) throw Error(lang+' contract mismatch for '+name);
  }
  return rows.map(r=>r.map(plain));
}

export function parse(s, lang) {
  const titles = [...s.matchAll(/^## (\d+\.\d+\.\d+) · (.+)$/gm)];
  if (!titles.length) throw Error('No versions in '+lang);
  const overview=s.slice(0,titles[0].index);
  const releases = titles.map(([heading,id,title],i)=>{
    const block = s.slice(titles[i].index + heading.length, titles[i+1]?.index ?? s.length);
    const description = labels[lang].map(label=>{
      const start='- **'+label+'** ';
      const lines=block.split('\n').filter(l=>l.startsWith(start));
      if (lines.length!==1 || !lines[0].slice(start.length).trim()) throw Error(id+' needs '+label);
      return plain(lines[0].slice(start.length));
    });
    if(!block.includes('](docs/history/'+id+'.'+lang+'.svg)')) throw Error(id+' needs a full snapshot in '+lang);
    return {id,title,description,graph:topology(block)};
  });
  return {overview,graph:topology(overview),tools:contracts(overview,lang),releases};
}

export function verify(sources=guides, current=version) {
  const en=parse(sources.en,'en'),ko=parse(sources.ko,'ko');
  if (!isDeepStrictEqual(en.graph,ko.graph)) throw Error('Translated overview routes differ');
  if (!isDeepStrictEqual(en.releases.map(r=>r.id),ko.releases.map(r=>r.id))) throw Error('Release lists differ');
  for (const [lang,data] of Object.entries({en,ko})) {
    if(data.releases[0].id!==current || !data.overview.includes(' · '+current+'\n') ||
        !data.overview.includes('](docs/architecture.'+lang+'.svg)')) throw Error(lang+' needs the current version '+current);
    for(const [n,r] of data.releases.entries()){
      if(n && data.releases[n-1].id.localeCompare(r.id,'en',{numeric:true})<=0) throw Error('List newest release first');
      if(!isDeepStrictEqual(r.graph,en.releases[n].graph)) throw Error(r.id+' translation has different routes');
      diagram(r.id,lang);
    }
  }
  return {en,ko};
}

export function render(sources=guides) {
  const checked = verify(sources);
  const files = {}, data = {};
  for (const [lang,{releases,tools}] of Object.entries(checked)) {
    for (const {id} of releases) files['docs/history/'+id+'.'+lang+'.svg'] = diagram(id,lang)+'\n';
    files['docs/architecture.'+lang+'.svg']=files['docs/history/'+version+'.'+lang+'.svg'];
    files['docs/architecture.'+lang+'.mdj']=serialize(project(checked[lang],lang));
    data[lang]={tools,labels:labels[lang],releases:releases.map(({id,title,description})=>({id,title,description}))};
  }
  files['docs/bridge-architecture.html']=read('scripts/viewer.html')
    .replace('/* RENDERER */',()=>diagram.toString())
    .replace('/* DATA */',()=>JSON.stringify(data).replaceAll('<','\\u003c'));
  return files;
}

export function generate(write=false) {
  const files=render();
  for(const [file,content] of Object.entries(files)){
    if(write){
      mkdirSync(dirname(resolve(root,file)),{recursive:true});
      writeFileSync(resolve(root,file),content);
    } else if (read(file)!==content) throw Error('Stale '+file+' — run npm run architecture');
  }
  return Object.keys(files).length;
}

if (process.argv[1] && realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))) {
  const mode=process.argv[2] ?? '--check';
  if(!['--check','--write'].includes(mode)) throw Error('Expected --check or --write');
  console.log('Architecture '+version+' · '+generate(mode==='--write')+' files · '+mode.slice(2));
}
