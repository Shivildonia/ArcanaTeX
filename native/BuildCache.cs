// Main-only reusable snapshot operations. All paths are relative to held
// directory handles; no operation accepts an original project path.
using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal static partial class ProjectReader {
    static readonly Regex CacheRunPattern=new Regex(@"^build-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$");
    const int CacheMaxRows=8192, CacheMaxFile=128*1024*1024;
    public sealed class CacheRow {
        public string rel {get;set;}
        public string id {get;set;}
        public string sha256 {get;set;}
        public long size {get;set;}
        public bool dir {get;set;} public string mtime {get;set;}
    }
    public sealed class CachePlan {
        public string run {get;set;}
        public string stage {get;set;}
        public CacheRow[] expected {get;set;}
        public CacheRow[] staged {get;set;}
        public string[] changes {get;set;}
        public string[] inputs {get;set;}
    }
    static string CacheStorage(){return Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","..",".."));}
    static bool CacheRunValid(string name){return name!=null&&CacheRunPattern.IsMatch(name);}
    // Cooperative per-project lease, shared across desktop sessions. No file
    // paths are accepted and no persisted record can claim a live lease.
    // Parent pipe EOF (including parent death) releases the mutex.
    static int ProjectBuildLease(string key){
        if(!Regex.IsMatch(key??"",@"^[A-F0-9]{64}$")||key!=Environment.GetEnvironmentVariable("ARCANA_PROJECT_BUILD_LEASE"))return 2;
        try{using(var mutex=new System.Threading.Mutex(false,@"Global\ArcanaTeX.Build."+key)){
            bool held=false;
            try{try{held=mutex.WaitOne(1000);}catch(System.Threading.AbandonedMutexException){held=true;}
                if(!held){Console.WriteLine("BUSY");return 0;}
                Console.WriteLine("READY");Console.Out.Flush();
                return Console.OpenStandardInput().ReadByte()==-1?0:2;
            }finally{if(held)mutex.ReleaseMutex();}
        }}catch{return 3;}
    }
    static string[] CacheParts(string rel){
        Require(!String.IsNullOrEmpty(rel)&&rel.Length<=2048,"INVALID_CACHE_PATH");
        string[] parts=rel.Split('/');
        Require(parts.Length<=MaxDepth+2&&parts.All(SafeName),"INVALID_CACHE_PATH");return parts;
    }
    static long CacheTicks(FileInfo i){return unchecked(((long)(uint)i.LastWriteTime.dwHighDateTime<<32)|(uint)i.LastWriteTime.dwLowDateTime);}
    static string CacheHash(SafeFileHandle h,string full,out long size){
        var before=Inspect(h,false);size=before.Size;Require(size>=0&&size<=CacheMaxFile,"CACHE_FILE_LIMIT");
        CheckPath(h,full);CheckRegularFileMetadata(h);
        string digest;
        using(var f=new FileStream(Duplicate(h),FileAccess.Read,65536,false))using(var s=SHA256.Create()){
            f.Position=0;digest=BitConverter.ToString(s.ComputeHash(f)).Replace("-","");
            Require(f.Position==size,"FILE_CHANGED");
        }
        var after=Inspect(h,false);
        Require(before.Identity==after.Identity&&before.Size==after.Size&&before.LastWriteTime.dwHighDateTime==after.LastWriteTime.dwHighDateTime&&before.LastWriteTime.dwLowDateTime==after.LastWriteTime.dwLowDateTime,"FILE_CHANGED");
        CheckPath(h,full);CheckRegularFileMetadata(h);return digest;
    }
    sealed class CacheTree : IDisposable {
        readonly List<SafeFileHandle> held=new List<SafeFileHandle>();
        readonly Dictionary<string,SafeFileHandle> dirs=new Dictionary<string,SafeFileHandle>(StringComparer.Ordinal);
        readonly Dictionary<string,CacheRow> rows=new Dictionary<string,CacheRow>(StringComparer.Ordinal);
        readonly HashSet<string> insensitive=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        long total; SafeFileHandle runParent;
        readonly string rootName;
        readonly bool envelope;
        public string Full {get;private set;}
        readonly bool includeSource;
        public CacheTree(string run,bool envelope=false,bool requireNoSource=false,bool includeSource=false){
            try{
                this.envelope=envelope;this.includeSource=includeSource;rootName=envelope?run:"source";
                Require(CacheRunValid(run),"INVALID_CACHE_RUN");
                string root=CacheStorage(),drive=root.Substring(0,3);
                Require(GetDriveTypeW(drive)==3,"LOCAL_FIXED_DRIVE_REQUIRED");
                var d=CreateFileW(@"\\?\"+drive,ReadAccess,ShareDirectory,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparseWin32,IntPtr.Zero);
                held.Add(d);Inspect(d,true);CheckPath(d,drive);string full=drive;
                foreach(string part in root.Substring(3).Split('\\').Concat(envelope?new[]{"workspace",run}:new[]{"workspace",run,"source"})){
                    d=OpenChild(d,part,true);held.Add(d);full=Path.Combine(full,part);CheckPath(d,full);
                }
                Full=full;runParent=held[held.Count-2];dirs.Add("",d);CheckCacheDirectoryStreams(d);
                Add(new CacheRow{rel="",id=Inspect(d,true).Identity,dir=true,size=0,sha256="",mtime=""});
                Walk(d,"",Full,0,requireNoSource);
            }catch{Dispose();throw;}
        }
        void Add(CacheRow row){
            Require(rows.Count<CacheMaxRows&&insensitive.Add(row.rel),"CACHE_ENTRY_LIMIT_OR_COLLISION");rows.Add(row.rel,row);
            total+=row.size;Require(total<=2L*1024*1024*1024,"CACHE_SIZE_LIMIT");
        }
        void Walk(SafeFileHandle d,string rel,string full,int depth,bool requireNoSource=false){
            Require(depth<=MaxDepth+2,"CACHE_DEPTH_LIMIT");
            foreach(var item in (List<object>)List(d)){
                var t=item.GetType();string name=(string)t.GetProperty("name").GetValue(item,null),kind=(string)t.GetProperty("kind").GetValue(item,null);
                Require(kind!="blocked","LINK_OR_OFFLINE");
                if(envelope&&depth==0){
                    if(name=="source"){Require(!requireNoSource&&kind=="directory","CACHE_SOURCE_PRESENT");if(!includeSource){using(var source=OpenChild(d,name,true)){CheckPath(source,Path.Combine(full,name));}continue;}}
                    else Require(name=="cache"?kind=="directory":kind!="directory"&&new[]{"source-manifest.json","cache-plan.json","compiler-output.log","compiler-fallback.log","published.pdf","sync-index.json"}.Contains(name),"CACHE_UNKNOWN_RUN_ENTRY");
                }
                string r=rel.Length==0?name:rel+"/"+name,p=Path.Combine(full,name);
                if(kind=="directory"){
                    var h=OpenChild(d,name,true);held.Add(h);CheckPath(h,p);CheckCacheDirectoryStreams(h);dirs.Add(r,h);
                    Add(new CacheRow{rel=r,id=Inspect(h,true).Identity,dir=true,size=0,sha256="",mtime=""});Walk(h,r,p,depth+1);
                }else using(var h=OpenChild(d,name,false)){
                    long n;string hash=CacheHash(h,p,out n);Add(new CacheRow{rel=r,id=Inspect(h,false).Identity,dir=false,size=n,sha256=hash,mtime=CacheTicks(Inspect(h,false)).ToString(System.Globalization.CultureInfo.InvariantCulture)});
                }
            }
        }
        public CacheRow[] Inventory(){return rows.Values.OrderBy(r=>r.rel,StringComparer.Ordinal).ToArray();}
        public void Match(CacheRow[] expected){
            Require(expected!=null&&expected.Length==rows.Count,"CACHE_TREE_CHANGED");
            var distinct=new HashSet<string>(StringComparer.Ordinal);
            foreach(var row in expected){
                CacheRow actual;
                Require(row!=null&&row.rel!=null&&distinct.Add(row.rel)&&rows.TryGetValue(row.rel,out actual),"CACHE_TREE_CHANGED");
                actual=rows[row.rel];
                Require(row.id==actual.id&&row.dir==actual.dir&&row.size==actual.size&&row.sha256==actual.sha256&&row.mtime==actual.mtime,"CACHE_TREE_CHANGED");
            }
        }
        CacheRow FileRow(string rel){CacheParts(rel);CacheRow row;Require(rows.TryGetValue(rel,out row)&&!row.dir,"CACHE_FILE_MISSING");return rows[rel];}
        SafeFileHandle Open(string rel,uint access,uint share){
            var parts=CacheParts(rel);var parent=String.Join("/",parts.Take(parts.Length-1));SafeFileHandle d;
            Require(dirs.TryGetValue(parent,out d),"CACHE_PARENT_MISSING");CheckPath(d,parent==""?Full:Path.Combine(Full,parent.Replace('/','\\')));
            return OpenChildWith(d,parts.Last(),false,access,share,FileOpen);
        }
        void CheckFile(SafeFileHandle h,CacheRow row){
            long n;string hash=CacheHash(h,Path.Combine(Full,row.rel.Replace('/','\\')),out n);
            Require(Inspect(h,false).Identity==row.id&&n==row.size&&hash==row.sha256&&CacheTicks(Inspect(h,false)).ToString(System.Globalization.CultureInfo.InvariantCulture)==row.mtime,"CACHE_FILE_CHANGED");
        }
        public void CopyChanged(CacheTree source,string rel){
            var target=FileRow(rel);var wanted=source.FileRow(rel);
            Require(!rel.Equals("arcanatex-generated.latexmkrc",StringComparison.OrdinalIgnoreCase)&&!rel.Split('/').Any(s=>s.Equals("arcanatex-result",StringComparison.OrdinalIgnoreCase)),"CACHE_RESERVED_PATH");
            Require(target.sha256!=wanted.sha256,"CACHE_UNCHANGED_WRITE");
            using(var input=source.Open(rel,ReadAccess,ShareFile)){
                source.CheckFile(input,wanted);var bytes=Bytes(input,Path.Combine(source.Full,rel.Replace('/','\\')),CacheMaxFile);Require(Sha(bytes)==wanted.sha256,"CACHE_FILE_CHANGED");
                using(var output=Open(rel,ReadAccess|2|0x100,0)){
                    CheckFile(output,target);
                    // latexmk records whole-second modification times. Do not
                    // allow equal-second same-size changes to escape its checks.
                    long previous=CacheTicks(Inspect(output,false));
                    long now=DateTime.UtcNow.ToFileTimeUtc();
                    Require(previous<=now,"CACHE_FUTURE_TIMESTAMP");
                    if(previous/10000000==now/10000000)System.Threading.Thread.Sleep((int)((10000000-now%10000000)/10000)+20);
                    using(var f=new FileStream(Duplicate(output),FileAccess.ReadWrite,65536,false)){f.Position=0;f.SetLength(0);f.Write(bytes,0,bytes.Length);f.Flush(true);}
                    long n;Require(CacheHash(output,Path.Combine(Full,rel.Replace('/','\\')),out n)==wanted.sha256&&n==wanted.size,"CACHE_SYNC_FAILED");
                }
            }
        }
        public void HoldInputs(string[] inputs){
            Require(inputs!=null&&inputs.Length<=CacheMaxRows,"INVALID_CACHE_PLAN");
            var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(string rel in inputs){
                Require(seen.Add(rel),"INVALID_CACHE_PLAN");var row=FileRow(rel);
                var h=Open(rel,ReadAccess,ShareFile);held.Add(h);CheckFile(h,row);
            }
        }
        // Clean only an exact previously observed tree, never follow a linked
        // child. Remove individual files by verified handles. Directory removal
        // is bottom-up, never a recursive path API.
        public void Clean(){
            // Preflight all file handles before the first destructive action.
            // Keep them open against competing writers/deleters. A failure
            // during disposition is not transactional; preserve the remainder.
            var files=new List<SafeFileHandle>();
            try{
                foreach(var row in Inventory().Where(r=>!r.dir)){
                    var h=Open(row.rel,ReadAccess|0x10000,ShareFile);files.Add(h);CheckFile(h,row);
                }
                foreach(var pair in dirs){
                    CheckCacheDirectoryStreams(pair.Value);
                    string prefix=pair.Key==""?"":pair.Key+"/";
                    var wanted=rows.Keys.Where(r=>r.StartsWith(prefix,StringComparison.Ordinal)&&r.Length>prefix.Length&&!r.Substring(prefix.Length).Contains("/")).Select(r=>r.Substring(prefix.Length)).OrderBy(r=>r,StringComparer.Ordinal);
                    Require(Names(pair.Value).OrderBy(r=>r,StringComparer.Ordinal).SequenceEqual(wanted),"CACHE_TREE_CHANGED");
                }
                foreach(var h in files){Require(RemoveByHandle(h),"CACHE_DELETE_REFUSED");h.Dispose();}
            }finally{foreach(var h in files)h.Dispose();}
            foreach(var row in Inventory().Where(r=>r.dir&&r.rel!="").OrderByDescending(r=>r.rel.Count(c=>c=='/')).ThenByDescending(r=>r.rel.Length)){
                var parts=CacheParts(row.rel);var parent=String.Join("/",parts.Take(parts.Length-1));
                var h=dirs[row.rel];h.Dispose();dirs.Remove(row.rel);
                using(var target=OpenChildWith(dirs[parent],parts.Last(),true,ReadAccess|0x10000,ShareFile,FileOpen)){
                    CheckPath(target,Path.Combine(Full,row.rel.Replace('/','\\')));Require(Inspect(target,true).Identity==row.id&&Names(target).Length==0,"CACHE_DELETE_REFUSED");CheckCacheDirectoryStreams(target);Require(RemoveByHandle(target),"CACHE_DELETE_REFUSED");
                }
            }
            var source=dirs[""];source.Dispose();dirs.Remove("");
            using(var target=OpenChildWith(runParent,rootName,true,ReadAccess|0x10000,ShareFile,FileOpen)){
                CheckPath(target,Full);Require(Inspect(target,true).Identity==rows[""].id&&Names(target).Length==0,"CACHE_DELETE_REFUSED");CheckCacheDirectoryStreams(target);Require(RemoveByHandle(target),"CACHE_DELETE_REFUSED");
            }
        }
        public void Dispose(){for(int i=held.Count-1;i>=0;i--)held[i].Dispose();}
    }
    // Directories can also carry named data streams. Verify before removing
    // one; an unsupported stream-information query is not permission to delete.
    static void CheckCacheDirectoryStreams(SafeFileHandle h){
        const int capacity=65536;IntPtr buffer=System.Runtime.InteropServices.Marshal.AllocHGlobal(capacity);
        try{
            if(!GetFileInformationByHandleEx(h,7,buffer,capacity)){
                Require(System.Runtime.InteropServices.Marshal.GetLastWin32Error()==38,"SECURITY_METADATA_UNVERIFIED");return;
            }
            var m=System.Runtime.InteropServices.Marshal.ReadInt32(buffer,4);
            Require(m==14&&System.Runtime.InteropServices.Marshal.ReadInt32(buffer,0)==0&&System.Runtime.InteropServices.Marshal.ReadInt64(buffer,8)==0&&System.Runtime.InteropServices.Marshal.PtrToStringUni(IntPtr.Add(buffer,24),m/2)=="::$DATA","SPECIAL_FILE_METADATA");
        }finally{System.Runtime.InteropServices.Marshal.FreeHGlobal(buffer);}
    }
    // Admission watermark, NOT permission to delete. Enumeration is relative
    // to held handles; blocked/reparse entries are counted but never followed.
    // File sizes are directory metadata only (no content reads or ADS access).
    static void CountBuildBytes(SafeFileHandle d,string full,int depth,ref long bytes,ref int entries,ref int blocked){
        Require(depth<=MaxDepth+4,"CACHE_CAPACITY_DEPTH");
        foreach(var item in (List<object>)List(d)){
            var t=item.GetType();string name=(string)t.GetProperty("name").GetValue(item,null),kind=(string)t.GetProperty("kind").GetValue(item,null);
            Require(++entries<=100000,"CACHE_CAPACITY_ENTRIES");
            if(kind=="blocked"){blocked++;continue;}
            if(kind=="directory"){using(var h=OpenChild(d,name,true)){string p=Path.Combine(full,name);CheckPath(h,p);CountBuildBytes(h,p,depth+1,ref bytes,ref entries,ref blocked);}}
            else {bytes+= (long)t.GetProperty("size").GetValue(item,null);Require(bytes>=0&&bytes<8L*1024*1024*1024,"CACHE_CAPACITY_BYTES");}
        }
    }
    static Response BuildUsage(){
        var held=new List<SafeFileHandle>();
        try{
            string root=CacheStorage(),drive=root.Substring(0,3);Require(GetDriveTypeW(drive)==3,"LOCAL_FIXED_DRIVE_REQUIRED");
            var d=CreateFileW(@"\\?\"+drive,ReadAccess,ShareDirectory,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparseWin32,IntPtr.Zero);held.Add(d);Inspect(d,true);CheckPath(d,drive);string full=drive;
            foreach(string part in root.Substring(3).Split('\\').Concat(new[]{"workspace"})){d=OpenChild(d,part,true);held.Add(d);full=Path.Combine(full,part);CheckPath(d,full);}
            long bytes=0;int runs=0,entries=0,blocked=0;
            foreach(var item in (List<object>)List(d)){
                var t=item.GetType();string name=(string)t.GetProperty("name").GetValue(item,null),kind=(string)t.GetProperty("kind").GetValue(item,null);
                if(!CacheRunValid(name.ToLowerInvariant()))continue;
                Require(++runs<512,"CACHE_CAPACITY_RUNS");
                if(kind!="directory"){blocked++;continue;}
                using(var h=OpenChild(d,name,true)){string p=Path.Combine(full,name);CheckPath(h,p);CountBuildBytes(h,p,0,ref bytes,ref entries,ref blocked);}
            }
            // A partial enumeration cannot prove the admission watermark.
            // Keep every blocked entry untouched; never grant a build on this count.
            Require(blocked==0,"CACHE_CAPACITY_BLOCKED");
            return new Response{Header=new{ok=true,usage=new{runs,bytes,entries,blocked}}};
        }finally{for(int i=held.Count-1;i>=0;i--)held[i].Dispose();}
    }
    // Durable cleanup receipts, not a credential for incremental compilation.
    // DPAPI binds integrity to this Windows account; the workspace identity and
    // project key bind the record to this installation/session namespace. A
    // hostile process running as the same user remains outside the OS boundary.
    const int RetentionLimit=4*1024*1024;
    public sealed class RetentionEntry { public string run {get;set;} public CacheRow[] rows {get;set;} }
    public sealed class RetentionState { public int version {get;set;} public string project {get;set;} public string workspaceId {get;set;} public RetentionEntry[] runs {get;set;} }
    public sealed class RetentionPlan { public string digest {get;set;} public RetentionEntry[] runs {get;set;} public string run {get;set;} }
    static void ValidateRetention(RetentionState state,string project,string workspaceId){
        Require(state!=null&&state.version==1&&state.project==project&&state.workspaceId==workspaceId&&state.runs!=null&&state.runs.Length<=512,"RETENTION_INVALID");
        var seen=new HashSet<string>(StringComparer.Ordinal);
        foreach(var entry in state.runs){
            Require(entry!=null&&CacheRunValid(entry.run)&&seen.Add(entry.run),"RETENTION_INVALID");
            if(entry.rows!=null){
                Require(entry.rows.Length>0&&entry.rows.Length<=CacheMaxRows&&entry.rows[0]!=null&&entry.rows[0].rel==""&&entry.rows[0].dir,"RETENTION_INVALID");
                var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach(var row in entry.rows){Require(row!=null&&row.rel!=null&&names.Add(row.rel),"RETENTION_INVALID");if(row.rel!="")CacheParts(row.rel);}
                Require(entry.rows.Any(r=>r.rel=="published.pdf"&&!r.dir),"RETENTION_INVALID");
            }
        }
    }
    static RetentionState DecodeRetention(byte[] sealedBytes,byte[] entropy,string project,string workspaceId){
        byte[] raw=ProtectedData.Unprotect(sealedBytes,entropy,DataProtectionScope.CurrentUser);
        Require(raw.Length<RetentionLimit,"RETENTION_LIMIT");
        var state=Json.Deserialize<RetentionState>(new UTF8Encoding(false,true).GetString(raw));ValidateRetention(state,project,workspaceId);return state;
    }
    static Response RetentionOperation(Request req,byte[] input){
        Require(req.root==CacheStorage()&&req.parts!=null&&req.parts.Length==1&&Regex.IsMatch(req.parts[0]??"",@"^[A-F0-9]{64}$"),"RETENTION_INVALID");
        string project=req.parts[0];Require(Environment.GetEnvironmentVariable("ARCANA_CACHE_OPERATION")==req.op+"|"+project,"ACCESS_DENIED");
        var held=new List<SafeFileHandle>();
        try{
            string root=CacheStorage(),drive=root.Substring(0,3);Require(GetDriveTypeW(drive)==3,"LOCAL_FIXED_DRIVE_REQUIRED");
            var d=CreateFileW(@"\\?\"+drive,ReadAccess,ShareDirectory,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparseWin32,IntPtr.Zero);held.Add(d);Inspect(d,true);CheckPath(d,drive);string full=drive;
            foreach(string part in root.Substring(3).Split('\\')){d=OpenChild(d,part,true);held.Add(d);full=Path.Combine(full,part);CheckPath(d,full);}
            d=OpenChildWith(d,"workspace",true,ReadAccess|2|4|0x20,ShareDirectory,FileOpen);held.Add(d);full=Path.Combine(full,"workspace");CheckPath(d,full);CheckCacheDirectoryStreams(d);
            string workspaceId=Inspect(d,true).Identity,name="retention-"+project+".bin",file=Path.Combine(full,name);
            byte[] entropy=Encoding.UTF8.GetBytes("ArcanaTeX-retention-v1|"+workspaceId+"|"+project);
            bool exists=Names(d).Contains(name,StringComparer.OrdinalIgnoreCase);
            string digest="";RetentionState state=new RetentionState{version=1,project=project,workspaceId=workspaceId,runs=new RetentionEntry[0]};
            SafeFileHandle prior=null;
            if(exists){
                prior=OpenChildWith(d,name,false,ReadAccess,req.op=="retention-save"?ShareReadDelete:ShareFile,FileOpen);held.Add(prior);CheckRegularFileMetadata(prior);
                byte[] sealedBytes=Bytes(prior,file,RetentionLimit+65536);digest=Sha(sealedBytes);state=DecodeRetention(sealedBytes,entropy,project,workspaceId);
            }
            if(req.op=="retention-load"){Require(input.Length==0,"RETENTION_INVALID");return new Response{Header=new{ok=true,history=new{digest,runs=state.runs}}};}
            var plan=Json.Deserialize<RetentionPlan>(new UTF8Encoding(false,true).GetString(input));Require(plan!=null&&plan.digest==digest,"RETENTION_CHANGED");
            if(req.op=="retention-save"){
                state.runs=plan.runs;ValidateRetention(state,project,workspaceId);
                byte[] bytes=Encoding.UTF8.GetBytes(Json.Serialize(state));Require(bytes.Length<RetentionLimit,"RETENTION_LIMIT");
                byte[] encoded=ProtectedData.Protect(bytes,entropy,DataProtectionScope.CurrentUser);
                if(!exists)CreateVerified(d,full,name,encoded);
                else{
                    string temp="retention-tmp-"+Guid.NewGuid().ToString("N")+".bin";
                    using(var fresh=OpenChildWith(d,temp,false,WriteAccess,ShareFile,CreateNew)){
                        bool renamed=false;try{
                            WriteVerified(fresh,Path.Combine(full,temp),encoded);CheckRegularFileMetadata(fresh);
                            using(var current=OpenChildWith(d,name,false,ReadAccess,ShareReadDelete,FileOpen)){
                                CheckRegularFileMetadata(current);Require(Inspect(current,false).Identity==Inspect(prior,false).Identity&&Sha(Bytes(current,file,RetentionLimit+65536))==digest,"RETENTION_CHANGED");
                                RenameByHandle(fresh,d,name,true);renamed=true;
                            }
                        }finally{if(!renamed)RemoveByHandle(fresh);}
                    }
                }
                using(var verified=OpenChild(d,name,false)){CheckRegularFileMetadata(verified);Require(Sha(Bytes(verified,file,RetentionLimit+65536))==Sha(encoded),"RETENTION_CHANGED");}
                return new Response{Header=new{ok=true,history=new{digest=Sha(encoded),runs=state.runs}}};
            }
            Require(req.op=="retention-clean"&&exists&&CacheRunValid(plan.run),"RETENTION_INVALID");
            int index=Array.FindIndex(state.runs,r=>r.run==plan.run);Require(index>=0&&index<state.runs.Length-5&&state.runs[index].rows!=null,"RETENTION_PROTECTED");
            // The last-good pointer must agree with the authenticated sequence.
            // Hold it and the ledger throughout deletion (no share-write/delete).
            string pointer="last-good-"+project+".json";
            using(var h=OpenChild(d,pointer,false)){
                CheckRegularFileMetadata(h);var last=Json.Deserialize<Dictionary<string,object>>(new UTF8Encoding(false,true).GetString(Bytes(h,Path.Combine(full,pointer),4096)));
                Require(last!=null&&last.ContainsKey("id")&&"build-"+(last["id"] as string)==state.runs.Last().run,"RETENTION_LAST_GOOD_CHANGED");
                using(var tree=new CacheTree(plan.run,true,false,true)){tree.Match(state.runs[index].rows);tree.Clean();}
            }
            return new Response{Header=new{ok=true}};
        }finally{for(int i=held.Count-1;i>=0;i--)held[i].Dispose();}
    }
    static Response CacheOperation(Request req,byte[] input){
        if(req.op.StartsWith("retention-",StringComparison.Ordinal))return RetentionOperation(req,input);
        Require(req.root==CacheStorage()&&req.parts!=null&&req.parts.Length==1&&CacheRunValid(req.parts[0]),"INVALID_CACHE_RUN");
        Require(Environment.GetEnvironmentVariable("ARCANA_CACHE_OPERATION")==req.op+"|"+req.parts[0],"ACCESS_DENIED");
        string run=req.parts[0];
        if(req.op=="cache-usage"){Require(input.Length==0,"INVALID_CACHE_PLAN");return BuildUsage();}
        using(var tree=new CacheTree(run,req.op=="run-audit"||req.op=="run-clean",req.op=="run-clean")){
            if(req.op=="cache-audit"||req.op=="run-audit"){Require(input.Length==0,"INVALID_CACHE_PLAN");return new Response{Header=new{ok=true,rows=tree.Inventory()}};}
            var plan=Json.Deserialize<CachePlan>(new UTF8Encoding(false,true).GetString(input));
            Require(plan!=null&&plan.run==run,"INVALID_CACHE_PLAN");tree.Match(plan.expected);
            if(req.op=="cache-clean"||req.op=="run-clean"){tree.Clean();return new Response{Header=new{ok=true}};}
            Require(req.op=="cache-sync"&&CacheRunValid(plan.stage)&&plan.stage!=run&&plan.changes!=null&&plan.changes.Length<=CacheMaxRows,"INVALID_CACHE_PLAN");
            using(var staged=new CacheTree(plan.stage)){
                staged.Match(plan.staged);var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach(string rel in plan.changes){Require(seen.Add(rel),"INVALID_CACHE_PLAN");tree.CopyChanged(staged,rel);}
            }
        }
        using(var after=new CacheTree(run))return new Response{Header=new{ok=true,rows=after.Inventory()}};
    }
    // BuildRunner calls this after its existing TeX inventory check and keeps
    // the lease until the entire job drains. Outputs must remain writable by
    // TeX; a same-user hostile process remains outside the OS isolation model.
    internal static IDisposable HoldBuildCache(string run,string hash,string cwd){
        Require(CacheRunValid(run)&&HashPattern.IsMatch(hash??""),"INVALID_CACHE_PLAN");
        string root=CacheStorage(),drive=root.Substring(0,3);Require(GetDriveTypeW(drive)==3,"LOCAL_FIXED_DRIVE_REQUIRED");
        var handles=new List<SafeFileHandle>();
        CacheTree tree=null;
        try{
            var d=CreateFileW(@"\\?\"+drive,ReadAccess,ShareDirectory,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparseWin32,IntPtr.Zero);handles.Add(d);Inspect(d,true);CheckPath(d,drive);string full=drive;
            foreach(string part in root.Substring(3).Split('\\').Concat(new[]{"workspace",run})){d=OpenChild(d,part,true);handles.Add(d);full=Path.Combine(full,part);CheckPath(d,full);}
            CachePlan plan;using(var f=OpenChild(d,"cache-plan.json",false)){
                CheckRegularFileMetadata(f);var b=Bytes(f,Path.Combine(full,"cache-plan.json"),8*1024*1024);Require(Sha(b)==hash,"CACHE_PLAN_CHANGED");plan=Json.Deserialize<CachePlan>(new UTF8Encoding(false,true).GetString(b));
            }
            Require(plan!=null&&plan.stage==run&&CacheRunValid(plan.run)&&run!=plan.run,"INVALID_CACHE_PLAN");
            tree=new CacheTree(plan.run);Require(String.Equals(tree.Full,cwd,StringComparison.OrdinalIgnoreCase),"CACHE_CWD_CHANGED");
            tree.Match(plan.expected);tree.HoldInputs(plan.inputs);
            var result=tree;tree=null;return result;
        }finally{if(tree!=null)tree.Dispose();for(int i=handles.Count-1;i>=0;i--)handles[i].Dispose();}
    }
}
