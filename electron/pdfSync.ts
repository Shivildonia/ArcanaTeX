import path from 'node:path';
import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import type {PdfSource, PdfPoint} from './buildTypes';
export const SYNC_MAX=12*1048576;
type Anchor={file:string;line:number;page:number;x:number;y:number;w:number;h:number;kind:'word'|'box'};
export type SyncIndex={files:[string,string][];anchors:Anchor[]};
const hashPattern=/^[A-F0-9]{64}$/;
const validFile=(s:string)=>s.length<=1024&&/\.tex$/i.test(s)&&s.split('/').every(x=>!!x&&x!=='.'&&x!=='..'&&!/[\\:*?"<>|\x00-\x1f]/.test(x));
// Input names are compared to the exact snapshot inventory, never opened.
// Numeric positions are TeX scaled points converted to PDF points (top-left).
export function parseSync(text:string,source:string,files:ReadonlyMap<string,string>):SyncIndex{
  if(text.length>SYNC_MAX||!text.startsWith('SyncTeX Version:1'))throw Error('SYNC_LIMIT');
  const tags=new Map<number,string>(),inputs=new Map<number,string>(),known=new Map([...files].filter(([f,h])=>validFile(f)&&hashPattern.test(h)).map(([f])=>[f.toLowerCase(),f]));
  const root=path.resolve(source).toLowerCase()+path.sep;let unit=1,mag=1000,xoff=0,yoff=0,page=0,content=false;const anchors:Anchor[]=[];
  for(const row of text.split(/\r?\n/)){
    if(row.length>8192)continue;
    // TeX can open an input after the first shipped page. Input records are
    // therefore valid throughout Content, not just in the preamble.
    if(row.startsWith('Postamble:'))break;
    const input=/^Input:(\d+):(.+)$/.exec(row);
    if(input){
      const tag=Number(input[1]),name=input[2];
      if(!Number.isSafeInteger(tag)||tag<1||tag>10000000)throw Error('SYNC_FORMAT');
      const previous=inputs.get(tag);
      if(previous!==undefined&&previous!==name)throw Error('SYNC_FORMAT');
      if(!inputs.has(tag)&&inputs.size>=10000)throw Error('SYNC_LIMIT');
      inputs.set(tag,name);
      if(name.includes('\0')||name.includes(':',2)&&!path.isAbsolute(name))continue;
      const full=path.resolve(source,name);if(!full.toLowerCase().startsWith(root))continue;
      const rel=path.relative(source,full).replace(/\\/g,'/'),f=known.get(rel.toLowerCase());
      if(f)tags.set(tag,f);continue;
    }
    if(!content){
      const param=/^(Unit|Magnification|X Offset|Y Offset):(-?\d+)$/.exec(row);if(param){const v=Number(param[2]);if(!Number.isSafeInteger(v)||Math.abs(v)>1e9)throw Error('SYNC_FORMAT');if(param[1]==='Unit')unit=v;else if(param[1]==='Magnification')mag=v;else if(param[1]==='X Offset')xoff=v;else yoff=v;}
      if(row==='Content:'){if(unit<=0||mag<=0||unit>1000||mag>100000)throw Error('SYNC_FORMAT');content=true;}continue;}
    const sheet=/^\{(\d+)$/.exec(row);if(sheet){page=Number(sheet[1]);continue;}if(/^\}\d+$/.test(row)){page=0;continue;}
    if(page<1||page>10000)continue;const match=/^([x(h])([0-9]+),([0-9]+)(?:,[0-9]+)?:(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?$/.exec(row);if(!match)continue;
    const file=tags.get(Number(match[2])),line=Number(match[3]);if(!file||!Number.isSafeInteger(line)||line<1||line>10000000)continue;
    const scale=unit*mag/1000/(65536*72.27/72);const x=(Number(match[4])+xoff)*scale,y=(Number(match[5])+yoff)*scale,w=Math.abs(Number(match[6]??0)*scale),h=Math.abs(Number(match[7]??0)*scale);const kind=match[1]==='x'?'word':'box';
    if(![x,y,w,h].every(Number.isFinite)||x<0||y<0||x>20000||y>20000||w>20000||h>300||kind==='box'&&(w<1||h<1))continue;
    if(anchors.length>=100000)throw Error('SYNC_LIMIT');anchors.push({file,line,page,x,y,w,h,kind});
  }
  if(!anchors.length)throw Error('SYNC_EMPTY');const used=new Set(anchors.map(a=>a.file));return {files:[...files].filter(([f])=>used.has(f)),anchors};
}
export async function decompressSync(buffer:Buffer){const raw=await promisify(gunzip)(buffer,{maxOutputLength:SYNC_MAX});return new TextDecoder('utf-8',{fatal:true}).decode(raw);}
export function decodeIndex(raw:Buffer):SyncIndex{if(raw.length>SYNC_MAX)throw Error('SYNC_LIMIT');const v=JSON.parse(raw.toString('utf8')) as SyncIndex;if(!Array.isArray(v.files)||v.files.length>10000||!Array.isArray(v.anchors)||v.anchors.length>100000||!v.files.every(a=>Array.isArray(a)&&a.length===2&&typeof a[0]==='string'&&validFile(a[0])&&hashPattern.test(a[1])))throw Error('SYNC_INVALID');const map=new Map(v.files);if(map.size!==v.files.length||!v.anchors.every(a=>a&&map.has(a.file)&&Number.isSafeInteger(a.line)&&a.line>0&&a.line<=10000000&&Number.isSafeInteger(a.page)&&a.page>0&&a.page<=10000&&[a.x,a.y,a.w,a.h].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=20000)&&['word','box'].includes(a.kind)))throw Error('SYNC_INVALID');return v;}
export function inverse(index:SyncIndex,page:number,x:number,y:number):PdfSource|null{
  let best:Anchor|undefined,score=Infinity;
  for(const a of index.anchors){if(a.page!==page)continue;const dy=a.kind==='box'?Math.max(0,a.y-a.h-y,y-a.y-3):Math.abs(y-a.y+3);const dx=a.kind==='box'?Math.max(0,a.x-x,x-a.x-a.w):Math.abs(x-a.x);if(dy>14||dx>64)continue;const cost=dy*4+dx+(a.kind==='box'?12+Math.min(40,a.w/15):0);if(cost<score){score=cost;best=a;}}
  return best?{relative:best.file,line:best.line,sha256:new Map(index.files).get(best.file)!}:null;
}
export function forward(index:SyncIndex,relative:string,line:number):PdfPoint|null{
  // TeX may attach positions to the final line of a paragraph or float. Never
  // guess remotely related lines. Prefer exact and then a bounded nearby hit.
  let best:Anchor|undefined,rank=Infinity;for(const a of index.anchors){if(a.file!==relative)continue;const diff=Math.abs(a.line-line);if(diff>4)continue;const s=diff*100+(a.kind==='box'?0:1);if(s<rank){best=a;rank=s;}}
  return best?{page:best.page,x:best.x,y:Math.max(0,best.y-(best.h||8)),approximate:best.line!==line}:null;
}
