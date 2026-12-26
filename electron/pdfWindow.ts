import {BrowserWindow,screen,ipcMain,type IpcMainInvokeEvent,type Rectangle} from 'electron';
import path from 'node:path';
import {UI_URL,PDF_URL} from './localProtocol';
import type {BuildService} from './buildService';
import type {BuildView,PdfJump} from './buildTypes';

// The separate UI is an app-created window, not a renderer popup. Its preload
// exposes no project, save, build, or arbitrary filesystem operation.
export class PdfWindow {
  private child:BrowserWindow|null=null;
  private scope:{projectId:string;id:string}|null=null;
  private bounds:Rectangle|undefined;
  constructor(private readonly owner:BrowserWindow,private readonly build:BuildService){
    const trusted=(e:IpcMainInvokeEvent)=>{const w=this.child,f=e.senderFrame;if(!w||w.isDestroyed()||!f||e.sender!==w.webContents||f.parent||f.url!==UI_URL)return false;const root=w.webContents.mainFrame;return f.processId===root.processId&&f.routingId===root.routingId;};
    const allowed=(pid:unknown,id:unknown)=>!!this.scope&&this.scope.projectId===pid&&this.scope.id===id;
    ipcMain.handle('pdf-window:state',(e,...a:unknown[])=>{if(!trusted(e)||a.length||!this.scope)return null;try{const v=build.status(this.scope.projectId);return v.lastGood?.id===this.scope.id?this.fixed(v):null;}catch{return null;}});
    ipcMain.handle('pdf-window:pdf',(e,...a:unknown[])=>trusted(e)&&a.length===2&&allowed(...a as [unknown,unknown])?build.pdf(a[0],a[1]).catch(()=>null):null);
    ipcMain.handle('pdf-window:inverse',async(e,...a:unknown[])=>{if(!trusted(e)||a.length!==5||!allowed(a[0],a[1]))return false;try{const location=await build.inverse(a[0],a[1],a[2],a[3],a[4]);if(!location||!trusted(e)||!allowed(a[0],a[1])||owner.isDestroyed())return false;owner.webContents.send('pdf-navigation:source',a[0],a[1],location);if(owner.isMinimized())owner.restore();owner.focus();return true;}catch{return false;}});
    owner.once('closed',()=>{this.close();for(const name of ['state','pdf','inverse'])ipcMain.removeHandler('pdf-window:'+name);});
  }
  private fixed(v:BuildView):BuildView{return {...v,candidate:null,partial:null,log:'',diagnostics:[],id:v.lastGood!.id,status:'SUCCESS',draft:false};}
  close(){const w=this.child;this.child=null;this.scope=null;if(w&&!w.isDestroyed()){this.bounds=w.getBounds();w.destroy();}}
  async open(pid:unknown,id:unknown,replace=false){if(this.owner.isDestroyed())return false;let v:BuildView;try{v=this.build.status(pid);}catch{return false;}if(v.lastGood?.id!==id||!v.lastGood||v.lastGood.partial)return false;
    if(!replace&&this.scope?.projectId===pid&&this.scope?.id===id&&this.child&&!this.child.isDestroyed()){this.child.focus();return true;}
    this.close();const area=screen.getDisplayMatching(this.bounds??this.owner.getBounds()).workArea,b=this.bounds;const width=Math.min(area.width,Math.max(560,b?.width??950)),height=Math.min(area.height,Math.max(440,b?.height??950));
    const w=new BrowserWindow({width,height,x:Math.max(area.x,Math.min(area.x+area.width-width,b?.x??area.x+40)),y:Math.max(area.y,Math.min(area.y+area.height-height,b?.y??area.y+30)),minWidth:440,minHeight:320,title:'ArcanaTeX – PDF',show:false,backgroundColor:'#07060b',icon:path.join(__dirname,'..','assets','icon.ico'),webPreferences:{preload:path.join(__dirname,'pdfWindowPreload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});
    this.child=w;this.scope={projectId:v.projectId,id:v.lastGood.id};w.webContents.setWindowOpenHandler(()=>({action:'deny'}));w.webContents.on('will-navigate',e=>e.preventDefault());w.webContents.on('will-frame-navigate',e=>{if(e.isMainFrame||e.url!==PDF_URL)e.preventDefault();});w.webContents.on('will-attach-webview',e=>e.preventDefault());w.on('close',()=>{if(!w.isDestroyed())this.bounds=w.getBounds();});w.on('closed',()=>{if(this.child===w){this.child=null;this.scope=null;}});
    try{await w.loadURL(UI_URL);if(this.child!==w||w.isDestroyed())return false;w.showInactive();return true;}catch{if(this.child===w)this.close();return false;}
  }
  jump(pid:unknown,jump:PdfJump){if(this.child&&!this.child.isDestroyed()&&this.scope?.projectId===pid&&this.scope?.id===jump.artifactId)this.child.webContents.send('pdf-navigation:jump',jump);}
}
