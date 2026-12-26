import { lstat,realpath,mkdir,open,rename,readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
export const sha=(data:Uint8Array|string)=>createHash('sha256').update(data).digest('hex').toUpperCase();
export const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
export async function checkedDirectory(dir:string){const stat=await lstat(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||(await realpath(dir)).toLowerCase()!==path.resolve(dir).toLowerCase())throw Error('UNSAFE_MANAGED_DIRECTORY');return dir;}
export async function managedDirectory(root:string,name:'workspace'|'config'){await checkedDirectory(root);const dir=path.join(root,name);try{await mkdir(dir);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}return checkedDirectory(dir);}
export async function readManaged(file:string,max:number){
  await checkedDirectory(path.dirname(file));const before=await lstat(file);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>max||(await realpath(file)).toLowerCase()!==path.resolve(file).toLowerCase())throw Error('UNSAFE_MANAGED_FILE');
  const h=await open(file,'r');try{const a=await h.stat();if(a.ino!==before.ino||a.dev!==before.dev||a.nlink!==1||a.size!==before.size)throw Error('FILE_CHANGED');const body=await h.readFile();const b=await h.stat();if(body.length!==a.size||b.size!==a.size||a.mtimeMs!==b.mtimeMs||b.nlink!==1)throw Error('FILE_CHANGED');return body;}finally{await h.close();}
}
export async function writeManagedJson(dir:string,name:string,value:unknown){
  await checkedDirectory(dir);if(!/^[a-zA-Z0-9_-]+\.json$/.test(name))throw Error('INVALID_STATE_NAME');const target=path.join(dir,name);
  try{const s=await lstat(target);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||(await realpath(target)).toLowerCase()!==target.toLowerCase())throw Error('UNSAFE_STATE_FILE');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  const encoded=Buffer.from(JSON.stringify(value));if(encoded.length>256*1024)throw Error('STATE_LIMIT');
  const tmp=path.join(dir,'state-'+randomUUID()+'.tmp');const h=await open(tmp,'wx');try{await h.writeFile(encoded);await h.sync();}finally{await h.close();}await rename(tmp,target);
}
