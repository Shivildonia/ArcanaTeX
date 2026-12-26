import path from 'node:path';
import { managedDirectory,readManaged,uuid,writeManagedJson } from './managedStorage';
import type { ProjectService } from './projectService';
import type { RestoredSession,SessionInput,ViewPosition,PdfPosition } from './sessionTypes';
const compilers=['pLaTeX + pbibtex + dvipdfmx','upLaTeX + upbibtex + dvipdfmx','プロジェクトの latexmkrc','pdfLaTeX','LuaLaTeX','XeLaTeX'];
const bounded=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
export function viewPosition(v:unknown):ViewPosition|undefined{if(!v||typeof v!=='object')return;const a=v as Record<string,unknown>;if(!bounded(a.line,1,67108865)||!Number.isInteger(a.line)||!bounded(a.column,1,67108865)||!Number.isInteger(a.column)||!bounded(a.scrollTop,0,1e9)||!bounded(a.scrollLeft,0,1e9))return;return {line:a.line,column:a.column,scrollTop:a.scrollTop,scrollLeft:a.scrollLeft};}
function pdfPosition(v:unknown):PdfPosition{const a=(v&&typeof v==='object'?v:{}) as Record<string,unknown>;return {page:bounded(a.page,1,100000)&&Number.isInteger(a.page)?a.page:1,fraction:bounded(a.fraction,0,1)?a.fraction:0,zoom:a.zoom==='width'||a.zoom==='page'?a.zoom:bounded(a.zoom,25,400)?a.zoom:'width'};}
function preferences(v:Record<string,unknown>){return {compiler:typeof v.compiler==='string'&&compilers.includes(v.compiler)?v.compiler:compilers[0],escape:v.escape==='strict'?'strict' as const:'restricted' as const,pdf:pdfPosition(v.pdf)};}
export class SessionStore{
 private queue=Promise.resolve();private restored=false;
 constructor(private readonly root:string,private readonly project:ProjectService){}
 private async write(value:unknown){const dir=await managedDirectory(this.root,'config');await writeManagedJson(dir,'last-session.json',value);}
 private schedule(value:unknown){const next=this.queue.then(()=>this.write(value));this.queue=next.catch(()=>{});return next.then(()=>true,()=>false);}
 async save(projectId:unknown,raw:unknown){
  try{if(!raw||typeof raw!=='object')return false;const v=raw as Record<string,unknown>;if(!Array.isArray(v.tabs)||v.tabs.length>32||!v.tabs.every(t=>t&&typeof t==='object'&&uuid(t.id))||new Set(v.tabs.map(t=>t.id)).size!==v.tabs.length)return false;
   const loc=this.project.sessionLocation(projectId),tabs:{relative:string;view?:ViewPosition}[]=[];let active='';
   for(const item of v.tabs){try{const relative=this.project.sessionRelative(projectId,item.id);if(relative.length>1024)continue;tabs.push({relative,view:viewPosition(item.view)});if(item.id===v.active)active=relative;}catch{/* unsupported tab is not persisted */}}
   return this.schedule({version:1,...loc,tabs,active,...preferences(v)});
  }catch{return false;}
 }
 clear(){return this.schedule({version:1,empty:true});}
 async restore():Promise<RestoredSession|null>{if(this.restored)return null;this.restored=true;
  try{await this.queue;const dir=await managedDirectory(this.root,'config');const v=JSON.parse((await readManaged(path.join(dir,'last-session.json'),256*1024)).toString('utf8')) as Record<string,unknown>;if(v.version!==1||v.empty===true||typeof v.root!=='string'||typeof v.rootId!=='string'||!/^[A-F0-9]{8}:[A-F0-9]{16}$/.test(v.rootId)||!Array.isArray(v.tabs)||v.tabs.length>32) return null;
   const saved=v.tabs.filter(t=>t&&typeof t.relative==='string'&&t.relative.length<=1024&&t.relative.length>0) as {relative:string;view?:unknown}[];
   const r=await this.project.open(v.root,v.rootId);if(r.status!=='ok')return null;
   const lookup=await this.project.resolveSessionTabs(r.value.id,saved.map(t=>t.relative));const tabs=saved.flatMap(t=>lookup.tabs[t.relative]?[{id:lookup.tabs[t.relative],view:viewPosition(t.view)}]:[]).filter((t,i,a)=>a.findIndex(x=>x.id===t.id)===i);
   return {info:r.value,children:lookup.children,tabs,active:typeof v.active==='string'&&lookup.tabs[v.active]||tabs[0]?.id||'',...preferences(v)};
  }catch{return null;}
 }
}
