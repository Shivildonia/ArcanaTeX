import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { managedDirectory,readManaged,writeManagedJson } from './managedStorage';
const execute=promisify(execFile);
export const DEFAULT_TEX_ROOT='C:\\texlive\\2026';
import type {TexInstallInfo,TexSettingsView} from './texTypes';
const valid=(v:unknown):v is TexInstallInfo=>!!v&&typeof v==='object'&&typeof (v as TexInstallInfo).root==='string'&&/^[A-Z]:\\[^\\]/i.test((v as TexInstallInfo).root)&&/^\d{4}$/.test((v as TexInstallInfo).release)&&/^[A-F0-9]{64}$/.test((v as TexInstallInfo).fingerprint);
export class TexInstallation{
  private active:TexInstallInfo|null=null;
  private loaded=false;
  private needsReview=false;
  constructor(private readonly runner:string,private readonly storageRoot:string,private readonly confirm:(title:string,detail:string)=>Promise<boolean>){}
  private async load(){if(this.loaded)return;try{const dir=await managedDirectory(this.storageRoot,'config');const value=JSON.parse((await readManaged(path.join(dir,'tex-install.json'),4096)).toString('utf8'));if(valid(value))this.active=value;}catch{}this.loaded=true;}
  async status():Promise<TexSettingsView>{await this.load();return {root:this.active?.root??DEFAULT_TEX_ROOT,release:this.active?.release??null,approved:!!this.active&&!this.needsReview,message:this.needsReview?'実行資材が変更されたため、再検証と信頼確認が必要です。':this.active?'承認済み（コンパイル前に再検証）':'初回コンパイル時に構成検証と信頼確認を行います。'};}
  async inspect(root:string):Promise<TexInstallInfo>{
    if(typeof root!=='string'||root.length>200||!/^([A-FH-Z]):\\[^\\]/i.test(root)||path.resolve(root)!==root||/[;%!&^\x00-\x1f]|google\s*drive/i.test(root))throw Error('INVALID_TEX_ROOT');
    const {stdout}=await execute(this.runner,['--inspect-tex',root],{windowsHide:true,timeout:90000,maxBuffer:4096,encoding:'utf8'});const m=/^(\d{4})\|([A-F0-9]{64})$/.exec(stdout.trim());if(!m)throw Error('INVALID_TEX_INSTALLATION');return {root,release:m[1],fingerprint:m[2]};
  }
  private async approve(value:TexInstallInfo){
    if(!await this.confirm('TeX Liveインストールの信頼確認',value.root+'\nTeX Live '+value.release+'\n実行資材 SHA-256: '+value.fingerprint+'\nローカル構成と実行資材を検証しました。公式配布元から入手した信頼できるインストールであることを確認してください。ハッシュは配布元の真正性を保証するものではありません。実行資材が変わった場合は再確認します。'))throw Error('TEX_INSTALL_NOT_APPROVED');
    const dir=await managedDirectory(this.storageRoot,'config');await writeManagedJson(dir,'tex-install.json',value);this.active=value;this.needsReview=false;return value;
  }
  async choose(root:string){await this.load();return this.approve(await this.inspect(root));}
  invalidate(){this.needsReview=true;}
  async ensure(){await this.load();if(this.active&&!this.needsReview)return this.active;return this.approve(await this.inspect(this.active?.root??DEFAULT_TEX_ROOT));}
}
