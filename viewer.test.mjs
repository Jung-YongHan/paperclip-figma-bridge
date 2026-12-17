import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { parsePayload } from './payload.mjs';
import { proofCopy } from './viewer.mjs';

const signature = Buffer.from('89504e470d0a1a0a','hex');
function chunk(type, bytes = Buffer.alloc(0)) {
  const out = Buffer.alloc(bytes.length + 12);
  out.writeUInt32BE(bytes.length);
  out.write(type, 4);
  bytes.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}
function example({width=390, height=5, depth=8, color=6, interlace=0, before=[], input}={}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height,4);
  header[8]=depth;
  header[9]=color;
  header[12]=interlace;
  const stride = 1 + width * [1,0,3,1,2,0,4][color];
  const rows = input || Buffer.alloc(stride * height);
  if (!input) {
    for(let pos=0; pos<rows.length; pos++)rows[pos] = pos%stride ? pos%256 : (pos/stride)%5;
  }
  const z = deflateSync(rows);
  return {rows, png:Buffer.concat([signature,chunk('IHDR',header),...before,
    chunk('IDAT',z.subarray(0,5)),chunk('IDAT',z.subarray(5)),chunk('IEND')])};
}

// Recover six digits independently from the center of each cell in the
// emitted PNG. No text chunks, filename or model output enter this check.
const shapes = [
  '0e11111111110e', '040c040404040e', '0e11010204081f', '1e01010e01011e',
  '02060a121f0202', '1f10101e01011e', '0608101e11110e', '1f010204080808',
  '0e11110e11110e', '0e11110f01020c'
];
function decode(rows, width, channels) {
  const s = Math.min(16,Math.floor(width/44));
  const left = Math.floor((width-40*s)/2);
  const stride = width*channels+1;
  let value = '';
  for(let i=0;i<6;i++){
    let shape = '';
    for(let y=0;y<7;y++){
      let bits = 0;
      for(let x=0;x<5;x++){
        const pos = (s*(y+2)+Math.floor(s/2))*stride + 1 + channels*(left+(i*7+x)*s+Math.floor(s/2));
        const shade = rows[pos];
        assert.ok(shade===0 || shade===255);
        if(channels>1)assert.equal(rows[pos+1],shade);
        if(channels>2)assert.equal(rows[pos+2],shade);
        if(channels===4)assert.equal(rows[pos+3],255);
        bits = (bits<<1) + Number(shade===0);
      }
      shape += bits.toString(16).padStart(2,'0');
    }
    const digit = shapes.indexOf(shape);
    assert.notEqual(digit,-1);
    value += digit;
  }
  return value;
}

test('viewer copies preserve filtered scanlines and have a decodable opaque footer without text chunks',()=>{
  for (const [width,color,channels] of [[180,0,1],[390,2,3],[391,6,4],[1440,6,4]]) {
    const {rows,png} = example({width,color});
    const orig = Buffer.from(png);
    const {png:copy,code} = proofCopy(png);
    assert.match(code,/^\d{6}$/);
    assert.deepEqual(png,orig);
    assert.deepEqual(parsePayload(copy,'get_screenshot','10:1').png,copy);
    assert.equal(copy.readUInt32BE(16),width);
    const h = 11*Math.min(16,Math.floor(width/44));
    assert.equal(copy.readUInt32BE(20),5+h);
    const types = [];
    for(let i=8;i<copy.length;){
      const end = i + copy.readUInt32BE(i)+12;
      types.push(copy.toString('latin1',i+4,i+8));
      assert.equal(crc32(copy.subarray(i+4,end-4)),copy.readUInt32BE(end-4));
      i=end;
    }
    assert.deepEqual(types,['IHDR','IDAT','IEND']);
    const raw = inflateSync(copy.subarray(41,-16));
    assert.deepEqual(raw.subarray(0,rows.length),rows);
    const extra = raw.subarray(rows.length);
    const stride = width*channels+1;
    assert.equal(extra.length,stride*h);
    for(let i=0;i<extra.length;i+=stride)assert.equal(extra[i],0);
    assert.equal(extra[1],80);
    assert.equal(extra[extra.length-stride+1],255);
    assert.equal(decode(extra,width,channels),code);
  }
});

test('copies vary for identical input and do not mutate the source',()=>{
  const {png}=example();
  const codes = new Set(Array.from({length:6},()=>proofCopy(png).code));
  assert.ok(codes.size>1);
  assert.deepEqual(png,example().png);
});

test('skip unsupported formats, excessive dimensions and byte limits without throwing',()=>{
  for (const params of [
    {width:179},{depth:16},{color:4},{color:3,before:[chunk('PLTE',Buffer.alloc(6))]},
    {color:2,before:[chunk('tRNS',Buffer.alloc(6))]},{interlace:1},
    {before:[chunk('tEXt',Buffer.from('metadata'))]},
    {width:180,height:8192,input:Buffer.alloc(1)},
    {width:8192,height:2000,input:Buffer.alloc(1)},
    {width:8192,height:3850,color:0,input:Buffer.alloc(1)},
    {input:Buffer.alloc(50)},{input:Buffer.alloc(5*(1+390*4),5)}
  ])assert.equal(proofCopy(example(params).png),null);
  const {png} = example();
  png[18]^=1;
  for(const value of [png,null,{},Buffer.alloc(0),Buffer.alloc(8*1024*1024+1)])assert.equal(proofCopy(value),null);
});

test('indexed copies preserve RGB and transparency at every packed depth with all five filters',()=>{
  const width=391, height=5; // Includes partial bytes at 1, 2 and 4 bits.
  for(const depth of [1,2,4,8]) {
    const count = 1 << depth;
    const palette = Buffer.from(Array.from({length:count*3},(_,i)=>(i*23+13)&255));
    const alpha = Buffer.from([0,107,223]).subarray(0,count-1);
    const stride = 1+Math.ceil(width*depth/8);
    const pixels = Buffer.alloc(height*stride);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
      const index=(x*13+y*37)%count;
      const bit=x*depth;
      pixels[y*stride+1+(bit>>3)] |= index << (8-depth-(bit&7));
    }
    const input = Buffer.alloc(pixels.length);
    for(let y=0;y<height;y++) {
      input[y*stride]=y;
      for(let col=1;col<stride;col++) {
        const i=y*stride+col, a=pixels[i-1], b=pixels[i-stride]??0, c=pixels[i-stride-1]??0;
        const distances=[Math.abs(b-c),Math.abs(a-c),Math.abs(a+b-2*c)];
        const prediction=[a,b,c][distances.indexOf(Math.min(...distances))];
        input[i]=pixels[i]-[0,a,b,Math.floor((a+b)/2),prediction][y];
      }
    }
    for(const transparent of [false,true]) {
      const before=[chunk('PLTE',palette)];
      if(transparent)before.push(chunk('tRNS',alpha));
      const {png}=example({width,height,color:3,depth,input,before});
      const original=Buffer.from(png);
      const {png:copy,code}=proofCopy(parsePayload(png,'get_screenshot','10:1').png);
      assert.deepEqual(original,png);
      assert.deepEqual(parsePayload(copy,'get_screenshot','10:1').png,copy);
      assert.equal(copy[24],8);
      assert.equal(copy[25],6);
      const raw=inflateSync(copy.subarray(41,-16));
      let p=0;
      for(let y=0;y<height;y++){
        assert.equal(raw[p++],0);
        for(let x=0;x<width;x++){
          const index=(x*13+y*37)%count;
          for(let c=0;c<3;c++)assert.equal(raw[p++],palette[index*3+c]);
          assert.equal(raw[p++],transparent ? alpha[index]??255 : 255);
        }
      }
      assert.equal(decode(raw.subarray(p),width,4),code);
    }
  }
});

test('optional truecolor palettes can be discarded while invalid palettes remain unsupported',()=>{
  const palette=chunk('PLTE',Buffer.alloc(6)), alpha=chunk('tRNS',Buffer.from([0,128]));
  for(const color of [2,6]) {
    const {png,rows}=example({color,before:[palette]});
    const copy=proofCopy(png).png;
    assert.equal(copy[25],color);
    assert.deepEqual(inflateSync(copy.subarray(41,-16)).subarray(0,rows.length),rows);
  }
  for(const before of [
    [], [palette,palette], [alpha,palette], [palette,alpha,alpha], [chunk('PLTE',Buffer.alloc(4))],
    [palette,chunk('tRNS',Buffer.alloc(3))], [palette,chunk('tRNS')], [chunk('PLTE',Buffer.alloc(9))]
  ]) {
    const input=Buffer.alloc(5*(1+Math.ceil(390/8)));
    assert.equal(proofCopy(example({color:3,depth:1,before,input}).png),null);
  }
  const bad=Buffer.alloc(5*(1+390));
  bad[1]=2;
  assert.equal(proofCopy(example({color:3,before:[palette],input:bad}).png),null);
  assert.equal(proofCopy(example({color:3,width:4096,height:4096,before:[palette],input:Buffer.alloc(1)}).png),null);
});

import {mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {reviewImages} from './inspect.mjs';
import {traceReader} from './spill.mjs';
import {parseViews} from './execution.mjs';
import {randomUUID} from 'node:crypto';

test('two different staged PNGs require independent visual receipts and never reveal the answer in the prompt',async t=>{
  const cwd=mkdtempSync(join(realpathSync.native(tmpdir()),'png-review-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const cfg={fileUrl:'https://www.figma.com/design/ExampleKey/Bridge-Design'};
  const args={nodeId:'10:1',sections:['10:3']};
  const originals=[example({width:390,height:844}).png,example({width:390,height:634}).png];
  const staged=new Map([['10:1',Buffer.from(originals[0])],['10:3',Buffer.from(originals[1])]]);
  async function verify(swap){
    async function runner(prompt,config,operation,signal,context){
      const receipts=JSON.parse(prompt.split('\nFiles: ')[1].split('\n')[0]);
      assert.equal(receipts.length,2);
      const events=traceReader({...context,config,operation});
      const conversation_id=randomUUID();
      const emit=event=>events.write(JSON.stringify({conversation_id,...event})+'\n');
      emit({event:'init',init:{cwd:context.cwd}});
      const views=[];
      for(const [i,{Path,nodeId,hasFooter}] of receipts.entries()){
        assert.equal(hasFooter,true);
        assert.equal(Path,join(context.cwd,nodeId.replace(':','-')+'.png'));
        const file=readFileSync(Path);
        const rows=inflateSync(file.subarray(41,41+file.readUInt32BE(33)));
        const code=decode(rows.subarray(-(1+390*4)*88),390,4);
        assert.equal(prompt.replaceAll(Path,'').includes('"code":"'+code+'"'),false);
        assert.deepEqual(Object.keys(receipts[i]).sort(),['Path','hasFooter','nodeId']);
        emit({event:'step_update',step_update:{conversation_id,step_index:i,state:'DONE',step_type:'tool',tool_name:'read_file',
          tool_info:{name:'read_file',parameters:{Path},output:file.length+' bytes'}}});
        views.push({nodeId,code,evidence:'A narrow gray region borders the top edge.'});
      }
      assert.notEqual(views[0].code,views[1].code);
      if(swap)[views[0].code,views[1].code]=[views[1].code,views[0].code];
      emit({event:'result',result:{conversation_id,status:'SUCCESS',response:{views}}});
      const r=events.finish();
      assert.equal(r.seen.size,0);
      return parseViews(r.out,config,r.seen,context.viewFiles,r.viewTrace);
    }
    const result=await reviewImages({staged,runner,cfg,op:'review',signal:new AbortController().signal,cwd,args});
    assert.deepEqual(readdirSync(cwd),[]);
    assert.deepEqual([...staged.values()],originals);
    return result;
  }
  const ok=await verify(false);
  assert.equal(ok.views.length,2);
  assert.deepEqual(ok.diagnostics,{'10:1':'viewed','10:3':'viewed'});
  const bad=await verify(true);
  assert.equal(bad.views.length,0);
  assert.deepEqual(bad.diagnostics,{'10:1':'proof_mismatch','10:3':'proof_mismatch'});
});
