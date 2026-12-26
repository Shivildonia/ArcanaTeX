import {analyze,search} from './sidebarAnalysis';
import type {SidebarJob} from './sidebarTypes';
// Fixed local child process. An OS process can be killed even if a native
// regular-expression engine is stuck. No filesystem/IPC privileges exposed to UI.
process.once('message',(value:unknown)=>{
  const job=value as SidebarJob;
  try{process.send?.({ok:true,value:job.kind==='analyze'?analyze(job.files,job.main,job.telemetryMain):search(job.files,job.options)});}
  catch{process.send?.({ok:false,error:'解析または正規表現が無効です。'});}
});

