import path from 'node:path';
import {spawn} from 'node:child_process';
import {sha} from './managedStorage';

// The file path originates exclusively from Main's native save dialog.
// Native code holds directory handles and refuses links and existing files.
export async function exportPdfFile(helper:string,selected:string,bytes:Uint8Array):Promise<boolean>{
 if(!/^[A-Fa-f]:\\/.test(selected)||path.win32.normalize(selected)!==selected||path.win32.extname(selected).toLowerCase()!=='.pdf'||bytes.length<5||bytes.length>128*1048576)return false;
 const hash=sha(bytes),root=path.win32.dirname(selected),name=path.win32.basename(selected);
 return new Promise(resolve=>{
  const child=spawn(helper,[],{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot??'C:\\Windows',ARCANA_APPROVED_PDF_EXPORT:selected}});
  let output='',finished=false;const finish=(ok:boolean)=>{if(finished)return;finished=true;clearTimeout(timer);resolve(ok);};
  const timer=setTimeout(()=>{child.kill();finish(false);},60000);
  child.on('error',()=>finish(false));child.stdin.on('error',()=>finish(false));child.stdout.on('data',(b:Buffer)=>{output+=b.toString('utf8');if(output.length>8192){child.kill();finish(false);}});child.stderr.resume();
  child.on('close',code=>{try{const r=JSON.parse(output);finish(code===0&&r.ok===true&&r.sha256===hash&&r.bytes===bytes.length);}catch{finish(false);}});
  child.stdin.write(JSON.stringify({op:'export-pdf',root,parts:[name],bodyBytes:bytes.length,expectedSha256:hash})+'\n');child.stdin.end(bytes);
 });
}

// Only Main supplies a run ID and expected artifact hash. The native helper
// derives its own storage root and removes the exact file by locked handle.
export function retireBuildArtifact(helper:string,root:string,parts:string[],hash:string):Promise<boolean>{
 return new Promise(resolve=>{const child=spawn(helper,[],{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot??'C:\\Windows',ARCANA_RETIRE_BUILD_PDF:parts.join('/')+'|'+hash}});let output='',finished=false;const finish=(ok:boolean)=>{if(finished)return;finished=true;clearTimeout(timer);resolve(ok);};const timer=setTimeout(()=>{child.kill();finish(false);},10000);child.on('error',()=>finish(false));child.stdin.on('error',()=>finish(false));child.stderr.resume();child.stdout.on('data',b=>{output+=b.toString('utf8');if(output.length>4096){child.kill();finish(false);}});child.on('close',code=>{try{finish(code===0&&JSON.parse(output).ok===true);}catch{finish(false);}});child.stdin.end(JSON.stringify({op:'retire-build-pdf',root,parts,expectedSha256:hash,bodyBytes:0})+'\n');});
}
