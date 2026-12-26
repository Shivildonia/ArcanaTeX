import { createHash } from 'node:crypto';
import { LARGE_FILE_BYTES } from './projectLimits';
import type { TextDocument } from './projectTypes';

export const validHash=(s:unknown):s is string=>typeof s==='string'&&/^[A-F0-9]{64}$/.test(s);
export const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex').toUpperCase();
export const canEdit=(doc:Pick<TextDocument,'bytes'|'eol'|'page'>)=>!doc.page&&doc.bytes<LARGE_FILE_BYTES&&doc.eol!=='mixed'&&doc.eol!=='CR';

// Keep the exact BOM and the original uniform newline style. Monaco may use
// LF or CRLF internally; normalize once, never trim or silently replace data.
export function encodeDraft(meta:Pick<TextDocument,'bom'|'eol'>,input:unknown):Buffer {
  if(typeof input!=='string'||input.length>=LARGE_FILE_BYTES||meta.eol==='mixed'||meta.eol==='CR')throw Error('INVALID_DRAFT');
  const normalized=input.replace(/\r\n/g,'\n');
  if(/[\x00-\x08\x0b\x0d-\x1f]/.test(normalized)||(!meta.bom&&normalized.startsWith('\ufeff')))throw Error('INVALID_DRAFT');
  let lines=1,len=0;
  for(let i=0;i<normalized.length;i++){
    if(normalized.charCodeAt(i)===10){lines++;len=0;}else len++;
    if(lines>200000||len>100000)throw Error('READ_ONLY_LARGE');
  }
  const text=meta.eol==='CRLF'?normalized.replace(/\n/g,'\r\n'):normalized;
  const bytes=Buffer.from((meta.bom?'\ufeff':'')+text,'utf8');
  // Buffer's UTF-8 conversion replaces unpaired surrogate code units; reject
  // rather than silently corrupting an input string.
  if(bytes.toString('utf8')!==(meta.bom?'\ufeff':'')+text)throw Error('INVALID_DRAFT');
  if(bytes.length>=LARGE_FILE_BYTES)throw Error('READ_ONLY_LARGE');
  return bytes;
}
export function decodeDraft(bytes:Buffer,expected:unknown):string{
  if(bytes.length>=LARGE_FILE_BYTES||!validHash(expected)||digest(bytes)!==expected)throw Error('INVALID_RESPONSE');
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
