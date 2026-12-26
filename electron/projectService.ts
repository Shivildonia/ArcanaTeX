import path from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir,writeFile } from 'node:fs/promises';
import type { EntryKind, ProjectEntry, ProjectInfo, ProjectResult, TextDocument, SaveReceipt, BackupVersion, RecoveryDraft, ImageTrashEntry, ImageImportResult } from './projectTypes';
import { canEdit, encodeDraft, decodeDraft, digest, validHash } from './projectWrites';
import {MAX_FILE_BYTES,LARGE_FILE_BYTES,MAX_HEADER_BYTES,MAX_SESSION_BYTES,MAX_DOCUMENTS} from './projectLimits';
import {buildPages,documentPage,type StoredDocument} from './projectPages';
import {rasterInfo} from './sidebarImage';
import type {SidebarImage} from './sidebarTypes';

const MAX_ENTRIES=2000, MAX_IDS=10000, MAX_DEPTH=32;
const ids=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const imageName=(name:string)=>safeName(name)&&/\.(png|jpe?g|webp|pdf|eps|svg|gif|bmp|tiff?)$/i.test(name);
const imagePart=(name:string)=>safeName(name)&&!/^(?:\.git|\.svn|\.hg|node_modules|arcanatex-result)$/i.test(name);
const identity=(v:unknown):v is string=>typeof v==='string'&&/^[A-F0-9]{8}:[A-F0-9]{16}$/.test(v);
const trashId=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
type TrashRecord=ImageTrashEntry&{parts:string[]};
type NativeEntry={name:string;kind:EntryKind;size:number};
type EntryRecord={entry:ProjectEntry;parts:string[]};
type Session={id:string;rootPath:string;rootId:string;root:ProjectEntry;records:Map<string,EntryRecord>;byPath:Map<string,string>;documents:Map<string,StoredDocument>;epochs:Map<string,number>};
type NativeResponse={ok:true;rootId:string;value:unknown;body:Buffer};
type NativeRequest={root:string;op:string;parts:string[];rootId?:string;approvedVersion?:unknown;expectedSha256?:unknown;version?:unknown;sourcePath?:string;newName?:string;parentIdentity?:string;fileIdentity?:string};
export class ProjectError extends Error { constructor(readonly code:string){super(code);} }
const fail=(code:string):never=>{throw new ProjectError(code);};
const record=(value:unknown):Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:fail('INVALID_RESPONSE');
const validId=(value:unknown):value is string=>typeof value==='string'&&ids.test(value);
const safeName=(name:string)=>name.length>0&&name.length<=255&&name!=='.'&&name!=='..'&&!/[\\/:*?"<>|\x00-\x1f\x7f]/.test(name)&&!/[. ]$/.test(name)&&!(/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/i.test(name.split('.')[0].trimEnd()));
const errors=new Set(['ACCESS_DENIED','LINK_OR_OFFLINE','WRONG_TYPE','HARD_LINK','PATH_UNVERIFIED','PATH_CHANGED','INVALID_NAME','OPEN_REFUSED','LIST_REFUSED','LIST_INVALID','TOO_MANY_ENTRIES','FILE_TOO_LARGE','FILE_CHANGED','INVALID_UTF8','BINARY_CONTENT','INVALID_REQUEST','LOCAL_ROOT_REQUIRED','LOCAL_FIXED_DRIVE_REQUIRED','DEPTH_LIMIT','INVALID_ROOT','UNSUPPORTED_FILE','ROOT_CHANGED','READ_REFUSED','PROJECT_ROOT_DENIED','STATE_ROOT_UNAVAILABLE']);
function toResult<T>(error:unknown):ProjectResult<T>{return {status:'error',code:error instanceof ProjectError?error.code:'READ_REFUSED'};}
function language(name:string):TextDocument['language']{return /\.bib$/i.test(name)?'bib':/\.(tex|sty|cls)$/i.test(name)?'tex':'plain';}
for(const code of ['READ_ONLY_LARGE','INVALID_DRAFT','SAVE_VERIFY_FAILED','SAVE_REPLACE_REFUSED','SAVE_UNCERTAIN','SPECIAL_FILE_METADATA','SECURITY_METADATA_UNVERIFIED'])errors.add(code); for(const code of ['IMAGE_SOURCE_DENIED','INVALID_IMAGE'])errors.add(code);
function runNative(executable:string, request:NativeRequest,input?:Buffer):Promise<NativeResponse>{
  return new Promise((resolve,reject)=>{
    // Fixed executable, no shell, no selected path in argv. Stream only a
    // bounded header and the exact validated body, avoiding a second 64 MiB concat.
    // Root is supplied only by Main's dialog or the current opaque-ID session.
    // The independent helper rejects a request whose root differs from this grant.
    const env={...process.env};
    for(const key of Object.keys(env))if(key.toUpperCase()==='ARCANA_APPROVED_PROJECT_ROOT')delete env[key];
    env.ARCANA_APPROVED_PROJECT_ROOT=request.root;
    for(const key of Object.keys(env))if(key.toUpperCase()==='ARCANA_APPROVED_IMAGE_SOURCE')delete env[key];
    if(request.op==='image-add'&&request.sourcePath)env.ARCANA_APPROVED_IMAGE_SOURCE=request.sourcePath;
    const child=spawn(executable,[],{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],env});
    let settled=false,header:Record<string,unknown>|null=null,headerSize=0,parts:Buffer[]=[],body:Buffer=Buffer.alloc(0),received=0;
    const timeout=setTimeout(()=>abort(new ProjectError('HELPER_FAILED')),30000);
    function abort(error:unknown){if(settled)return;settled=true;clearTimeout(timeout);child.kill();reject(error instanceof ProjectError?error:new ProjectError('INVALID_RESPONSE'));}
    child.on('error',()=>abort(new ProjectError('HELPER_FAILED')));
    child.stderr.resume();
    child.stdout.on('error',()=>abort(new ProjectError('HELPER_FAILED')));
    child.stdout.on('data',(chunk:Buffer)=>{
      if(settled)return;
      try{
        let tail=chunk;
        if(!header){
          const split=chunk.indexOf(10),piece=split<0?chunk:chunk.subarray(0,split);
          headerSize+=piece.length;if(headerSize>MAX_HEADER_BYTES)fail('INVALID_RESPONSE');parts.push(piece);
          if(split<0)return;
          header=record(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts,headerSize))));parts=[];
          tail=chunk.subarray(split+1);
          if(header.ok===true&&Array.isArray(header.value)===false&&record(header.value).requiresApproval===false){
            const size=record(header.value).bytes;
            const cap=request.op==='sidebar-text'?16*1048576-1:request.op==='sidebar-image'?8*1048576:MAX_FILE_BYTES;
            if(typeof size!=='number'||!Number.isSafeInteger(size)||size<0||size>cap)fail('INVALID_RESPONSE');
            body=Buffer.allocUnsafe(size as number);
          }
        }
        if(received+tail.length>body.length)fail('INVALID_RESPONSE');
        tail.copy(body,received);received+=tail.length;
      }catch(error){abort(error);}
    });
    child.once('close',code=>{
      if(settled)return;
      if(code!==0){abort(new ProjectError('HELPER_FAILED'));return;}
      try{
        if(!header||received!==body.length)fail('INVALID_RESPONSE');
        const response=header!;
        if(response.ok!==true)fail(typeof response.code==='string'&&errors.has(response.code)?response.code:'READ_REFUSED');
        if(typeof response.rootId!=='string'||!/^[A-F0-9]{8}:[A-F0-9]{16}$/.test(response.rootId))fail('INVALID_RESPONSE');
        settled=true;clearTimeout(timeout);resolve({ok:true,rootId:response.rootId as string,value:response.value,body});
      }catch(error){abort(error);}
    });
    child.stdin?.on('error',()=>{});
    child.stdin?.write(JSON.stringify({...request,bodyBytes:input?.length??0})+'\n','utf8');
    child.stdin?.end(input);
  });
}
function parseEntries(value:unknown):NativeEntry[]{
  if(!Array.isArray(value)||value.length>MAX_ENTRIES)fail('INVALID_RESPONSE');
  return (value as unknown[]).map(item=>{
    const e=record(item), kind=e.kind;
    if(typeof e.name!=='string'||e.name.length>255||!['directory','text','binary','blocked'].includes(String(kind))||typeof e.size!=='number'||!Number.isSafeInteger(e.size)||e.size<0)fail('INVALID_RESPONSE');
    if(kind!=='blocked'&&!safeName(e.name as string))fail('INVALID_RESPONSE');
    return {name:e.name as string,kind:kind as EntryKind,size:e.size as number};
  });
}

// The dialog is the only caller of open. Do not normalize traversal, device
// paths, UNC, or a drive root into seemingly legitimate project paths.
const managedNames=['app','development','backups','recovery','workspace','config','project_idea'];
function overlaps(a:string,b:string){a=a.toUpperCase().replace(/\\+$/,'');b=b.toUpperCase().replace(/\\+$/,'');return a===b||a.startsWith(b+'\\')||b.startsWith(a+'\\');}
function selectedRoot(selected:string,storageRoot:string):string{
  if(typeof selected!=='string'||selected.length>1024||!(/^[A-Za-z]:\\[^\\]/.test(selected))||selected[0].toUpperCase()==='G')fail('LOCAL_ROOT_REQUIRED');
  const parts=selected.slice(3).split('\\');
  if(parts.length>MAX_DEPTH||parts.some(part=>!safeName(part)))fail('INVALID_ROOT');
  if(managedNames.some(name=>overlaps(selected,path.join(storageRoot,name))))fail('PROJECT_ROOT_DENIED');
  return selected;
}
export class ProjectService {
  private sidebarReading=false;
  sidebarSession(id:unknown){try{this.getSession(id);return true;}catch{return false;}}
  async sidebarRead(projectId:unknown,entryId:unknown,image:boolean):Promise<ProjectResult<SidebarImage|string>>{
    if(this.sidebarReading)return {status:'error',code:'BUSY'};
    this.sidebarReading=true;
    try{
      const s=this.getSession(projectId),e=this.getEntry(s,entryId,image?'binary':'text');
      const cap=image?8*1048576:16*1048576-1;
      if(e.entry.bytes>cap)fail('FILE_TOO_LARGE');
      if(image&&!/\.(png|jpe?g|webp)$/i.test(e.entry.name))fail('UNSUPPORTED_FILE');
      const r=await this.invoke({op:image?'sidebar-image':'sidebar-text',root:s.rootPath,rootId:s.rootId,parts:e.parts});
      const v=record(r.value);
      if(this.session!==s)fail('STALE_PROJECT');
      if(r.rootId!==s.rootId||v.requiresApproval!==false||v.bytes!==r.body.length||r.body.length>cap||!validHash(v.sha256)||digest(r.body)!==v.sha256)fail('INVALID_RESPONSE');
      if(image){const info=rasterInfo(r.body,e.entry.name);if(!info)fail('UNSUPPORTED_FILE');return {status:'ok',value:{...info!,bytes:new Uint8Array(r.body)}};}
      let str:string;try{str=new TextDecoder('utf-8',{fatal:true}).decode(r.body);}catch{return {status:'error',code:'INVALID_UTF8'};}
      if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(str))fail('BINARY_CONTENT');
      return {status:'ok',value:str.replace(/\r\n?/g,'\n')};
    }catch(error){return toResult(error);}finally{this.sidebarReading=false;}
  }
  private imageRevision=0;
  // All image mutations use the same exclusive write gate as text saves/build
  // snapshots. Only picker/drop grants supplied by Main can reach image-add.
  private imageEntry(s:Session,id:unknown,kind:'binary'|'directory'){
    const e=this.getEntry(s,id,kind);if(!e.parts.every(imagePart)||kind==='binary'&&!imageName(e.entry.name))fail('UNSUPPORTED_FILE');return e;
  }
  private async imageInvoke(s:Session,op:string,parts:string[],extra:Partial<NativeRequest>={}){
    const r=await this.invoke({...extra,op,root:s.rootPath,rootId:s.rootId,parts});if(this.session!==s||r.rootId!==s.rootId||r.body.length)fail('STALE_PROJECT');return r.value;
  }
  async imageFolder(pid:unknown,id:unknown){
    try{const s=this.getSession(pid),e=this.imageEntry(s,id,'directory'),v=record(await this.imageInvoke(s,'image-folder',e.parts));if(!identity(v.identity))fail('INVALID_RESPONSE');return {status:'ok',value:{identity:v.identity as string,relative:e.entry.relative||'.'}} as const;}catch(error){return toResult<{identity:string;relative:string}>(error);}
  }
  async imageInspect(pid:unknown,id:unknown):Promise<ProjectResult<{relative:string;identity:string;sha256:string}>>{
    try{const s=this.getSession(pid),e=this.imageEntry(s,id,'binary'),v=record(await this.imageInvoke(s,'image-stat',e.parts));if(!identity(v.identity)||!validHash(v.sha256))fail('INVALID_RESPONSE');return {status:'ok',value:{relative:e.entry.relative,identity:v.identity as string,sha256:v.sha256 as string}};}catch(error){return toResult(error);}
  }
  private async imageWrite<T>(pid:unknown,action:(s:Session)=>Promise<T>):Promise<ProjectResult<T>>{
    if(this.opening||this.writing||this.reading||this.snapshotting)return {status:'error',code:'BUSY'};
    this.writing=true;this.imageRevision++;
    try{return {status:'ok',value:await action(this.getSession(pid))};}catch(error){return toResult(error);}finally{this.imageRevision++;this.writing=false;}
  }
  private forgetImage(s:Session,e:EntryRecord){s.records.delete(e.entry.id);s.byPath.delete(JSON.stringify(e.parts));}
  async imageImport(pid:unknown,id:unknown,parentIdentity:string,paths:string[]):Promise<ProjectResult<ImageImportResult[]>>{
    return this.imageWrite(pid,async s=>{
      const dir=this.imageEntry(s,id,'directory');if(!identity(parentIdentity)||!Array.isArray(paths)||paths.length<1||paths.length>32)fail('INVALID_REQUEST');
      const result:ImageImportResult[]=[];
      for(const full of paths){
        const name=typeof full==='string'?path.win32.basename(full):'';
        try{if(!imageName(name)||!/^\p{L}:\\/u.test(full)||full.length>1024)fail('INVALID_NAME');
          await this.imageInvoke(s,'image-add',[...dir.parts,name],{sourcePath:full,parentIdentity});result.push({name,ok:true});
        }catch(e){result.push({name,ok:false,code:e instanceof ProjectError?e.code:'READ_REFUSED'});}
      }return result;
    });
  }
  async imageChange(pid:unknown,id:unknown,expected:{identity:string;sha256:string},newName?:unknown):Promise<ProjectResult<null>>{
    return this.imageWrite(pid,async s=>{
      const e=this.imageEntry(s,id,'binary');if(!identity(expected.identity)||!validHash(expected.sha256))fail('INVALID_REQUEST');
      if(newName!==undefined&&(typeof newName!=='string'||!imageName(newName)||path.extname(newName).toLowerCase()!==path.extname(e.entry.name).toLowerCase()||newName.toLowerCase()===e.entry.name.toLowerCase()))fail('INVALID_NAME');
      await this.imageInvoke(s,newName===undefined?'image-delete':'image-rename',e.parts,{expectedSha256:expected.sha256,fileIdentity:expected.identity,newName:newName as string|undefined});
      this.forgetImage(s,e);return null;
    });
  }
  private async trashRecords(s:Session):Promise<TrashRecord[]>{
    const result=await this.imageInvoke(s,'image-trash-list',[]);if(!Array.isArray(result)||result.length>2000)fail('INVALID_RESPONSE');
    return (result as unknown[]).map(row=>{const r=record(row),parts=r.parts;if(!trashId(r.id)||!Array.isArray(parts)||!parts.length||parts.length>MAX_DEPTH||!parts.every(p=>typeof p==='string'&&imagePart(p))||!imageName(parts.at(-1))||r.relative!==parts.join('/')||typeof r.bytes!=='number'||!Number.isSafeInteger(r.bytes)||r.bytes<1||r.bytes>MAX_FILE_BYTES||typeof r.created!=='string')return fail('INVALID_RESPONSE');return {id:r.id as string,relative:r.relative as string,parts:parts as string[],bytes:r.bytes as number,created:r.created as string};});
  }
  async imageTrash(pid:unknown):Promise<ProjectResult<ImageTrashEntry[]>>{
    try{return {status:'ok',value:(await this.trashRecords(this.getSession(pid))).map(({parts,...e})=>e).sort((a,b)=>b.created.localeCompare(a.created))};}catch(e){return toResult(e);}
  }
  async imageRestore(pid:unknown,id:unknown):Promise<ProjectResult<null>>{
    return this.imageWrite(pid,async s=>{if(!trashId(id))fail('INVALID_REQUEST');const entry=(await this.trashRecords(s)).find(e=>e.id===id);if(!entry)fail('INVALID_ENTRY');await this.imageInvoke(s,'image-restore',entry!.parts,{version:id});return null;});
  }
  private session:Session|null=null;
  private opening=false;
  private snapshotting=false;
  private ongoing=0;
  private reading=false;
  private writing=false;
  private checking=false;
  constructor(private readonly helper:string,private readonly storageRoot:string,private readonly approveLarge: (entry:ProjectEntry,bytes:number)=>Promise<boolean>=async()=>false){}
  private async invoke(request:NativeRequest,input?:Buffer){
    if(this.ongoing>=4)fail('BUSY');this.ongoing++;
    try{return await runNative(this.helper,request,input);}finally{this.ongoing--;}
  }
  private getSession(projectId:unknown):Session{
    if(!validId(projectId)||!this.session||this.session.id!==projectId)fail('STALE_PROJECT');
    return this.session!;
  }
  private getEntry(session:Session,entryId:unknown,kind:EntryKind):EntryRecord{
    if(!validId(entryId))fail('INVALID_REQUEST');
    const item=session.records.get(entryId as string);if(!item||item.entry.kind!==kind)fail('INVALID_ENTRY');return item!;
  }
  private entries(session:Session, parent:EntryRecord, value:unknown):ProjectEntry[]{
    const entries=parseEntries(value), result:ProjectEntry[]=[];
    for(const item of entries){
      if(parent.parts.length>=MAX_DEPTH)fail('DEPTH_LIMIT');
      const parts=[...parent.parts,item.name], relative=parts.join('/');
      // A length-framed JSON key preserves case and avoids collisions from hostile names.
      const key=JSON.stringify(parts); const old=session.byPath.get(key); let id=old;
      if(!id){if(session.records.size>=MAX_IDS)fail('TOO_MANY_ENTRIES');id=randomUUID();session.byPath.set(key,id);}
      const entry:ProjectEntry={id,name:item.name.replace(/[\x00-\x1f\x7f]/g,'�'),relative:relative.replace(/[\x00-\x1f\x7f]/g,'�'),kind:item.kind,bytes:item.size};
      session.records.set(id,{entry,parts});result.push(entry);
    }
    return result.sort((a,b)=>(a.kind==='directory'?0:1)-(b.kind==='directory'?0:1)||a.name.localeCompare(b.name,'ja'));
  }
  async open(selected:string,expectedRootId?:string):Promise<ProjectResult<ProjectInfo>>{
    if(this.opening||this.writing||this.snapshotting)return {status:'error',code:'BUSY'};this.opening=true;
    try{
      // No filesystem access until the native fixed-drive and handle checks.
      const rootPath=selectedRoot(selected,this.storageRoot);
      const response=await this.invoke({op:'open',root:rootPath,parts:[]});
      if(response.body.length!==0)fail('INVALID_RESPONSE');
      if(expectedRootId!==undefined&&response.rootId!==expectedRootId)fail('ROOT_CHANGED');
      const root:ProjectEntry={id:randomUUID(),name:path.basename(rootPath!),relative:'',kind:'directory',bytes:0};
      const next:Session={id:randomUUID(),rootPath:rootPath!,rootId:response.rootId,root,records:new Map(),byPath:new Map(),documents:new Map(),epochs:new Map()};
      const rootRecord={entry:root,parts:[]};next.records.set(root.id,rootRecord);
      const entries=this.entries(next,rootRecord,response.value);
      this.session=next;return {status:'ok',value:{id:next.id,name:root.name,root,entries,writable:true}};
    }catch(error){return toResult(error);}finally{this.opening=false;}
  }
  async list(projectId:unknown,entryId:unknown):Promise<ProjectResult<ProjectEntry[]>>{
    try{
      const s=this.getSession(projectId),item=this.getEntry(s,entryId,'directory'),revision=this.imageRevision;
      const r=await this.invoke({op:'list',root:s.rootPath,rootId:s.rootId,parts:item.parts});
      if(r.body.length!==0)fail('INVALID_RESPONSE');
      if(this.session!==s||r.rootId!==s.rootId||revision!==this.imageRevision)fail('STALE_PROJECT');
      return {status:'ok',value:this.entries(s,item,r.value)};
    }catch(error){return toResult(error);}
  }
  async read(projectId:unknown,entryId:unknown):Promise<ProjectResult<TextDocument>>{
    if(this.reading||this.writing||this.snapshotting)return {status:'error',code:'BUSY'};
    this.reading=true;
    try{
      const s=this.getSession(projectId),item=this.getEntry(s,entryId,'text');
      const id=item.entry.id,epoch=s.epochs.get(id)??0;
      const existing=s.documents.get(id);
      if(existing)return {status:'ok',value:documentPage(existing,0)!};
      const checkCurrent=()=>{if(this.session!==s||(s.epochs.get(id)??0)!==epoch)fail('STALE_PROJECT');};
      const checkBudget=(bytes:number)=>{if(s.documents.size>=MAX_DOCUMENTS||[...s.documents.values()].reduce((n,d)=>n+d.meta.bytes,0)+bytes>MAX_SESSION_BYTES)fail('SESSION_LIMIT');};
      checkBudget(0);
      const request={op:'read',root:s.rootPath,rootId:s.rootId,parts:item.parts};
      let r=await this.invoke(request);
      checkCurrent();if(r.rootId!==s.rootId)fail('STALE_PROJECT');
      let v=record(r.value);
      let approved=false;
      if(v.requiresApproval===true){
        if(r.body.length!==0||typeof v.bytes!=='number'||!Number.isInteger(v.bytes)||v.bytes<LARGE_FILE_BYTES||v.bytes>MAX_FILE_BYTES||typeof v.version!=='string'||!/^[A-F0-9]{8}:[A-F0-9]{16}:[0-9]{1,9}:[A-F0-9]{16}$/.test(v.version))fail('INVALID_RESPONSE');
        checkBudget(v.bytes as number);
        if(!await this.approveLarge(item.entry,v.bytes as number))return {status:'cancelled'};
        checkCurrent();
        approved=true;r=await this.invoke({...request,approvedVersion:v.version});
        checkCurrent();if(r.rootId!==s.rootId)fail('STALE_PROJECT');v=record(r.value);
      }
      if(v.requiresApproval!==false||typeof v.bytes!=='number'||!Number.isInteger(v.bytes)||v.bytes<0||v.bytes>MAX_FILE_BYTES||r.body.length!==v.bytes||(!approved&&v.bytes>=LARGE_FILE_BYTES)||typeof v.bom!=='boolean'||!['LF','CRLF','CR','mixed','none'].includes(String(v.eol))||typeof v.sha256!=='string'||!/^[A-F0-9]{64}$/.test(v.sha256)||typeof v.lines!=='number'||!Number.isSafeInteger(v.lines)||v.lines<1||v.lines>v.bytes+1||typeof v.maxLine!=='number'||!Number.isSafeInteger(v.maxLine)||v.maxLine<0||v.maxLine>v.bytes)fail('INVALID_RESPONSE');
      const hash=createHash('sha256');
      for(let offset=0;offset<r.body.length;offset+=1024*1024*4){
        hash.update(r.body.subarray(offset,offset+1024*1024*4));
        if(r.body.length>=LARGE_FILE_BYTES){await new Promise<void>(resolve=>setImmediate(resolve));checkCurrent();}
      }
      if(hash.digest('hex').toUpperCase()!==v.sha256)fail('INVALID_RESPONSE');
      const bom=r.body.length>=3&&r.body[0]===0xef&&r.body[1]===0xbb&&r.body[2]===0xbf;if(bom!==v.bom)fail('INVALID_RESPONSE');
      checkBudget(v.bytes as number);
      const meta={projectId:s.id,fileId:id,bytes:v.bytes as number,bom,eol:v.eol as TextDocument['eol'],sha256:v.sha256 as string,language:language(item.entry.name)};
      const paged=meta.bytes>=LARGE_FILE_BYTES||Number(v.maxLine)>100000||Number(v.lines)>200000;
      const editable=!paged&&meta.eol!=='CR'&&meta.eol!=='mixed';
      const doc:StoredDocument=paged?{meta:{...meta,editable:false},body:r.body,pages:await buildPages(r.body,bom,checkCurrent)}:{meta:{...meta,editable},text:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(r.body.subarray(bom?3:0))};
      checkCurrent();checkBudget(meta.bytes);
      s.documents.set(id,doc);
      return {status:'ok',value:documentPage(doc,0)!};
    }catch(error){return toResult(error);}finally{this.reading=false;}
  }
  async checkText(projectId:unknown,entryId:unknown):Promise<ProjectResult<'unchanged'|'changed'|'unavailable'>>{
    if(this.checking||this.ongoing||this.reading||this.writing||this.snapshotting||this.opening)return {status:'error',code:'BUSY'};
    this.checking=true;
    try{
      const s=this.getSession(projectId),item=this.getEntry(s,entryId,'text'),id=item.entry.id,original=s.documents.get(id);
      if(!original)fail('INVALID_ENTRY');
      let result:'unchanged'|'changed'|'unavailable'='unavailable';
      try{const r=await this.invoke({op:'check-text',root:s.rootPath,rootId:s.rootId,parts:item.parts}),v=record(r.value);
        if(r.rootId!==s.rootId||r.body.length!==0||!validHash(v.sha256)||typeof v.size!=='number'||!Number.isSafeInteger(v.size)||v.size<0||v.size>MAX_FILE_BYTES)fail('INVALID_RESPONSE');
        result=v.sha256===original!.meta.sha256&&v.size===original!.meta.bytes?'unchanged':'changed';
      }catch(e){if(e instanceof ProjectError&&['BUSY','HELPER_FAILED','INVALID_RESPONSE'].includes(e.code))return toResult(e);}
      if(this.session!==s||s.documents.get(id)!==original||this.writing||this.snapshotting)fail('STALE_PROJECT');
      return {status:'ok',value:result};
    }catch(error){return toResult(error);}finally{this.checking=false;}
  }
  page(projectId:unknown,entryId:unknown,index:unknown):ProjectResult<TextDocument>{
    try{const s=this.getSession(projectId),item=this.getEntry(s,entryId,'text'),doc=s.documents.get(item.entry.id);
      if(!doc||!doc.pages||typeof index!=='number')return {status:'error',code:'INVALID_ENTRY'};
      const value=documentPage(doc,index);return value?{status:'ok',value}:{status:'error',code:'INVALID_REQUEST'};
    }catch(error){return toResult(error);}
  }
  release(projectId:unknown,entryId:unknown):ProjectResult<null>{
    try{if(this.writing)fail('BUSY');const s=this.getSession(projectId),item=this.getEntry(s,entryId,'text'),id=item.entry.id;s.documents.delete(id);s.epochs.set(id,(s.epochs.get(id)??0)+1);return {status:'ok',value:null};}catch(error){return toResult(error);}
  }
  close(projectId:unknown):ProjectResult<null>{try{this.getSession(projectId);if(this.opening||this.writing||this.snapshotting)fail('BUSY');this.session=null;return {status:'ok',value:null};}catch(error){return toResult(error);}}

  // Main-only: access raw bytes through the existing handle-relative native
  // reader. No snapshot file path or raw-file capability crosses the preload.
  async buildSnapshot(projectId:unknown,main:unknown,destination:string,cancelled:()=>boolean){
    if(this.opening||this.writing||this.reading||this.snapshotting)fail('BUSY');
    this.snapshotting=true;
    try{
      const s=this.getSession(projectId),entry=this.getEntry(s,main,'text');
      const mainPath=entry.parts.join('/');
      if(!/\.tex$/i.test(mainPath))fail('INVALID_ENTRY');
      const files=new Map<string,string>(),rcs=new Map<string,{text:string,sha256:string}>();let bytes=0,skipped=0,count=0;
      const permitted=/\.(?:tex|bib|sty|cls|bst|cfg|def|fd|clo|ldf|dtx|ins|png|jpe?g|pdf|eps|ps|svg|tikz|csv|tsv|dat|txt|bbl|otf|ttf|tfm|map|enc|lua|ist|xdy)$/i;
      const check=()=>{if(cancelled())fail('CANCELLED');if(this.session!==s)fail('STALE_PROJECT');};
      const walk=async(parts:string[])=>{
        check();const listing=await this.invoke({op:'list',root:s.rootPath,rootId:s.rootId,parts});
        if(listing.rootId!==s.rootId||listing.body.length)fail('ROOT_CHANGED');
        // Small sibling inputs can be captured concurrently. Native handle
        // authorization, byte hashes and fresh snapshots remain mandatory.
        // Never start an unbounded pool or leave native reads after a failure.
        const pending:Promise<void>[]=[];let reserved=0;
        const drain=async()=>{const jobs=pending.splice(0);reserved=0;const results=await Promise.allSettled(jobs);const error=results.find(r=>r.status==='rejected');if(error?.status==='rejected')throw error.reason;};
        const capture=async(item:NativeEntry,child:string[],rel:string,dst:string,isRc:boolean)=>{
          check();const r=await this.invoke({op:'snapshot-read',root:s.rootPath,rootId:s.rootId,parts:child});check();
          const v=record(r.value);if(r.rootId!==s.rootId||v.requiresApproval!==false||v.bytes!==r.body.length||!validHash(v.sha256)||digest(r.body)!==v.sha256)fail('INVALID_RESPONSE');
          // Never accept a change in size between enumeration and capture.
          if(r.body.length!==item.size)fail('FILE_CHANGED');
          const hash=v.sha256 as string;bytes+=r.body.length;if(bytes>1024*1024*1024)fail('BUILD_SIZE_LIMIT');
          const id=s.byPath.get(JSON.stringify(child)),doc=id?s.documents.get(id):undefined;
          if(doc&&doc.meta.sha256!==hash)fail('FILE_CHANGED');
          files.set(rel,hash);
          if(isRc){if(parts.length===0){if(r.body.length>8192)fail('RC_TOO_LARGE');rcs.set(item.name.toLowerCase(),{text:new TextDecoder('utf-8',{fatal:true}).decode(r.body),sha256:hash});}return;}
          await writeFile(dst,r.body,{flag:'wx'});
        };
        try{for(const item of parseEntries(listing.value)){
          check();if(++count>MAX_IDS)fail('TOO_MANY_ENTRIES');if(item.kind==='blocked')fail('LINK_OR_OFFLINE');
          const child=[...parts,item.name],rel=child.join('/'),dst=path.join(destination,...child);if(child.length>MAX_DEPTH)fail('DEPTH_LIMIT');
          if(item.kind==='directory'){await drain();if(['.git','.svn','.hg','node_modules','arcanatex-result'].includes(item.name.toLowerCase())){skipped++;continue;}await mkdir(dst);await walk(child);continue;}
          const isRc=/^\.?latexmkrc$/i.test(item.name);if(!isRc&&!permitted.test(item.name)){skipped++;continue;}
          if(item.size>1048576||isRc){await drain();if(bytes+item.size>1024*1024*1024)fail('BUILD_SIZE_LIMIT');await capture(item,child,rel,dst,isRc);continue;}
          if(bytes+reserved+item.size>1024*1024*1024){await drain();if(bytes+item.size>1024*1024*1024)fail('BUILD_SIZE_LIMIT');}
          reserved+=item.size;const task=capture(item,child,rel,dst,isRc);void task.catch(()=>{});pending.push(task);if(pending.length===3)await drain();
        }await drain();}catch(e){await Promise.allSettled(pending);throw e;}

      };
      await walk([]);check();if(!files.has(mainPath))fail('INVALID_ENTRY');return {main:mainPath,files,rcs,bytes,skipped};
    }finally{this.snapshotting=false;}
  }
  async verifySyncSource(projectId:unknown,relative:string,expected:string){
    if(this.opening||this.writing||this.reading||this.snapshotting||!validHash(expected))return false;
    const parts=relative.split('/');if(parts.length>MAX_DEPTH||parts.some(p=>!safeName(p))||!relative.toLowerCase().endsWith('.tex'))return false;
    this.reading=true;try{const s=this.getSession(projectId);const r=await this.invoke({op:'snapshot-read',root:s.rootPath,rootId:s.rootId,parts});const v=record(r.value);return this.session===s&&r.rootId===s.rootId&&v.requiresApproval===false&&v.bytes===r.body.length&&v.sha256===expected&&digest(r.body)===expected;}catch{return false;}finally{this.reading=false;}
  }
  // Persist only opaque-ID-derived relative paths; never accept a renderer root.
  sessionLocation(projectId:unknown){const s=this.getSession(projectId);return {root:s.rootPath,rootId:s.rootId};}
  sessionRelative(projectId:unknown,fileId:unknown){const s=this.getSession(projectId);return this.getEntry(s,fileId,'text').parts.join('/');}
  async resolveSessionTabs(projectId:unknown,paths:string[]){
    const s=this.getSession(projectId),tabs:Record<string,string>={},children:Record<string,ProjectEntry[]>={};
    for(const relative of paths){const parts=relative.split('/');if(parts.length>MAX_DEPTH||parts.some(p=>!safeName(p)))continue;
      let parent=s.root.id;for(let i=0;i<parts.length;i++){
        const existing=children[parent];const r=existing?{status:'ok' as const,value:existing}:await this.list(projectId,parent);
        if(r.status!=='ok')break;children[parent]=r.value;const next=r.value.find(e=>e.name===parts[i]);if(!next)break;
        if(i===parts.length-1){if(next.kind==='text')tabs[relative]=next.id;}else if(next.kind==='directory')parent=next.id;else break;
      }
    }
    return {tabs,children};
  }
  // Only current session text entries may mutate data; paged/mixed-EOL models
  // remain read-only. The native helper independently checks each handle.
  private async writeOperation<T>(projectId:unknown,entryId:unknown,action:(s:Session,item:EntryRecord,doc:TextDocument,request:{root:string;rootId:string;parts:string[]})=>Promise<T>):Promise<ProjectResult<T>>{
    if(this.writing||this.reading||this.opening||this.snapshotting)return {status:'error',code:'BUSY'};
    this.writing=true;
    try{
      const s=this.getSession(projectId),item=this.getEntry(s,entryId,'text');
      const stored=s.documents.get(item.entry.id),doc=stored&&documentPage(stored,0);
      if(!doc||!canEdit(doc))fail('READ_ONLY_LARGE');
      const value=await action(s,item,doc!,{root:s.rootPath,rootId:s.rootId,parts:item.parts});
      if(this.session!==s)fail('STALE_PROJECT');
      return {status:'ok',value};
    }catch(error){return error instanceof ProjectError?toResult(error):{status:'error',code:error instanceof Error&&['INVALID_DRAFT','READ_ONLY_LARGE','INVALID_RESPONSE'].includes(error.message)?error.message:'SAVE_UNCERTAIN'};}finally{this.writing=false;}
  }
  async save(projectId:unknown,entryId:unknown,expected:unknown,text:unknown):Promise<ProjectResult<SaveReceipt>>{
    return this.writeOperation(projectId,entryId,async(s,item,doc,request)=>{
      if(!validHash(expected)||expected!==doc.sha256)fail('FILE_CHANGED');
      const bytes=encodeDraft(doc,text);
      const total=[...s.documents.values()].reduce((n,d)=>n+d.meta.bytes,0)-doc.bytes+bytes.length;
      if(total>MAX_SESSION_BYTES)fail('SESSION_LIMIT');
      const response=await this.invoke({...request,op:'save',expectedSha256:expected},bytes),v=record(response.value);
      const hash=digest(bytes);
      if(response.rootId!==s.rootId||response.body.length!==0||v.sha256!==hash||v.bytes!==bytes.length||typeof v.changed!=='boolean'||typeof v.pruned!=='boolean')fail('SAVE_UNCERTAIN');
      const value=decodeDraft(bytes,hash),eol:TextDocument['eol']=value.includes('\n')?(doc.eol==='CRLF'?'CRLF':'LF'):'none';
      const {text:_old,page:_page,...metadata}=doc;
      const meta={...metadata,sha256:hash,bytes:bytes.length,eol};
      s.documents.set(item.entry.id,{meta,text:value});item.entry.bytes=bytes.length;
      return {sha256:hash,bytes:bytes.length,changed:v.changed as boolean,pruned:v.pruned as boolean,document:{...meta,text:value}};
    });
  }
  async history(projectId:unknown,entryId:unknown):Promise<ProjectResult<BackupVersion[]>>{
    return this.writeOperation(projectId,entryId,async(s,_item,_doc,request)=>{
      const r=await this.invoke({...request,op:'history'});if(r.rootId!==s.rootId||!Array.isArray(r.value)||r.body.length)fail('INVALID_RESPONSE');
      return (r.value as unknown[]).map(value=>{const v=record(value);if(typeof v.version!=='string'||!/^b-[0-9]{21}-[a-f0-9]{32}-[A-F0-9]{64}\.bak$/.test(v.version)||!validHash(v.sha256)||typeof v.created!=='string'||!/^\d{21}$/.test(v.created))fail('INVALID_RESPONSE');return {version:v.version as string,sha256:v.sha256 as string,created:v.created as string};});
    });
  }
  async historyRead(projectId:unknown,entryId:unknown,version:unknown):Promise<ProjectResult<string>>{
    return this.writeOperation(projectId,entryId,async(s,_item,_doc,request)=>{
      if(typeof version!=='string'||!/^b-[0-9]{21}-[a-f0-9]{32}-[A-F0-9]{64}\.bak$/.test(version))fail('INVALID_REQUEST');
      const r=await this.invoke({...request,op:'history-read',version}),v=record(r.value);
      if(r.rootId!==s.rootId||v.sha256!==(version as string).slice(-68,-4))fail('INVALID_RESPONSE');
      return decodeDraft(r.body,v.sha256);
    });
  }
  async recoveryWrite(projectId:unknown,entryId:unknown,expected:unknown,text:unknown):Promise<ProjectResult<string>>{
    return this.writeOperation(projectId,entryId,async(s,_item,doc,request)=>{
      if(!validHash(expected)||expected!==doc.sha256)fail('FILE_CHANGED');
      const bytes=encodeDraft(doc,text),hash=digest(bytes),r=await this.invoke({...request,op:'recovery',expectedSha256:expected},bytes);
      if(r.rootId!==s.rootId||record(r.value).sha256!==hash||r.body.length)fail('INVALID_RESPONSE');return hash;
    });
  }
  async recoveryRead(projectId:unknown,entryId:unknown):Promise<ProjectResult<RecoveryDraft>>{
    return this.writeOperation<RecoveryDraft>(projectId,entryId,async(s,_item,_doc,request)=>{
      const r=await this.invoke({...request,op:'recovery-read'}),v=record(r.value);
      if(r.rootId!==s.rootId)fail('INVALID_RESPONSE');
      const reconciled=v.reconciled;
      if(reconciled!=='none'&&reconciled!=='aborted'&&reconciled!=='committed'&&reconciled!=='conflict'&&reconciled!=='uncertain')fail('INVALID_RESPONSE');
      const interruption=reconciled==='none'?{}:{reconciled:reconciled as 'aborted'|'committed'|'conflict'|'uncertain'};
      if(v.exists===false&&!r.body.length)return {exists:false,...interruption};
      if(v.exists!==true||!validHash(v.baseSha256)||!validHash(v.sha256))fail('INVALID_RESPONSE');
      return {exists:true,baseSha256:v.baseSha256 as string,sha256:v.sha256 as string,text:decodeDraft(r.body,v.sha256),...interruption};
    });
  }
  async recoveryClear(projectId:unknown,entryId:unknown,expected:unknown):Promise<ProjectResult<null>>{
    return this.writeOperation(projectId,entryId,async(s,_item,_doc,request)=>{
      if(!validHash(expected))fail('INVALID_REQUEST');const r=await this.invoke({...request,op:'recovery-clear',expectedSha256:expected}),v=record(r.value);
      if(r.rootId!==s.rootId||(v.cleared!==true&&v.exists!==false)||r.body.length)fail('INVALID_RESPONSE');return null;
    });
  }
}
