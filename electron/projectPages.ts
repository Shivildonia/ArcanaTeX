import { PAGE_BYTES,PAGE_LINES } from './projectLimits';
import type { PageInfo,TextDocument } from './projectTypes';

type Boundary=Omit<PageInfo,'index'|'count'>;
type Metadata=Omit<TextDocument,'text'|'page'>;
export type StoredDocument={meta:Metadata;body?:Buffer;pages?:Boundary[];text?:string};
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
export async function buildPages(body:Buffer,bom:boolean,check:()=>void):Promise<Boundary[]>{
  const pages:Boundary[]=[];
  let pos=bom?3:0,line=1,mid=false;
  do{
    const start=pos,startLine=line,startsMidLine=mid;
    let cap=Math.min(start+PAGE_BYTES,body.length);
    if(cap<body.length){
      while(cap>start&&(body[cap]&0xc0)===0x80)cap--;
      if(body[cap-1]===13&&body[cap]===10)cap--;
      // Prefer a complete line when one ends in the latter half.
      for(let i=cap-1;i>=start+Math.floor(PAGE_BYTES/2);i--){
        if(body[i]===10||(body[i]===13&&body[i+1]!==10)){cap=i+1;break;}
      }
    }
    let breaks=0,lineStart=pos;
    while(pos<cap){
      const b=body[pos++];
      if(b===13){if(pos<cap&&body[pos]===10)pos++;breaks++;lineStart=pos;}
      else if(b===10){breaks++;lineStart=pos;}
      // Bound pathological single-line visual models too; never split a UTF-8 scalar.
      else if(pos-lineStart>=8192&&(pos===cap||(body[pos]&0xc0)!==0x80))break;
      if(breaks===PAGE_LINES)break;
    }
    line+=breaks;
    mid=pos<body.length&&pos>start&&body[pos-1]!==10&&body[pos-1]!==13;
    pages.push({startByte:start,endByte:pos,startLine,startsMidLine,endsMidLine:mid});
    if(pages.length%16===0){await new Promise<void>(resolve=>setImmediate(resolve));check();}
  }while(pos<body.length);
  return pages;
}
export function documentPage(doc:StoredDocument,index:number):TextDocument|null{
  if(!Number.isSafeInteger(index)||index<0)return null;
  if(!doc.pages||!doc.body)return index===0?{...doc.meta,text:doc.text??''}:null;
  const range=doc.pages[index];if(!range)return null;
  return {...doc.meta,text:decoder.decode(doc.body.subarray(range.startByte,range.endByte)),page:{...range,index,count:doc.pages.length}};
}
