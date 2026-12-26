// Local writes. All source and state handles are opened relative to validated
// non-reparse directories; no renderer-supplied absolute path or shell.
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal static partial class ProjectReader {
    const uint ReadControl=0x20000;
    const uint WriteAccess=ReadAccess|2|0x10000|0x100|ReadControl; // read/write, DELETE, attributes, read security metadata
    const uint CreateNew=2, OpenIf=3, ShareReadDelete=5;
    static readonly Regex HashPattern=new Regex("^[A-F0-9]{64}$",RegexOptions.CultureInvariant);
    static readonly Regex BackupPattern=new Regex("^b-[0-9]{21}-[a-f0-9]{32}-[A-F0-9]{64}\\.bak$",RegexOptions.CultureInvariant);
    static readonly Regex RecoveryPattern=new Regex("^r-[0-9]{21}-[a-f0-9]{32}-[A-F0-9]{64}\\.bin$",RegexOptions.CultureInvariant);
    static readonly Regex JournalPattern=new Regex("^j-[0-9]{21}-[a-f0-9]{32}\\.json$",RegexOptions.CultureInvariant);
    static readonly Regex TempPattern=new Regex("^arcanatex-tmp-[a-f0-9]{32}\\.tmp$",RegexOptions.CultureInvariant);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool DuplicateHandle(IntPtr src,SafeFileHandle source,IntPtr dest,out SafeFileHandle target,uint access,bool inherit,uint options);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle file,int infoClass,IntPtr buffer,uint length);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetKernelObjectSecurity(SafeFileHandle handle,uint info,byte[] descriptor,uint length,out uint needed);
    [DllImport("ntdll.dll")] static extern int NtSetInformationFile(SafeFileHandle file,out IoStatusBlock status,IntPtr info,uint length,int infoClass);
    static string Sha(byte[] body){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(body)).Replace("-","");}
    static string HashText(string text){return Sha(new UTF8Encoding(false,true).GetBytes(text));}
    static SafeFileHandle Duplicate(SafeFileHandle original){
        SafeFileHandle duplicate;IntPtr current=GetCurrentProcess();
        Require(DuplicateHandle(current,original,current,out duplicate,0,false,2),"ACCESS_DENIED");
        return duplicate;
    }
    static byte[] Bytes(SafeFileHandle handle,string expected,int limit){
        FileInfo before=Inspect(handle,false);Require(before.Size>=0&&before.Size<=limit,"FILE_TOO_LARGE");
        CheckPath(handle,expected);var bytes=new byte[(int)before.Size];
        using(var stream=new FileStream(Duplicate(handle),FileAccess.Read,8192,false)){
            stream.Position=0;int n=0;while(n<bytes.Length){int count=stream.Read(bytes,n,bytes.Length-n);Require(count>0,"FILE_CHANGED");n+=count;}
            Require(stream.ReadByte()==-1,"FILE_CHANGED");
        }
        FileInfo after=Inspect(handle,false);
        Require(before.Identity==after.Identity&&before.Size==after.Size&&before.LastWriteTime.dwHighDateTime==after.LastWriteTime.dwHighDateTime&&before.LastWriteTime.dwLowDateTime==after.LastWriteTime.dwLowDateTime,"FILE_CHANGED");
        CheckPath(handle,expected);return bytes;
    }
    static void WriteVerified(SafeFileHandle handle,string expected,byte[] body){
        CheckPath(handle,expected);
        using(var stream=new FileStream(Duplicate(handle),FileAccess.ReadWrite,8192,false)){
            stream.Position=0;
            stream.Write(body,0,body.Length);
            stream.Flush(true);
        }
        Require(Sha(Bytes(handle,expected,body.Length))==Sha(body),"SAVE_VERIFY_FAILED");
    }
    static void ValidateEditable(byte[] body){
        Require(body.Length<LargeBytes,"FILE_TOO_LARGE");
        string s;try{s=new UTF8Encoding(false,true).GetString(body);}catch(DecoderFallbackException){throw new Rejected("INVALID_UTF8");}
        int lines=1,length=0;bool pending=false;
        foreach(char c in s){
            Require(c>=32||c=='\r'||c=='\n'||c=='\t'||c=='\f',"BINARY_CONTENT");
            if(pending){pending=false;if(c=='\n')continue;}
            if(c=='\r'||c=='\n'){lines++;length=0;pending=c=='\r';}
            else length++;
            Require(lines<=200000&&length<=100000,"READ_ONLY_LARGE");
        }
    }
    static bool HasBom(byte[] body){return body.Length>=3&&body[0]==239&&body[1]==187&&body[2]==191;}
    static string Newlines(byte[] body){
        bool lf=false,crlf=false,cr=false;
        for(int i=0;i<body.Length;i++){
            if(body[i]==13){if(i+1<body.Length&&body[i+1]==10){crlf=true;i++;}else cr=true;}
            else if(body[i]==10)lf=true;
        }
        int kinds=(lf?1:0)+(crlf?1:0)+(cr?1:0);
        return kinds>1?"mixed":cr?"CR":crlf?"CRLF":lf?"LF":"none";
    }
    static void PreserveEncoding(byte[] original,byte[] draft){
        string before=Newlines(original),after=Newlines(draft);
        Require(before!="mixed"&&before!="CR"&&after!="mixed"&&after!="CR","INVALID_DRAFT");
        Require(HasBom(original)==HasBom(draft),"INVALID_DRAFT");
        Require(after=="none"||after==(before=="none"?"LF":before),"INVALID_DRAFT");
    }
    static byte[] FileSecurity(SafeFileHandle handle){
        uint length;GetKernelObjectSecurity(handle,7,null,0,out length); // owner/group/DACL, not SACL
        Require(length>0&&length<=65536,"SECURITY_METADATA_UNVERIFIED");
        var bytes=new byte[length];uint actual;
        Require(GetKernelObjectSecurity(handle,7,bytes,length,out actual)&&actual==length,"SECURITY_METADATA_UNVERIFIED");
        return bytes;
    }
    const int ZoneLimit=4096; // bounded, opaque download provenance; never interpret or unblock it
    const string ZoneSuffix=":Zone.Identifier:$DATA";
    static long ZoneSize(SafeFileHandle handle){
        Require((Inspect(handle,false).Attributes&~(0x20u|0x80u))==0,"SPECIAL_FILE_METADATA");
        const int capacity=65536;IntPtr buffer=Marshal.AllocHGlobal(capacity);
        try{
            Require(GetFileInformationByHandleEx(handle,7,buffer,capacity),"SECURITY_METADATA_UNVERIFIED");
            int offset=0;bool main=false;long zone=-1;
            for(;;){
                Require(offset>=0&&offset<=capacity-24,"SPECIAL_FILE_METADATA");
                IntPtr item=IntPtr.Add(buffer,offset);int next=Marshal.ReadInt32(item,0),length=Marshal.ReadInt32(item,4);long size=Marshal.ReadInt64(item,8);
                Require(length>0&&length%2==0&&length<=capacity-offset-24&&size>=0,"SPECIAL_FILE_METADATA");
                string stream=Marshal.PtrToStringUni(IntPtr.Add(item,24),length/2);
                if(stream=="::$DATA"){Require(!main,"SPECIAL_FILE_METADATA");main=true;}
                else if(stream==ZoneSuffix){Require(zone<0&&size<=ZoneLimit,"SPECIAL_FILE_METADATA");zone=size;}
                else throw new Rejected("SPECIAL_FILE_METADATA");
                if(next==0)break;
                Require(next>=24+length&&next%8==0&&next<=capacity-offset-24,"SPECIAL_FILE_METADATA");offset+=next;
            }
            Require(main,"SPECIAL_FILE_METADATA");return zone;
        }finally{Marshal.FreeHGlobal(buffer);}
    }
    static void CheckRegularFileMetadata(SafeFileHandle handle){Require(ZoneSize(handle)<0,"SPECIAL_FILE_METADATA");}
    static string ZoneHash(byte[] body){return body==null?null:Sha(body);}
    static bool SameZone(byte[] a,byte[] b){return a==null?b==null:b!=null&&a.SequenceEqual(b);}
    static void CheckZoneHandle(SafeFileHandle basis,SafeFileHandle stream,string expected){
        CheckPath(basis,expected);Require(Inspect(basis,false).Identity==Inspect(stream,false).Identity,"FILE_CHANGED");
        string actual=FinalPath(stream),prefix=FinalPath(basis)+":Zone.Identifier";
        Require(String.Equals(actual,prefix,StringComparison.OrdinalIgnoreCase)||String.Equals(actual,prefix+":$DATA",StringComparison.OrdinalIgnoreCase),"PATH_CHANGED");
    }
    static SafeFileHandle OpenZone(SafeFileHandle parent,string name,SafeFileHandle basis,string expected,bool create){
        int split=expected.LastIndexOf((char)92);Require(split>=2&&SafeName(name)&&String.Equals(expected.Substring(split+1),name,StringComparison.Ordinal),"INVALID_NAME");
        CheckPath(parent,expected.Substring(0,split==2?3:split));CheckPath(basis,expected);
        // Only this fixed suffix can reach the internal native relative opener.
        var h=OpenNativeRelative(parent,name+ZoneSuffix,false,create?(ReadAccess|2u):ReadAccess,ShareReadDelete,create?CreateNew:FileOpen);
        try{CheckZoneHandle(basis,h,expected);return h;}catch{h.Dispose();throw;}
    }
    static byte[] ReadZoneBytes(SafeFileHandle basis,SafeFileHandle stream,string expected,long size){
        Require(size>=0&&size<=ZoneLimit,"SPECIAL_FILE_METADATA");CheckZoneHandle(basis,stream,expected);
        var bytes=new byte[(int)size];using(var f=new FileStream(Duplicate(stream),FileAccess.Read,8192,false)){
            f.Position=0;int n=0;while(n<bytes.Length){int count=f.Read(bytes,n,bytes.Length-n);Require(count>0,"FILE_CHANGED");n+=count;}
            Require(f.ReadByte()==-1,"FILE_CHANGED");
        }
        CheckZoneHandle(basis,stream,expected);Require(ZoneSize(basis)==size,"FILE_CHANGED");return bytes;
    }
    // Keep the existing stream open against competing stream writers while
    // the base file is being checked and (if applicable) renamed/replaced.
    sealed class ZoneSnapshot : IDisposable {
        public byte[] Body; public SafeFileHandle Handle;
        public void Dispose(){if(Handle!=null)Handle.Dispose();}
        public void Verify(SafeFileHandle basis,string expected){
            if(Handle==null){Require(ZoneSize(basis)<0,"FILE_CHANGED");CheckPath(basis,expected);}
            else Require(SameZone(Body,ReadZoneBytes(basis,Handle,expected,Body.Length)),"FILE_CHANGED");
        }
    }
    static ZoneSnapshot CaptureZone(SafeFileHandle parent,string name,SafeFileHandle basis,string expected){
        long size=ZoneSize(basis);var snapshot=new ZoneSnapshot();
        try{if(size>=0){snapshot.Handle=OpenZone(parent,name,basis,expected,false);snapshot.Body=ReadZoneBytes(basis,snapshot.Handle,expected,size);}snapshot.Verify(basis,expected);return snapshot;}
        catch{snapshot.Dispose();throw;}
    }
    static byte[] ReadZone(SafeFileHandle parent,string name,SafeFileHandle basis,string expected){using(var z=CaptureZone(parent,name,basis,expected))return z.Body;}
    static void VerifyZone(SafeFileHandle parent,string name,SafeFileHandle basis,string expected,byte[] wanted){Require(SameZone(ReadZone(parent,name,basis,expected),wanted),"SECURITY_METADATA_UNVERIFIED");}
    static void PutZone(SafeFileHandle parent,string name,SafeFileHandle basis,string expected,byte[] zone){
        CheckRegularFileMetadata(basis);if(zone==null)return;Require(zone.Length<=ZoneLimit,"SPECIAL_FILE_METADATA");
        using(var stream=OpenZone(parent,name,basis,expected,true)){
            using(var f=new FileStream(Duplicate(stream),FileAccess.ReadWrite,8192,false)){f.Write(zone,0,zone.Length);f.Flush(true);}
            Require(SameZone(zone,ReadZoneBytes(basis,stream,expected,zone.Length)),"SECURITY_METADATA_UNVERIFIED");
        }
        VerifyZone(parent,name,basis,expected,zone);
    }
    static string JournalZone(Dictionary<string,object> data){
        object value;if(!data.TryGetValue("zoneSha256",out value)||value==null)return null;
        string hash=value as string;Require(hash!=null&&HashPattern.IsMatch(hash),"SAVE_UNCERTAIN");return hash;
    }
    static bool RemoveByHandle(SafeFileHandle handle){
        IntPtr buffer=Marshal.AllocHGlobal(1);
        try{Marshal.WriteByte(buffer,1);return SetFileInformationByHandle(handle,4,buffer,1);}
        finally{Marshal.FreeHGlobal(buffer);}
    }
    static void RenameByHandle(SafeFileHandle handle,SafeFileHandle parent,string destination,bool replace){
        Require(SafeName(destination),"INVALID_NAME");
        // The destination parent and every ancestor remain held without
        // share-delete. Win32's FileRenameInfoEx expects a rooted DOS path
        // with RootDirectory null. Derive it from the verified parent HANDLE.
        string full=FinalPath(parent).TrimEnd('\\')+"\\"+destination;
        byte[] name=Encoding.Unicode.GetBytes(full);
        // Include a zero UTF-16 terminator in the allocated structure while
        // FileNameLength remains the exact number of filename bytes. The
        // previous buffer ended at the last character; a Windows compatibility
        // layer could read past it and produce a garbage-suffixed destination.
        IntPtr buffer=Marshal.AllocHGlobal(20+name.Length+2);
        try{
            // FILE_RENAME_INFO_EX, x64; target path is derived from locked
            // parent. No delete-then-rename fallback.
            for(int i=0;i<20+name.Length+2;i++)Marshal.WriteByte(buffer,i,0);
            Marshal.WriteInt32(buffer,0,replace?3:0); // REPLACE_IF_EXISTS | POSIX_SEMANTICS
            Marshal.WriteIntPtr(buffer,8,IntPtr.Zero);
            Marshal.WriteInt32(buffer,16,name.Length);Marshal.Copy(name,0,IntPtr.Add(buffer,20),name.Length);
            bool renamed=SetFileInformationByHandle(handle,22,buffer,(uint)(20+name.Length+2));
            if(!renamed)Console.Error.WriteLine("Rename Win32: "+Marshal.GetLastWin32Error());
            Require(renamed,"SAVE_REPLACE_REFUSED");
            GC.KeepAlive(parent);
        }finally{Marshal.FreeHGlobal(buffer);}
    }
    static SafeFileHandle StateDirectory(string storageRoot,string area,string root,string rootId,string[] parts,List<SafeFileHandle> handles,out string expected){
        Require(area=="recovery"||area=="backups","STATE_ROOT_UNAVAILABLE");
        Require(storageRoot.Length>3&&storageRoot[1]==':'&&storageRoot[2]=='\\',"STATE_ROOT_UNAVAILABLE");
        string drive=storageRoot.Substring(0,3);
        Require(GetDriveTypeW(drive)==3,"STATE_ROOT_UNAVAILABLE");
        SafeFileHandle current=CreateFileW("\\\\?\\"+drive,ReadAccess,ShareDirectory,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparseWin32,IntPtr.Zero);
        handles.Add(current);Inspect(current,true);CheckPath(current,drive);expected=drive;
        foreach(string name in storageRoot.Substring(3).Split('\\')){current=OpenChild(current,name,true);handles.Add(current);expected=Path.Combine(expected,name);CheckPath(current,expected);}
        // The top-level locations must already exist and be regular directories.
        // Never create arbitrary configured directories/follow reparse points.
        current=OpenChildWith(current,area,true,ReadAccess|2|4|0x20,ShareDirectory,FileOpen);
        handles.Add(current);expected=Path.Combine(expected,area);CheckPath(current,expected);
        string key=HashText(root.ToUpperInvariant()+"|"+rootId);
        string fileKey=HashText(String.Join("/",parts).ToUpperInvariant());
        foreach(string name in new[]{key,fileKey}){
            current=OpenChildWith(current,name,true,ReadAccess|2|4|0x20,ShareDirectory,OpenIf);
            handles.Add(current);expected=Path.Combine(expected,name);CheckPath(current,expected);
        }
        return current;
    }
    static void CreateVerified(SafeFileHandle parent,string dir,string name,byte[] bytes,byte[] zone=null){
        string staged="state-tmp-"+Guid.NewGuid().ToString("N")+".tmp";
        using(var handle=OpenChildWith(parent,staged,false,WriteAccess,ShareFile,CreateNew)){
            bool okay=false;try{WriteVerified(handle,Path.Combine(dir,staged),bytes);PutZone(parent,staged,handle,Path.Combine(dir,staged),zone);RenameByHandle(handle,parent,name,false);okay=true;}
            finally{if(!okay)RemoveByHandle(handle);}
        }
    }
    // Explicit native Save Dialog grant. Independently validate the exact output
    // name, lock every ancestor, and atomically publish without replacing a file.
    static Response ExportPdf(Request request,byte[] input){
        string root=request.root;string[] parts=request.parts;
        Require(root!=null&&root.Length>3&&root.Length<=1024&&root[1]==':'&&root[2]=='\\'&&Char.ToUpperInvariant(root[0])!='G'&&parts!=null&&parts.Length==1&&SafeName(parts[0])&&Path.GetExtension(parts[0]).Equals(".pdf",StringComparison.OrdinalIgnoreCase),"INVALID_EXPORT_PATH");
        string name=parts[0];string full=Path.Combine(root,name);
        Require(String.Equals(full,Environment.GetEnvironmentVariable("ARCANA_APPROVED_PDF_EXPORT"),StringComparison.OrdinalIgnoreCase),"EXPORT_DENIED");
        Require(input.Length>=5&&input.Length<=128*1024*1024&&Encoding.ASCII.GetString(input,0,5)=="%PDF-"&&HashPattern.IsMatch(request.expectedSha256??"")&&Sha(input)==request.expectedSha256,"INVALID_PDF");
        string drive=root.Substring(0,3);Require(GetDriveTypeW(drive)==3,"LOCAL_FIXED_DRIVE_REQUIRED");
        string[] components=root.Substring(3).Split('\\');Require(components.Length<=MaxDepth,"DEPTH_LIMIT");foreach(string c in components)Require(SafeName(c),"INVALID_EXPORT_PATH");
        string storageRoot=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","..",".."));
        foreach(string area in new[]{"app","development","backups","recovery","workspace","config","project_idea"})Require(!Overlaps(full,Path.Combine(storageRoot,area)),"EXPORT_DENIED");
        var handles=new List<SafeFileHandle>();
        try{
            SafeFileHandle current=CreateFileW("\\\\?\\"+drive,ReadAccess,ShareDirectory,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparseWin32,IntPtr.Zero);handles.Add(current);Inspect(current,true);CheckPath(current,drive);string expected=drive;
            for(int i=0;i<components.Length;i++){current=i==components.Length-1?OpenChildWith(current,components[i],true,ReadAccess|2|4|0x20,ShareDirectory,FileOpen):OpenChild(current,components[i],true);handles.Add(current);expected=Path.Combine(expected,components[i]);CheckPath(current,expected);}
            CreateVerified(current,expected,name,input);
            return new Response{Header=new{ok=true,sha256=request.expectedSha256,bytes=input.Length}};
        }finally{for(int i=handles.Count-1;i>=0;i--)handles[i].Dispose();}
    }
    // Main-only exact-hash cleanup of generated PDF artifacts. No arbitrary
    // paths, no recursion, no following reparse points, no project access.
    static Response RetireBuildPdf(Request request,byte[] input){
        string storageRoot=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","..",".."));
        string[] parts=request.parts;Require(input.Length==0&&request.root==storageRoot&&parts!=null&&(parts.Length==2||parts.Length==4)&&Regex.IsMatch(parts[0]??"",@"^build-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")&&parts.All(SafeName)&&HashPattern.IsMatch(request.expectedSha256??""),"INVALID_REQUEST");
        string name=parts.Last();Require(parts.Length==2?(name=="published.pdf"||name=="sync-index.json"):(parts[1]=="source"&&parts[2]=="arcanatex-result"&&Path.GetExtension(name).Equals(".pdf",StringComparison.OrdinalIgnoreCase)),"INVALID_REQUEST");
        string grant=String.Join("/",parts)+"|"+request.expectedSha256;Require(grant==Environment.GetEnvironmentVariable("ARCANA_RETIRE_BUILD_PDF"),"ACCESS_DENIED");
        string drive=storageRoot.Substring(0,3);Require(GetDriveTypeW(drive)==3,"LOCAL_FIXED_DRIVE_REQUIRED");var handles=new List<SafeFileHandle>();
        try{SafeFileHandle current=CreateFileW("\\\\?\\"+drive,ReadAccess,ShareDirectory,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparseWin32,IntPtr.Zero);handles.Add(current);Inspect(current,true);CheckPath(current,drive);string expected=drive;
            foreach(string part in storageRoot.Substring(3).Split('\\').Concat(new[]{"workspace"}).Concat(parts.Take(parts.Length-1))){current=OpenChild(current,part,true);handles.Add(current);expected=Path.Combine(expected,part);CheckPath(current,expected);}
            using(var file=OpenChildWith(current,name,false,ReadAccess|0x10000,ShareFile,FileOpen)){string target=Path.Combine(expected,name);CheckPath(file,target);CheckRegularFileMetadata(file);Require(Sha(Bytes(file,target,128*1024*1024))==request.expectedSha256,"FILE_CHANGED");CheckPath(file,target);Require(RemoveByHandle(file),"SAVE_REPLACE_REFUSED");return new Response{Header=new{ok=true}};}
        }finally{for(int i=handles.Count-1;i>=0;i--)handles[i].Dispose();}
    }
    static string[] Names(SafeFileHandle directory){
        return ((List<object>)List(directory)).Select(x=>(string)x.GetType().GetProperty("name").GetValue(x,null)).ToArray();
    }
    static string[] Recoveries(SafeFileHandle state){
        var names=new HashSet<string>(Names(state),StringComparer.Ordinal); return names.Where(n=>RecoveryPattern.IsMatch(n)&&names.Contains(n+".ok")).OrderByDescending(n=>n,StringComparer.Ordinal).ToArray();
    }
    static bool RemoveStateFile(SafeFileHandle state,string dir,string name){
        try{using(var file=OpenChildWith(state,name,false,ReadAccess|0x10000,ShareFile,FileOpen)){
            CheckPath(file,Path.Combine(dir,name));return RemoveByHandle(file);
        }}catch(Rejected){return false;}
    }
    static object History(SafeFileHandle state,string dir,SafeFileHandle journals,string journalDir){
        return Names(state).Where(n=>BackupPattern.IsMatch(n)&&VerifiedBackup(state,dir,n,journals,journalDir)).OrderByDescending(n=>n,StringComparer.Ordinal).Select(n=>new{version=n,sha256=n.Substring(n.Length-68,64),created=n.Substring(2,21)}).ToArray();
    }
    static string ExpectedBackupZone(string name,SafeFileHandle journals,string journalDir){
        Require(BackupPattern.IsMatch(name),"INVALID_REQUEST");
        string expected=null,journal="j-"+name.Substring(2,54)+".json";
        if(Names(journals).Contains(journal,StringComparer.Ordinal)){
            using(var h=OpenChild(journals,journal,false)){
                var data=Json.Deserialize<Dictionary<string,object>>(new UTF8Encoding(false,true).GetString(Bytes(h,Path.Combine(journalDir,journal),16384)));
                Require((string)data["backup"]==name&&(string)data["baseSha256"]==name.Substring(name.Length-68,64),"SAVE_UNCERTAIN");expected=JournalZone(data);
            }
        }
        return expected;
    }
    static bool VerifiedBackup(SafeFileHandle state,string dir,string name,SafeFileHandle journals,string journalDir){
        if(!BackupPattern.IsMatch(name))return false;string expected=ExpectedBackupZone(name,journals,journalDir);
        using(var file=OpenChild(state,name,false)){
            string path=Path.Combine(dir,name);return Sha(Bytes(file,path,LargeBytes-1))==name.Substring(name.Length-68,64)&&ZoneHash(ReadZone(state,name,file,path))==expected;
        }
    }
    static bool Prune(SafeFileHandle state,string dir,SafeFileHandle journals,string journalDir){
        bool complete=true;
        string[] versions=Names(state).Where(n=>BackupPattern.IsMatch(n)).OrderByDescending(n=>n,StringComparer.Ordinal).ToArray();
        // Never prune a verified old generation based on an incomplete one.
        try{foreach(string version in versions)if(!VerifiedBackup(state,dir,version,journals,journalDir))return false;}catch(Rejected){return false;}
        foreach(string name in versions.Skip(3)){
            try{using(var file=OpenChildWith(state,name,false,ReadAccess|0x10000,ShareFile,FileOpen)){
                string path=Path.Combine(dir,name);CheckPath(file,path);using(var zone=CaptureZone(state,name,file,path)){
                    Require(ZoneHash(zone.Body)==ExpectedBackupZone(name,journals,journalDir)&&Sha(Bytes(file,path,LargeBytes-1))==name.Substring(name.Length-68,64),"SAVE_UNCERTAIN");zone.Verify(file,path);if(!RemoveByHandle(file))complete=false;}
            }}catch(Rejected){complete=false;}
        }
        return complete;
    }
    // Inspect only journals for this exact file/root. Never replace the source
    // during reconciliation. Unidentifiable artifacts are retained.
    static string Reconcile(Request request,SafeFileHandle parent,string dir,string rootId,SafeFileHandle state,string stateDir,SafeFileHandle backups,string backupDir){
        var names=new HashSet<string>(Names(state),StringComparer.Ordinal);
        var backupNames=new HashSet<string>(Names(backups),StringComparer.Ordinal);
        string result="none";
        foreach(string journal in names.Where(n=>JournalPattern.IsMatch(n)).OrderByDescending(n=>n,StringComparer.Ordinal)){
            string stamp=journal.Substring(2,journal.Length-7);
            if(names.Contains("c-"+stamp+".json")||names.Contains("a-"+stamp+".json"))continue;
            try{
                Dictionary<string,object> data;
                using(var h=OpenChild(state,journal,false))data=Json.Deserialize<Dictionary<string,object>>(new UTF8Encoding(false,true).GetString(Bytes(h,Path.Combine(stateDir,journal),16384)));
                string baseHash=(string)data["baseSha256"],newHash=(string)data["targetSha256"],backup=(string)data["backup"],tmp=(string)data["temp"],tempId=(string)data["tempIdentity"];
                Require((string)data["rootId"]==rootId&&(string)data["relative"]==String.Join("/",request.parts)&&HashPattern.IsMatch(baseHash)&&HashPattern.IsMatch(newHash)&&backup=="b-"+stamp+"-"+baseHash+".bak"&&TempPattern.IsMatch(tmp)&&Regex.IsMatch(tempId,"^[A-F0-9]{8}:[A-F0-9]{16}$"),"SAVE_UNCERTAIN");
                string disk;string expectedZone=JournalZone(data);
                using(var source=OpenChildWith(parent,request.parts.Last(),false,ReadAccess,ShareFile,FileOpen)){
                    string sourcePath=Path.Combine(dir,request.parts.Last());disk=Sha(Bytes(source,sourcePath,LargeBytes-1));
                    if(ZoneHash(ReadZone(parent,request.parts.Last(),source,sourcePath))!=expectedZone){result="conflict";continue;}
                    if(disk==newHash){
                        Require(backupNames.Contains(backup)&&VerifiedBackup(backups,backupDir,backup,state,stateDir),"SAVE_UNCERTAIN");
                        CreateVerified(state,stateDir,"c-"+stamp+".json",Encoding.UTF8.GetBytes(Json.Serialize(new{sha256=disk,reconciled=true})));
                        // Only after positively identifying a completed save.
                        Require(Prune(backups,backupDir,state,stateDir),"SAVE_UNCERTAIN");
                        result=result=="none"?"committed":result;
                    }else if(disk==baseHash){
                        // Only unlink a temp that was created by this exact
                        // transaction (identity, non-reparse, one link, path).
                        if(Names(parent).Contains(tmp,StringComparer.Ordinal)){
                            using(var abandoned=OpenChildWith(parent,tmp,false,WriteAccess,ShareFile,FileOpen)){
                                CheckPath(abandoned,Path.Combine(dir,tmp));
                                string tmpZone=ZoneHash(ReadZone(parent,tmp,abandoned,Path.Combine(dir,tmp)));
                                Require(tmpZone==null||tmpZone==expectedZone,"SAVE_UNCERTAIN");
                                Require(Inspect(abandoned,false).Identity==tempId&&RemoveByHandle(abandoned),"SAVE_UNCERTAIN");
                            }
                        }
                        if(backupNames.Contains(backup)){
                            Require(VerifiedBackup(backups,backupDir,backup,state,stateDir),"SAVE_UNCERTAIN");
                            using(var abandoned=OpenChildWith(backups,backup,false,WriteAccess,ShareFile,FileOpen)){
                                CheckPath(abandoned,Path.Combine(backupDir,backup));
                                Require(Sha(Bytes(abandoned,Path.Combine(backupDir,backup),LargeBytes-1))==baseHash&&ZoneHash(ReadZone(backups,backup,abandoned,Path.Combine(backupDir,backup)))==expectedZone,"SAVE_UNCERTAIN");
                                RenameByHandle(abandoned,backups,"aborted-"+backup,false);
                            }
                        }
                        CreateVerified(state,stateDir,"a-"+stamp+".json",Encoding.UTF8.GetBytes(Json.Serialize(new{sha256=disk,reconciled=true})));
                        result=result=="none"?"aborted":result;
                    }else result="conflict";
                }
            }catch(Exception){result="uncertain";}
        }
        return result;
    }
    static Response Reply(string rootId,object value,byte[] body=null){return new Response{Header=new{ok=true,rootId=rootId,value=value},Body=body};}
    static Response ExecuteWrite(Request request,byte[] input,SafeFileHandle parent,string dir,string rootId,string storageRoot){
        string name=request.parts[request.parts.Length-1],target=Path.Combine(dir,name);
        bool hasHash=request.expectedSha256!=null&&HashPattern.IsMatch(request.expectedSha256);
        if(request.op=="save"||request.op=="recovery")Require(hasHash,"INVALID_REQUEST");
        if(request.op=="save"||request.op=="recovery")ValidateEditable(input);
        var stateHandles=new List<SafeFileHandle>();
        try{
            string stateDir;var state=StateDirectory(storageRoot,"recovery",request.root,rootId,request.parts,stateHandles,out stateDir);
            // Cross-process serialization, including two app instances.
            var transactionLock=OpenChildWith(state,"transaction.lock",false,WriteAccess,0,OpenIf);
            stateHandles.Add(transactionLock);CheckPath(transactionLock,Path.Combine(stateDir,"transaction.lock"));
            string backupDir=null;SafeFileHandle backups=null;string reconciled="none";
            // A faulty/unavailable backup area must not prevent writing a new
            // durable unsaved draft. Existing transaction journals remain intact.
            if(request.op!="recovery"){
                try{backups=StateDirectory(storageRoot,"backups",request.root,rootId,request.parts,stateHandles,out backupDir);
                    reconciled=Reconcile(request,parent,dir,rootId,state,stateDir,backups,backupDir);
                }catch(Rejected){
                    if(request.op!="recovery-read"&&request.op!="recovery-list")throw;
                    reconciled="uncertain";
                }
            }
            if(request.op=="save"||request.op=="recovery-clear")Require(reconciled!="uncertain"&&reconciled!="conflict","SAVE_UNCERTAIN");
            if(request.op=="history")return Reply(rootId,History(backups,backupDir,state,stateDir));
            if(request.op=="history-read"){
                Require(request.version!=null&&BackupPattern.IsMatch(request.version),"INVALID_REQUEST");
                Require(VerifiedBackup(backups,backupDir,request.version,state,stateDir),"SAVE_VERIFY_FAILED");
                using(var backup=OpenChild(backups,request.version,false)){
                    byte[] data=Bytes(backup,Path.Combine(backupDir,request.version),LargeBytes-1);
                    Require(Sha(data)==request.version.Substring(request.version.Length-68,64),"SAVE_VERIFY_FAILED");
                    return Reply(rootId,new{requiresApproval=false,bytes=data.Length,sha256=Sha(data)},data);
                }
            }
            if(request.op=="recovery"){
                byte[] recoveryZone=null;bool zoneVerified=false;
                try{using(var source=OpenChild(parent,name,false)){recoveryZone=ReadZone(parent,name,source,target);zoneVerified=true;}}catch(Rejected){/* retain the draft even when source metadata cannot be verified */}
                byte[] head=Encoding.UTF8.GetBytes(Json.Serialize(new{baseSha256=request.expectedSha256,sha256=Sha(input),relative=String.Join("/",request.parts),bytes=input.Length,zoneVerified=zoneVerified,zoneSha256=ZoneHash(recoveryZone)})+"\n");
                byte[] payload=new byte[head.Length+input.Length];Buffer.BlockCopy(head,0,payload,0,head.Length);Buffer.BlockCopy(input,0,payload,head.Length,input.Length);
                string recovery="r-"+DateTime.UtcNow.ToString("yyyyMMddHHmmssfffffff",System.Globalization.CultureInfo.InvariantCulture)+"-"+Guid.NewGuid().ToString("N")+"-"+Sha(input)+".bin";
                // An immutable record plus a verified commit marker. A failed
                // or interrupted write does not invalidate earlier records.
                string temp="tmp-"+Guid.NewGuid().ToString("N"),freshId;
                using(var staging=OpenChildWith(state,temp,false,WriteAccess,ShareFile,CreateNew)){
                    bool renamed=false;
                    try{
                        WriteVerified(staging,Path.Combine(stateDir,temp),payload);
                        PutZone(state,temp,staging,Path.Combine(stateDir,temp),recoveryZone);
                        freshId=Inspect(staging,false).Identity;
                        RenameByHandle(staging,state,recovery,false);renamed=true;
                    }finally{if(!renamed)RemoveByHandle(staging);}
                }
                using(var reopened=OpenChild(state,recovery,false)){
                    Require(Inspect(reopened,false).Identity==freshId&&Sha(Bytes(reopened,Path.Combine(stateDir,recovery),payload.Length))==Sha(payload),"SAVE_VERIFY_FAILED");
                    VerifyZone(state,recovery,reopened,Path.Combine(stateDir,recovery),recoveryZone);
                }
                CreateVerified(state,stateDir,recovery+".ok",Encoding.ASCII.GetBytes(Sha(payload)));
                foreach(string obsolete in Recoveries(state).Where(n=>n!=recovery)){
                    if(RemoveStateFile(state,stateDir,obsolete+".ok"))RemoveStateFile(state,stateDir,obsolete);
                }
                return Reply(rootId,new{sha256=Sha(input)});
            }
            string[] recoveries=Recoveries(state);
            if(request.op=="recovery-list")return Reply(rootId,new{exists=recoveries.Length>0});
            if(request.op=="recovery-read"||request.op=="recovery-clear"){
                if(recoveries.Length==0)return Reply(rootId,new{exists=false,reconciled=reconciled});
                string recovery=recoveries[0];
                using(var file=OpenChildWith(state,recovery,false,ReadAccess|(request.op=="recovery-clear"?0x10000u:0u),ShareFile,FileOpen)){
                    byte[] payload=Bytes(file,Path.Combine(stateDir,recovery),LargeBytes+16384);
                    using(var marker=OpenChild(state,recovery+".ok",false)){Require(Encoding.ASCII.GetString(Bytes(marker,Path.Combine(stateDir,recovery+".ok"),64))==Sha(payload),"SAVE_VERIFY_FAILED");} int split=Array.IndexOf(payload,(byte)10);Require(split>0&&split<=16384,"SAVE_VERIFY_FAILED");
                    var meta=Json.Deserialize<Dictionary<string,object>>(new UTF8Encoding(false,true).GetString(payload,0,split));
                    Require(ZoneHash(ReadZone(state,recovery,file,Path.Combine(stateDir,recovery)))==JournalZone(meta),"SAVE_VERIFY_FAILED");
                    byte[] body=new byte[payload.Length-split-1];Buffer.BlockCopy(payload,split+1,body,0,body.Length);
                    string hash=Sha(body);Require((string)meta["sha256"]==hash&&HashPattern.IsMatch((string)meta["baseSha256"])&&
                        (string)meta["relative"]==String.Join("/",request.parts)&&Convert.ToInt32(meta["bytes"])==body.Length&&recovery.Substring(recovery.Length-68,64)==hash,"SAVE_VERIFY_FAILED");
                    if(request.op=="recovery-clear"){
                        Require(request.expectedSha256==hash,"FILE_CHANGED");
                        // A renderer cannot erase an unsaved recovery simply
                        // by knowing its hash. The actual disk must match.
                        using(var source=OpenChild(parent,name,false)){
                            Require(Sha(Bytes(source,target,LargeBytes-1))==hash,"FILE_CHANGED");
                            foreach(string obsolete in recoveries.Skip(1)){Require(RemoveStateFile(state,stateDir,obsolete+".ok"),"SAVE_REPLACE_REFUSED"); Require(RemoveStateFile(state,stateDir,obsolete),"SAVE_REPLACE_REFUSED");} Require(RemoveStateFile(state,stateDir,recovery+".ok"),"SAVE_REPLACE_REFUSED");
                            Require(RemoveByHandle(file),"SAVE_REPLACE_REFUSED");return Reply(rootId,new{cleared=true});
                        }
                    }
                    return Reply(rootId,new{exists=true,requiresApproval=false,bytes=body.Length,sha256=hash,baseSha256=(string)meta["baseSha256"],reconciled=reconciled},body);
                }
            }
            Require(request.op=="save","INVALID_REQUEST");
            // Hold the current source against competing data writers; Windows
            // POSIX rename allows atomic replacement while old read handle lives.
            using(var old=OpenChildWith(parent,name,false,ReadAccess|ReadControl,ShareReadDelete,FileOpen)){
                var original=Bytes(old,target,LargeBytes-1);ValidateEditable(original);
                string oldHash=Sha(original),newHash=Sha(input);
                Require(oldHash==request.expectedSha256,"FILE_CHANGED");
                PreserveEncoding(original,input);
                Require((Inspect(old,false).Attributes&1)==0,"ACCESS_DENIED");
                if(oldHash==newHash)return Reply(rootId,new{sha256=newHash,bytes=input.Length,changed=false,pruned=true});
                using(var zone=CaptureZone(parent,name,old,target)){
                byte[] originalSecurity=FileSecurity(old);
                string stamp=DateTime.UtcNow.ToString("yyyyMMddHHmmssfffffff",System.Globalization.CultureInfo.InvariantCulture)+"-"+Guid.NewGuid().ToString("N");
                string backup="b-"+stamp+"-"+oldHash+".bak";
                string tmp="arcanatex-tmp-"+Guid.NewGuid().ToString("N")+".tmp";
                // Journal persists before replacement; commit marker only after
                // byte/path verification. Never drop older versions on failure.
                string freshId;
                using(var fresh=OpenChildWith(parent,tmp,false,WriteAccess,ShareFile,CreateNew)){
                    bool renamed=false;
                    try{
                        freshId=Inspect(fresh,false).Identity;
                        var journal=Encoding.UTF8.GetBytes(Json.Serialize(new{rootId=rootId,relative=String.Join("/",request.parts),baseSha256=oldHash,targetSha256=newHash,backup=backup,temp=tmp,tempIdentity=freshId,zoneSha256=ZoneHash(zone.Body),prepared=DateTime.UtcNow.ToString("o")}));
                        CreateVerified(state,stateDir,"j-"+stamp+".json",journal);
                        CreateVerified(backups,backupDir,backup,original,zone.Body);
                        Require(VerifiedBackup(backups,backupDir,backup,state,stateDir),"SAVE_VERIFY_FAILED");
                        WriteVerified(fresh,Path.Combine(dir,tmp),input);
                        PutZone(parent,tmp,fresh,Path.Combine(dir,tmp),zone.Body);
                        Require(FileSecurity(fresh).SequenceEqual(originalSecurity),"SECURITY_METADATA_UNVERIFIED");
                        freshId=Inspect(fresh,false).Identity;
                        Require(Sha(Bytes(old,target,LargeBytes-1))==oldHash,"FILE_CHANGED");
                        using(var current=OpenChildWith(parent,name,false,ReadAccess,ShareReadDelete,FileOpen)){
                            Require(Inspect(current,false).Identity==Inspect(old,false).Identity&&Sha(Bytes(current,target,LargeBytes-1))==oldHash,"FILE_CHANGED");
                        }
                        zone.Verify(old,target);VerifyZone(parent,tmp,fresh,Path.Combine(dir,tmp),zone.Body);
                        CheckPath(parent,dir);
                        RenameByHandle(fresh,parent,name,true);
                        renamed=true;
                    }finally{if(!renamed)RemoveByHandle(fresh);}
                }
                try{
                    using(var reopened=OpenChild(parent,name,false)){
                        string reopenedId=Inspect(reopened,false).Identity; string reopenedHash=Sha(Bytes(reopened,target,LargeBytes-1)); Require(reopenedId==freshId&&reopenedHash==newHash,"SAVE_VERIFY_FAILED");
                        VerifyZone(parent,name,reopened,target,zone.Body);
                        CreateVerified(state,stateDir,"c-"+stamp+".json",Encoding.UTF8.GetBytes(Json.Serialize(new{sha256=newHash,committed=DateTime.UtcNow.ToString("o")})));
                    }
                }catch(Rejected error){Console.Error.WriteLine("Post-rename verification: "+error.Code);throw new Rejected("SAVE_UNCERTAIN");}
                catch(Exception error){Console.Error.WriteLine("Post-rename verification: "+error.GetType().Name);throw new Rejected("SAVE_UNCERTAIN");}
                bool pruned=Prune(backups,backupDir,state,stateDir);
                return Reply(rootId,new{sha256=newHash,bytes=input.Length,changed=true,pruned=pruned});
                }
            }
        }finally{for(int i=stateHandles.Count-1;i>=0;i--)stateHandles[i].Dispose();}
    }
}
