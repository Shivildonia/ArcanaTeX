import type { BrowserWindow, Rectangle } from 'electron';
import path from 'node:path';
import { managedDirectory, readManaged, writeManagedJson } from './managedStorage';

type Geometry={version:1;bounds:Rectangle;maximized:boolean};
export function normalizeGeometry(value:unknown,areas:Rectangle[]):Geometry|null{
  if(!value||typeof value!=='object'||!areas.length)return null;
  const g=value as Geometry,b=g.bounds;
  if(g.version!==1||typeof g.maximized!=='boolean'||!b||!['x','y','width','height'].every(k=>Number.isSafeInteger(b[k as keyof Rectangle])&&Math.abs(b[k as keyof Rectangle])<=100000)||b.width<900||b.height<620)return null;
  const overlap=(a:Rectangle)=>Math.max(0,Math.min(b.x+b.width,a.x+a.width)-Math.max(b.x,a.x))*Math.max(0,Math.min(b.y+b.height,a.y+a.height)-Math.max(b.y,a.y));
  const area=[...areas].sort((a,c)=>overlap(c)-overlap(a))[0];
  const width=Math.min(b.width,Math.max(900,area.width)),height=Math.min(b.height,Math.max(620,area.height));
  return {version:1,maximized:g.maximized,bounds:{width,height,x:Math.max(area.x,Math.min(b.x,area.x+area.width-width)),y:Math.max(area.y,Math.min(b.y,area.y+area.height-height))}};
}
export async function loadWindowGeometry(root:string,areas:Rectangle[]){try{const dir=await managedDirectory(root,'config');return normalizeGeometry(JSON.parse((await readManaged(path.join(dir,'window-state.json'),4096)).toString('utf8')),areas);}catch{return null;}}
export function trackWindowGeometry(window:BrowserWindow,root:string){
  let value:Geometry={version:1,bounds:window.getNormalBounds(),maximized:window.isMaximized()},timer:ReturnType<typeof setTimeout>|undefined,queue=Promise.resolve();
  function flush(){if(timer)clearTimeout(timer);timer=undefined;const snapshot=value;queue=queue.then(async()=>{const dir=await managedDirectory(root,'config');await writeManagedJson(dir,'window-state.json',snapshot);}).catch(()=>{console.warn('Window geometry not persisted');});return queue;}
  function capture(){if(window.isDestroyed()||window.isMinimized()||window.isFullScreen())return;value={version:1,bounds:window.getNormalBounds(),maximized:window.isMaximized()};if(timer)clearTimeout(timer);timer=setTimeout(()=>void flush(),200);}
  window.on('move',capture);window.on('resize',capture);window.on('maximize',capture);window.on('unmaximize',capture);window.on('restore',capture);
  window.on('close',capture); // may be cancelled by the existing close gate
  return flush;
}
