import { BrowserWindow, dialog, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { UI_URL } from './localProtocol';
import { ProjectService } from './projectService';
import { BuildService } from './buildService';
import { SessionStore } from './sessionStore';
import { exportPdfFile } from './pdfExport';
import { TexInstallation } from './texInstallation';
import {PdfWindow} from './pdfWindow';
import { SidebarCompute } from './sidebarCompute';

export function registerProjectIpc(window:BrowserWindow){
  const storageRoot=path.resolve(__dirname,'..','..');
  const service=new ProjectService(path.join(__dirname,'native','ProjectReader.exe'),storageRoot,async(entry,bytes)=>{
    if(window.isDestroyed())return false;
    const result=await dialog.showMessageBox(window,{type:'warning',title:'大容量ファイルの確認',message:'16 MiB以上のファイルを開きますか？',detail:entry.name+' / '+(bytes/1048576).toFixed(2)+' MiB\n読み取り専用の分割表示になります。検索は表示中の範囲のみです。',buttons:['キャンセル','開く'],defaultId:0,cancelId:0,noLink:true});
    return result.response===1&&!window.isDestroyed();
  });
  const confirm=async(title:string,detail:string)=>{
    if(window.isDestroyed())return false;const r=await dialog.showMessageBox(window,{type:'warning',title,message:title,detail,buttons:['キャンセル','確認'],defaultId:0,cancelId:0,noLink:true});return r.response===1&&!window.isDestroyed();
  };
  const runner=path.join(__dirname,'native','BuildRunner.exe');
  const tex=new TexInstallation(runner,storageRoot,confirm);
  const build=new BuildService(runner,storageRoot,service,confirm,tex);
  const pdfWindow=new PdfWindow(window,build);
  const sessions=new SessionStore(storageRoot,service);
  const sidebar=new SidebarCompute();
  let choosing=false;
  function trusted(event:IpcMainInvokeEvent):boolean{
    const sender=event.senderFrame;
    if(window.isDestroyed()||event.sender!==window.webContents||!sender)return false;
    const main=window.webContents.mainFrame;
    return sender.processId===main.processId&&sender.routingId===main.routingId&&sender.parent===null&&sender.url===UI_URL;
  }
  const denied={status:'error',code:'IPC_DENIED'} as const;
  ipcMain.handle('project:select',async(event,...args:unknown[])=>{
    if(!trusted(event)||args.length!==0)return denied;
    if(choosing||build.busy)return {status:'error',code:'BUSY'};
    choosing=true;
    try{
      const answer=await dialog.showOpenDialog(window,{title:'ローカルプロジェクトを開く',defaultPath:path.join(storageRoot,'projects'),properties:['openDirectory','dontAddToRecent']});
      if(!trusted(event))return denied;
      if(answer.canceled||answer.filePaths.length!==1)return {status:'cancelled'};
      const result=await service.open(answer.filePaths[0]);if(result.status==='ok'){pdfWindow.close();await build.select(result.value.id);}return result;
    }catch{return {status:'error',code:'READ_REFUSED'};}finally{choosing=false;}
  });
  ipcMain.handle('project:list',(event,...args:unknown[])=>trusted(event)&&args.length===2&&!choosing?service.list(args[0],args[1]):denied);
  ipcMain.handle('project:read',(event,...args:unknown[])=>trusted(event)&&args.length===2&&!choosing?service.read(args[0],args[1]):denied);
  ipcMain.handle('project:page',(event,...args:unknown[])=>trusted(event)&&args.length===3&&!choosing?service.page(args[0],args[1],args[2]):denied);
  ipcMain.handle('project:check-text',(event,...args:unknown[])=>trusted(event)&&args.length===2&&!choosing&&!build.busy?service.checkText(args[0],args[1]):denied);
  ipcMain.handle('project:release',(event,...args:unknown[])=>trusted(event)&&args.length===2?service.release(args[0],args[1]):denied);
  ipcMain.handle('project:close',(event,...args:unknown[])=>trusted(event)&&args.length===1&&!choosing&&!build.busy?Promise.resolve(service.close(args[0])).then(r=>{if(r.status==='ok')pdfWindow.close();return r;}):denied);
  ipcMain.handle('project:save',(event,...args:unknown[])=>trusted(event)&&args.length===4&&!choosing?service.save(args[0],args[1],args[2],args[3]):denied);
  ipcMain.handle('project:recovery-write',(event,...args:unknown[])=>trusted(event)&&args.length===4&&!choosing?service.recoveryWrite(args[0],args[1],args[2],args[3]):denied);
  ipcMain.handle('project:recovery-read',(event,...args:unknown[])=>trusted(event)&&args.length===2&&!choosing?service.recoveryRead(args[0],args[1]):denied);
  ipcMain.handle('project:recovery-clear',(event,...args:unknown[])=>trusted(event)&&args.length===3&&!choosing?service.recoveryClear(args[0],args[1],args[2]):denied);
  ipcMain.handle('project:history',(event,...args:unknown[])=>trusted(event)&&args.length===2&&!choosing?service.history(args[0],args[1]):denied);
  ipcMain.handle('project:history-read',(event,...args:unknown[])=>trusted(event)&&args.length===3&&!choosing?service.historyRead(args[0],args[1],args[2]):denied);
  const guarded=(channel:string,arity:number,fn:(...args:unknown[])=>unknown,fallback:unknown=null)=>ipcMain.handle(channel,async(event,...args:unknown[])=>{if(!trusted(event)||args.length!==arity||choosing)return fallback;try{return await fn(...args);}catch{return fallback;}});
  const imageExtensions=['png','jpg','jpeg','webp','pdf','eps','svg','gif','bmp','tif','tiff'];
  // No raw project path is accepted from UI. The only external-file grants
  // are the OS picker and OS-backed File objects from sandboxed preload.
  const imageAction=(channel:string,arity:number,action:(...args:unknown[])=>Promise<unknown>)=>
    ipcMain.handle('project:'+channel,async(event,...args:unknown[])=>{
      if(!trusted(event)||args.length!==arity)return denied;
      if(choosing||build.busy)return {status:'error',code:'BUSY'};
      choosing=true;try{return await action(...args);}catch{return {status:'error',code:'READ_REFUSED'};}finally{choosing=false;}
    });
  const imageImport=async(pid:unknown,id:unknown,dropped?:unknown)=>{
    const folder=await service.imageFolder(pid,id);if(folder.status!=='ok')return folder;
    let paths:string[];
    if(dropped===undefined){
      const r=await dialog.showOpenDialog(window,{title:'画像を追加',properties:['openFile','multiSelections','dontAddToRecent'],filters:[{name:'画像ファイル',extensions:imageExtensions}]});
      if(r.canceled)return {status:'cancelled'};paths=r.filePaths;
    }else{
      if(!Array.isArray(dropped)||dropped.length<1||dropped.length>32||!dropped.every(p=>typeof p==='string'&&p.length>0&&p.length<=1024))return denied;
      paths=dropped as string[];
    }
    if(!paths.length||paths.length>32||window.isDestroyed())return {status:'error',code:'INVALID_REQUEST'};
    // Display paths in the native confirmation; even drop grants are explicit.
    if(!await confirm('画像をプロジェクトへ追加しますか？','保存先: '+folder.value.relative+'\n'+paths.join('\n')+'\n同名ファイルは上書きしません。'))return {status:'cancelled'};
    return service.imageImport(pid,id,folder.value.identity,paths);
  };
  imageAction('image-pick',2,(pid,id)=>imageImport(pid,id));
  imageAction('image-drop',3,(pid,id,paths)=>Array.isArray(paths)?imageImport(pid,id,paths):Promise.resolve(denied));
  const imageChange=async(pid:unknown,id:unknown,newName?:unknown)=>{
    const image=await service.imageInspect(pid,id);if(image.status!=='ok')return image;
    const detail=image.value.relative+(newName===undefined?'\n復元領域にコピーして検証してから削除します。':'\n新しい名前: '+String(newName))+'\n本文で参照されている可能性があります。参照は自動変更しません。';
    if(!await confirm(newName===undefined?'画像を削除しますか？':'画像の名前を変更しますか？',detail))return {status:'cancelled'};
    return service.imageChange(pid,id,image.value,newName);
  };
  imageAction('image-delete',2,(pid,id)=>imageChange(pid,id));
  imageAction('image-rename',3,(pid,id,name)=>typeof name==='string'&&name.length<=255?imageChange(pid,id,name):Promise.resolve(denied));
  imageAction('image-trash',1,pid=>service.imageTrash(pid));
  imageAction('image-restore',2,async(pid,id)=>{
    const records=await service.imageTrash(pid);if(records.status!=='ok')return records;
    const e=records.value.find(x=>x.id===id);if(!e)return denied;
    if(!await confirm('削除した画像を復元しますか？',e.relative+'\n同名ファイルは上書きしません。'))return {status:'cancelled'};
    return service.imageRestore(pid,id);
  });
  window.once('closed',()=>{for(const name of ['image-pick','image-drop','image-delete','image-rename','image-trash','image-restore'])ipcMain.removeHandler('project:'+name);});
  guarded('project:sidebar-text',2,(pid,id)=>service.sidebarRead(pid,id,false),denied);
  guarded('project:sidebar-image',2,(pid,id)=>service.sidebarRead(pid,id,true),denied);
  guarded('project:sidebar-compute',3,(pid,id,job)=>service.sidebarSession(pid)?sidebar.run(id,job):null);
  guarded('project:sidebar-cancel',1,id=>sidebar.cancel(id),false);
  window.once('closed',()=>{sidebar.dispose();for(const name of ['sidebar-text','sidebar-image','sidebar-compute','sidebar-cancel'])ipcMain.removeHandler('project:'+name);});
  guarded('tex:status',0,()=>tex.status());
  guarded('tex:choose',0,async()=>{if(build.busy)return null;choosing=true;try{const current=await tex.status();const answer=await dialog.showOpenDialog(window,{title:'TeX Live インストール先を選択',defaultPath:current.root,properties:['openDirectory','dontAddToRecent']});if(answer.canceled||answer.filePaths.length!==1||window.isDestroyed())return current;try{await tex.choose(answer.filePaths[0]);return tex.status();}catch{return {...current,message:'検証または信頼確認に失敗しました。設定は変更していません。'};}}finally{choosing=false;}});
  guarded('build:start',2,(id,options)=>build.start(id,options));guarded('build:status',1,id=>build.status(id));guarded('build:cancel',1,id=>build.cancel(id),false);guarded('build:pdf',2,(id,result)=>build.pdf(id,result));guarded('build:validate',4,async(id,result,pages,valid)=>{const r=await build.validate(id,result,pages,valid);if(r.lastGood?.id===result&&['SUCCESS','WARNING'].includes(r.status))void pdfWindow.open(id,result,true).catch(()=>{});return r;});
  guarded('pdf-navigation:open',2,(id,result)=>pdfWindow.open(id,result),false);
  guarded('pdf-navigation:inverse',5,(id,result,page,x,y)=>build.inverse(id,result,page,x,y));
  guarded('pdf-navigation:forward',4,async(id,result,file,line)=>{const jump=await build.forward(id,result,file,line);if(jump)pdfWindow.jump(id,jump);return jump;});
  guarded('build:export-pdf',2,async(id,result)=>{
    const state=build.status(id);if(![state.lastGood,state.partial].some(a=>a?.id===result))return 'refused';
    choosing=true;try{
      const answer=await dialog.showSaveDialog(window,{title:'PDFをエクスポート（新規ファイルのみ）',defaultPath:'ArcanaTeX.pdf',filters:[{name:'PDF',extensions:['pdf']}],properties:['dontAddToRecent']});
      if(answer.canceled||!answer.filePath)return 'cancelled';if(window.isDestroyed())return 'refused';
      const bytes=await build.pdf(id,result);if(!bytes)return 'refused';
      return await exportPdfFile(path.join(__dirname,'native','ProjectReader.exe'),answer.filePath,bytes)?'saved':'refused';
    }finally{choosing=false;}
  },'refused');
  guarded('session:restore',0,async()=>{if(build.busy)return null;choosing=true;try{const r=await sessions.restore();if(r)await build.select(r.info.id);return r;}finally{choosing=false;}});
  guarded('session:save',2,(id,value)=>sessions.save(id,value),false);guarded('session:clear',0,()=>sessions.clear(),false);
  window.once('closed',()=>{build.dispose();for(const channel of ['pdf-navigation:open','pdf-navigation:inverse','pdf-navigation:forward','build:start','build:status','build:cancel','build:pdf','build:validate','build:export-pdf','session:restore','session:save','session:clear','tex:status','tex:choose'])ipcMain.removeHandler(channel);});
  window.once('closed',()=>{for(const name of ['select','list','read','page','check-text','release','close','save','recovery-write','recovery-read','recovery-clear','history','history-read'])ipcMain.removeHandler('project:'+name);});
}
