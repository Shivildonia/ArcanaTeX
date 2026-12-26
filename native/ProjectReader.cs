// ArcanaTeX Windows project helper. No network or shell operation.
// Open one component at a time relative to an already validated directory handle.
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static partial class ProjectReader {
    const uint Directory = 0x10, Reparse = 0x400, Offline = 0x1000, RecallOnOpen = 0x40000, RecallOnData = 0x400000, Device = 0x40;
    const uint DeniedAttributes = Reparse | Offline | RecallOnOpen | RecallOnData | Device;
    const uint ReadAccess = 0x100081; // SYNCHRONIZE | FILE_READ_ATTRIBUTES | FILE_READ_DATA/LIST_DIRECTORY
    const uint ShareDirectory = 3, ShareFile = 1; // no share-delete; files also deny competing writes
    const uint OpenExisting = 3, BackupSemantics = 0x02000000, OpenReparseWin32 = 0x00200000;
    const uint FileOpen = 1, OpenReparse = 0x00200000, Sync = 0x20, DirectoryOnly = 1, FileOnly = 0x40;
    const uint CaseInsensitive = 0x40, DontReparse = 0x1000;
    const int MaxBytes = 64 * 1024 * 1024, LargeBytes = 16 * 1024 * 1024, MaxEntries = 2000, MaxDepth = 32, MaxName = 255;
    static readonly HashSet<string> TextExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".tex", ".bib", ".sty", ".cls", ".bst", ".txt" };
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024, RecursionLimit = 48 };

    [StructLayout(LayoutKind.Sequential)] struct UnicodeString { public ushort Length, MaximumLength; public IntPtr Buffer; }
    [StructLayout(LayoutKind.Sequential)] struct ObjectAttributes { public int Length; public IntPtr RootDirectory, ObjectName; public uint Attributes; public IntPtr SecurityDescriptor, SecurityQualityOfService; }
    [StructLayout(LayoutKind.Sequential)] struct IoStatusBlock { public IntPtr Status, Information; }
    [StructLayout(LayoutKind.Sequential)] struct FileInfo {
        public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime, LastAccessTime, LastWriteTime;
        public uint VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        public long Size { get { return ((long)SizeHigh << 32) | SizeLow; } }
        public string Identity { get { return VolumeSerial.ToString("X8") + ":" + IndexHigh.ToString("X8") + IndexLow.ToString("X8"); } }
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetDriveTypeW(string root);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("ntdll.dll")] static extern int NtCreateFile(out SafeFileHandle handle, uint access, ref ObjectAttributes attrs, out IoStatusBlock status, IntPtr allocationSize, uint fileAttributes, uint share, uint disposition, uint options, IntPtr ea, uint eaLength);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint GetFileType(SafeFileHandle handle);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, uint capacity, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int informationClass, IntPtr buffer, uint size);

    sealed class Rejected : Exception { public readonly string Code; public Rejected(string code) { Code = code; } }
    sealed class Request { public string op { get; set; } public string root { get; set; } public string rootId { get; set; } public string[] parts { get; set; } public string approvedVersion { get; set; } public string expectedSha256 { get; set; } public int bodyBytes { get; set; } public string version { get; set; } public string sourcePath {get;set;} public string newName {get;set;} public string parentIdentity {get;set;} public string fileIdentity {get;set;} }
    sealed class ReadValue { public object Metadata; public byte[] Body; }
    sealed class Response { public object Header; public byte[] Body; }
    static void Require(bool ok, string code) { if (!ok) throw new Rejected(code); }
    static bool SafeName(string value) {
        if (String.IsNullOrEmpty(value) || value.Length > MaxName || value == "." || value == ".." || value.EndsWith(" ") || value.EndsWith(".")) return false;
        foreach (char c in value) if (c < 32 || c == 127 || "\\/:*?\"<>|".IndexOf(c) >= 0) return false;
        string stem = value.Split('.')[0].TrimEnd(' ').ToUpperInvariant();
        if (stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL" || stem == "CONIN$" || stem == "CONOUT$") return false;
        if (stem.Length == 4 && (stem.StartsWith("COM") || stem.StartsWith("LPT")) && "123456789¹²³".IndexOf(stem[3]) >= 0) return false;
        return true;
    }
    static bool IsText(string name) { return TextExtensions.Contains(Path.GetExtension(name)) || name.Equals("latexmkrc", StringComparison.OrdinalIgnoreCase) || name.Equals(".latexmkrc", StringComparison.OrdinalIgnoreCase); }
    static FileInfo Inspect(SafeFileHandle handle, bool directory) {
        FileInfo info;
        Require(handle != null && !handle.IsInvalid && GetFileType(handle) == 1, "ACCESS_DENIED");
        if (!GetFileInformationByHandle(handle, out info)) throw new Rejected("ACCESS_DENIED");
        Require((info.Attributes & DeniedAttributes) == 0, "LINK_OR_OFFLINE");
        Require(((info.Attributes & Directory) != 0) == directory, "WRONG_TYPE");
        if (!directory) Require(info.Links == 1, "HARD_LINK");
        return info;
    }
    static string FinalPath(SafeFileHandle handle) {
        StringBuilder buffer = new StringBuilder(32768);
        uint length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, 0);
        Require(length > 0 && length < buffer.Capacity, "PATH_UNVERIFIED");
        return buffer.ToString();
    }
    static void CheckPath(SafeFileHandle handle, string expected) {
        Require(String.Equals(FinalPath(handle).TrimEnd('\\'), ("\\\\?\\" + expected).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase), "PATH_CHANGED");
    }
    static SafeFileHandle OpenChild(SafeFileHandle parent, string name, bool directory) {
        return OpenChildWith(parent,name,directory,ReadAccess,directory ? ShareDirectory : ShareFile,FileOpen);
    }
    static SafeFileHandle OpenChildWith(SafeFileHandle parent, string name, bool directory,uint access,uint share,uint disposition) {
        Require(SafeName(name), "INVALID_NAME");
        return OpenNativeRelative(parent,name,directory,access,share,disposition);
    }
    // Internal callers only: ordinary child names or a verified child plus the fixed Zone suffix.
    static SafeFileHandle OpenNativeRelative(SafeFileHandle parent,string name,bool directory,uint access,uint share,uint disposition) {
        IntPtr nameBuffer = IntPtr.Zero, nameStruct = IntPtr.Zero;
        SafeFileHandle child = null;
        try {
            nameBuffer = Marshal.StringToHGlobalUni(name);
            UnicodeString us = new UnicodeString { Length=(ushort)(name.Length*2), MaximumLength=(ushort)((name.Length+1)*2), Buffer=nameBuffer };
            nameStruct = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeString)));
            Marshal.StructureToPtr(us, nameStruct, false);
            ObjectAttributes oa = new ObjectAttributes { Length=Marshal.SizeOf(typeof(ObjectAttributes)), RootDirectory=parent.DangerousGetHandle(), ObjectName=nameStruct, Attributes=CaseInsensitive | DontReparse };
            IoStatusBlock ios;
            int status = NtCreateFile(out child, access, ref oa, out ios, IntPtr.Zero, 0, share, disposition, Sync | OpenReparse | (directory ? DirectoryOnly : FileOnly), IntPtr.Zero, 0);
            GC.KeepAlive(parent);
            Require(status >= 0 && child != null && !child.IsInvalid, "OPEN_REFUSED");
            Inspect(child, directory);
            SafeFileHandle result = child; child = null; return result;
        } finally { if (child != null) child.Dispose(); if (nameStruct != IntPtr.Zero) Marshal.FreeHGlobal(nameStruct); if (nameBuffer != IntPtr.Zero) Marshal.FreeHGlobal(nameBuffer); }
    }
    static object List(SafeFileHandle handle) {
        var results = new List<object>();
        const int Capacity = 65536, NameOffset = 104;
        IntPtr buffer = Marshal.AllocHGlobal(Capacity);
        bool restart = true;
        try {
            while (true) {
                // FileIdBothDirectoryRestartInfo=11, FileIdBothDirectoryInfo=10.
                bool ok = GetFileInformationByHandleEx(handle, restart ? 11 : 10, buffer, Capacity); restart=false;
                if (!ok) { if (Marshal.GetLastWin32Error() == 18) break; throw new Rejected("LIST_REFUSED"); }
                int offset=0;
                for (;;) {
                    Require(offset >= 0 && offset <= Capacity-NameOffset, "LIST_INVALID");
                    IntPtr item=IntPtr.Add(buffer,offset);
                    int next=Marshal.ReadInt32(item,0), nameBytes=Marshal.ReadInt32(item,60);
                    uint attrs=unchecked((uint)Marshal.ReadInt32(item,56));
                    long size=Marshal.ReadInt64(item,40);
                    Require(nameBytes >= 0 && nameBytes % 2 == 0 && nameBytes <= Capacity-offset-NameOffset, "LIST_INVALID");
                    string name=Marshal.PtrToStringUni(IntPtr.Add(item,NameOffset),nameBytes/2);
                    if (name != "." && name != "..") {
                        Require(results.Count < MaxEntries, "TOO_MANY_ENTRIES");
                        bool isDir=(attrs & Directory)!=0;
                        bool safe=SafeName(name) && (attrs & DeniedAttributes)==0;
                        results.Add(new { name=name, kind=!safe ? "blocked" : isDir ? "directory" : IsText(name) ? "text" : "binary", size=isDir ? 0L : Math.Max(0L,size) });
                    }
                    if (next==0) break;
                    Require(next >= NameOffset && next <= Capacity-offset, "LIST_INVALID"); offset += next;
                }
            }
            return results;
        } finally { Marshal.FreeHGlobal(buffer); }
    }
    static ReadValue Read(SafeFileHandle handle, string expected, string approvedVersion) {
        FileInfo before=Inspect(handle,false);
        Require(before.Size >= 0 && before.Size <= MaxBytes, "FILE_TOO_LARGE");
        CheckPath(handle,expected);
        string version=before.Identity+":"+before.Size.ToString(System.Globalization.CultureInfo.InvariantCulture)+":"+before.LastWriteTime.dwHighDateTime.ToString("X8")+before.LastWriteTime.dwLowDateTime.ToString("X8");
        if(approvedVersion!=null) Require(String.Equals(approvedVersion,version,StringComparison.Ordinal),"FILE_CHANGED");
        if(before.Size>=LargeBytes && approvedVersion==null)
            return new ReadValue { Metadata=new { requiresApproval=true, bytes=before.Size, version=version }, Body=null };
        byte[] bytes=new byte[(int)before.Size];
        using (var stream=new FileStream(handle,FileAccess.Read,8192,false)) {
            int count=0;
            while (count<bytes.Length) { int n=stream.Read(bytes,count,bytes.Length-count); Require(n>0,"FILE_CHANGED"); count+=n; }
            Require(stream.ReadByte()==-1,"FILE_CHANGED");
            FileInfo after=Inspect(handle,false);
            Require(before.Identity==after.Identity && before.Size==after.Size && before.LastWriteTime.dwHighDateTime==after.LastWriteTime.dwHighDateTime && before.LastWriteTime.dwLowDateTime==after.LastWriteTime.dwLowDateTime,"FILE_CHANGED");
            CheckPath(handle,expected);
        }
        bool bom=bytes.Length>=3 && bytes[0]==0xef && bytes[1]==0xbb && bytes[2]==0xbf;
        // Validate every byte using a strict stateful decoder with a bounded scratch
        // array. Do not allocate a second whole-file UTF-16 string or JSON-escape it.
        int crlf=0, lf=0, cr=0, currentLine=0, maxLine=0;
        bool pendingCr=false;
        try {
            Decoder decoder=new UTF8Encoding(false,true).GetDecoder();
            char[] chars=new char[65536];
            int offset=bom?3:0;
            while(offset<bytes.Length) {
                int chunk=Math.Min(32768,bytes.Length-offset);
                int count=decoder.GetChars(bytes,offset,chunk,chars,0,offset+chunk==bytes.Length);
                offset+=chunk;
                for(int i=0;i<count;i++) {
                    char c=chars[i]; Require(c>=32 || c=='\r' || c=='\n' || c=='\t' || c=='\f',"BINARY_CONTENT");
                    if(pendingCr){pendingCr=false;if(c=='\n'){crlf++;continue;}cr++;}
                    if(c=='\r'||c=='\n'){maxLine=Math.Max(maxLine,currentLine);currentLine=0;if(c=='\r')pendingCr=true;else lf++;}else currentLine++;
                }
            }
            if(pendingCr)cr++;
            maxLine=Math.Max(maxLine,currentLine);
        } catch(DecoderFallbackException){throw new Rejected("INVALID_UTF8");}
        int types=(crlf>0?1:0)+(lf>0?1:0)+(cr>0?1:0);
        string eol=types>1?"mixed":crlf>0?"CRLF":lf>0?"LF":cr>0?"CR":"none";
        string hash; using(var sha=SHA256.Create()) hash=BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-",String.Empty);
        return new ReadValue { Metadata=new { requiresApproval=false, bom=bom, eol=eol, sha256=hash, bytes=bytes.Length, lines=crlf+lf+cr+1, maxLine=maxLine }, Body=bytes };
    }
    // Main-only build snapshot read. The same handle/root and link checks apply;
    // binary resources are copied byte-for-byte, never decoded as editor text.
    static ReadValue ReadSnapshot(SafeFileHandle handle,string expected,long limit=MaxBytes) {
        FileInfo before=Inspect(handle,false);Require(before.Size>=0&&before.Size<=limit,"FILE_TOO_LARGE");CheckPath(handle,expected);
        byte[] bytes=new byte[(int)before.Size];
        using(var stream=new FileStream(handle,FileAccess.Read,8192,false)) {
            int n=0;while(n<bytes.Length){int got=stream.Read(bytes,n,bytes.Length-n);Require(got>0,"FILE_CHANGED");n+=got;}
            Require(stream.ReadByte()==-1,"FILE_CHANGED");FileInfo after=Inspect(handle,false);
            Require(before.Identity==after.Identity&&before.Size==after.Size&&before.LastWriteTime.dwHighDateTime==after.LastWriteTime.dwHighDateTime&&before.LastWriteTime.dwLowDateTime==after.LastWriteTime.dwLowDateTime,"FILE_CHANGED");CheckPath(handle,expected);
        }
        string hash;using(var sha=SHA256.Create())hash=BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-",String.Empty);
        return new ReadValue{Metadata=new{requiresApproval=false,bytes=bytes.Length,sha256=hash},Body=bytes};
    }
    // Opened text files only: stream a digest, return no body and never mutate.
    static ReadValue CheckText(SafeFileHandle handle,string expected) {
        FileInfo before=Inspect(handle,false);Require(before.Size>=0&&before.Size<=MaxBytes,"FILE_TOO_LARGE");CheckPath(handle,expected);
        string hash;
        using(var stream=new FileStream(handle,FileAccess.Read,65536,false))using(var sha=SHA256.Create()) {
            byte[] chunk=new byte[65536];long left=before.Size;
            while(left>0){int n=stream.Read(chunk,0,(int)Math.Min(left,chunk.Length));Require(n>0,"FILE_CHANGED");sha.TransformBlock(chunk,0,n,chunk,0);left-=n;}
            Require(stream.ReadByte()==-1,"FILE_CHANGED");sha.TransformFinalBlock(new byte[0],0,0);hash=BitConverter.ToString(sha.Hash).Replace("-",String.Empty);
            FileInfo after=Inspect(handle,false);
            Require(stream.Position==before.Size&&before.Identity==after.Identity&&before.Size==after.Size&&before.LastWriteTime.dwHighDateTime==after.LastWriteTime.dwHighDateTime&&before.LastWriteTime.dwLowDateTime==after.LastWriteTime.dwLowDateTime,"FILE_CHANGED");CheckPath(handle,expected);
        }
        return new ReadValue{Metadata=new{sha256=hash,size=before.Size},Body=null};
    }
    static bool Overlaps(string a,string b){a=a.TrimEnd('\\');b=b.TrimEnd('\\');return String.Equals(a,b,StringComparison.OrdinalIgnoreCase)||a.StartsWith(b+"\\",StringComparison.OrdinalIgnoreCase)||b.StartsWith(a+"\\",StringComparison.OrdinalIgnoreCase);}
    static Response Execute(Request request,byte[] input) {
        if(request!=null&&request.op=="export-pdf")return ExportPdf(request,input);
        if(request!=null&&request.op=="retire-build-pdf")return RetireBuildPdf(request,input);
        if(request!=null&&(request.op=="cache-audit"||request.op=="cache-sync"||request.op=="cache-clean"||request.op=="run-audit"||request.op=="run-clean"||request.op=="cache-usage"||request.op=="retention-load"||request.op=="retention-save"||request.op=="retention-clean"))return CacheOperation(request,input);
        Require(request!=null && (request.op=="open" || request.op=="list" || request.op=="read" || request.op=="snapshot-read" || request.op=="sidebar-text" || request.op=="sidebar-image" || request.op=="check-text" || request.op=="save" || request.op=="recovery" || request.op=="history" || request.op=="history-read" || request.op=="recovery-list" || request.op=="recovery-read" || request.op=="recovery-clear" || ImageOp(request.op)),"INVALID_REQUEST");
        // Independent root grant, provided by Main exclusively after the folder
        // picker or from its current opaque-ID session. No renderer root argument.
        string grant=Environment.GetEnvironmentVariable("ARCANA_APPROVED_PROJECT_ROOT");
        Require(!String.IsNullOrEmpty(grant)&&String.Equals(request.root,grant,StringComparison.OrdinalIgnoreCase),"PROJECT_ROOT_DENIED");
        Require(request.root!=null && request.root.Length<=1024 && request.root.Length>3 && request.root[1]==':' && request.root[2]=='\\' && ((request.root[0]>='A' && request.root[0]<='Z') || (request.root[0]>='a' && request.root[0]<='z')),"LOCAL_ROOT_REQUIRED");
        string drive=request.root.Substring(0,3);
        Require(Char.ToUpperInvariant(request.root[0])!='G',"LOCAL_ROOT_REQUIRED");
        Require(GetDriveTypeW(drive)==3,"LOCAL_FIXED_DRIVE_REQUIRED");
        string[] rootParts=request.root.Substring(3).Split('\\');
        Require(rootParts.Length<=MaxDepth,"DEPTH_LIMIT");
        string[] parts=request.parts??new string[0];
        Require(parts.Length<=MaxDepth,"DEPTH_LIMIT");
        foreach(string name in rootParts) Require(SafeName(name),"INVALID_ROOT");
        foreach(string name in parts) Require(SafeName(name),"INVALID_NAME");
        // The layout is relative to the development/app installation, never
        // to an untrusted root. C:\ArcanaTeX\development\dist-electron\native
        // resolves to C:\ArcanaTeX. Reject its private areas and ancestors.
        string storageRoot=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","..",".."));
        foreach(string area in new[]{"app","development","backups","recovery","workspace","config","project_idea"})Require(!Overlaps(request.root,Path.Combine(storageRoot,area)),"PROJECT_ROOT_DENIED");
        Require(request.op!="open" || parts.Length==0,"INVALID_REQUEST");
        bool checkText=request.op=="check-text";
        Require(request.op!="read" && !checkText || (parts.Length>0 && IsText(parts[parts.Length-1])),"UNSUPPORTED_FILE");
        bool sidebarText=request.op=="sidebar-text",sidebarImage=request.op=="sidebar-image";
        bool snapshotRead=request.op=="snapshot-read"||sidebarText||sidebarImage;Require(!snapshotRead||parts.Length>0,"INVALID_REQUEST");
        if(sidebarText)Require(IsText(parts[parts.Length-1]),"UNSUPPORTED_FILE");
        if(sidebarImage){string ext=Path.GetExtension(parts[parts.Length-1]).ToLowerInvariant();Require(ext==".png"||ext==".jpg"||ext==".jpeg"||ext==".webp","UNSUPPORTED_FILE");}
        bool imageOperation=ImageOp(request.op); bool imageDirectory=request.op=="image-folder"||request.op=="image-trash-list"; bool writeOperation=request.op!="open"&&request.op!="list"&&request.op!="read"&&!snapshotRead&&!checkText;
        if(writeOperation){
            Require(imageOperation?(imageDirectory||parts.Length>0&&ImageName(parts[parts.Length-1])):parts.Length>0&&IsText(parts[parts.Length-1]),"UNSUPPORTED_FILE");
        }
        var handles=new List<SafeFileHandle>();
        try {
            SafeFileHandle current=CreateFileW("\\\\?\\"+drive,ReadAccess,ShareDirectory,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparseWin32,IntPtr.Zero);
            handles.Add(current); Inspect(current,true); CheckPath(current,drive);
            string expected=drive;
            for(int i=0;i<rootParts.Length;i++){string component=rootParts[i];current=writeOperation&&i==rootParts.Length-1?OpenChildWith(current,component,true,ReadAccess|2|4|0x20,ShareDirectory,FileOpen):OpenChild(current,component,true); handles.Add(current); expected=Path.Combine(expected,component); CheckPath(current,expected); }
            SafeFileHandle rootHandle=current;
            string rootExpected=expected;
            string rootId=Inspect(rootHandle,true).Identity;
            if(request.op!="open") Require(request.rootId==rootId,"ROOT_CHANGED");
            if(writeOperation){
                int parentDepth=imageOperation&&imageDirectory?parts.Length:parts.Length-1; for(int i=0;i<parentDepth;i++){current=i==parentDepth-1?OpenChildWith(current,parts[i],true,ReadAccess|2|4|0x20,ShareDirectory,FileOpen):OpenChild(current,parts[i],true);handles.Add(current);expected=Path.Combine(expected,parts[i]);CheckPath(current,expected);}
                return imageOperation?ExecuteImage(request,current,expected,rootId,storageRoot):ExecuteWrite(request,input,current,expected,rootId,storageRoot);
            }
            for(int i=0;i<parts.Length;i++) {
                bool directory=(request.op!="read"&&!snapshotRead&&!checkText) || i<parts.Length-1;
                current=OpenChild(current,parts[i],directory); handles.Add(current); expected=Path.Combine(expected,parts[i]); CheckPath(current,expected);
            }
            ReadValue read=checkText?CheckText(current,expected):snapshotRead?ReadSnapshot(current,expected,sidebarText?16*1048576-1:sidebarImage?8*1048576:MaxBytes):request.op=="read"?Read(current,expected,request.approvedVersion):null;
            object value=read!=null?read.Metadata:List(current);
            CheckPath(rootHandle,rootExpected); Require(Inspect(rootHandle,true).Identity==rootId,"ROOT_CHANGED");
            if(request.op!="read"&&!snapshotRead&&!checkText) CheckPath(current,expected);
            return new Response { Header=new { ok=true, rootId=rootId, value=value }, Body=read==null?null:read.Body };
        } finally { for(int i=handles.Count-1;i>=0;i--) if(handles[i]!=null) handles[i].Dispose(); }
    }
    static int Main(string[] args) {
        // Effective administrator token only, no path or project operations.
        if(args.Length!=0){
            if(args.Length==2&&args[0]=="--project-build-lease")return ProjectBuildLease(args[1]);
            if(args.Length!=1||args[0]!="--elevation-status")return 2;
            try{using(var identity=System.Security.Principal.WindowsIdentity.GetCurrent()){
                Console.WriteLine(new System.Security.Principal.WindowsPrincipal(identity).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator)?"ELEVATED":"STANDARD");return 0;
            }}catch{return 3;}
        }
        Console.InputEncoding=new UTF8Encoding(false,true); Console.OutputEncoding=new UTF8Encoding(false);
        try {
            Stream stdin=Console.OpenStandardInput();
            var headerBytes=new List<byte>();int next;
            while((next=stdin.ReadByte())!=-1&&next!=10){Require(headerBytes.Count<16384,"INVALID_REQUEST");headerBytes.Add((byte)next);}
            Require(next==10,"INVALID_REQUEST");
            string line=new UTF8Encoding(false,true).GetString(headerBytes.ToArray());
            var request=Json.Deserialize<Request>(line);
            Require(request!=null&&request.bodyBytes>=0&&(request.op=="export-pdf"?request.bodyBytes<=128*1024*1024:request.bodyBytes<LargeBytes),"INVALID_REQUEST");
            Require(request.bodyBytes==0||request.op=="save"||request.op=="recovery"||request.op=="export-pdf"||request.op=="cache-sync"||request.op=="cache-clean"||request.op=="run-clean"||request.op=="retention-save"||request.op=="retention-clean","INVALID_REQUEST");
            byte[] input=new byte[request.bodyBytes];
            int received=0;while(received<input.Length){int n=stdin.Read(input,received,input.Length-received);Require(n>0,"INVALID_REQUEST");received+=n;}
            Require(stdin.ReadByte()==-1,"INVALID_REQUEST");
            Response response=Execute(request,input);
            // One UTF-8 JSON header line followed by exactly the validated raw bytes.
            // This avoids multi-hundred-megabyte JSON escape expansion.
            byte[] header=Encoding.UTF8.GetBytes(Json.Serialize(response.Header)+"\n");
            Stream output=Console.OpenStandardOutput();output.Write(header,0,header.Length);
            if(response.Body!=null)output.Write(response.Body,0,response.Body.Length);
            output.Flush(); return 0;
        } catch(Rejected error) { Console.WriteLine(Json.Serialize(new { ok=false, code=error.Code })); return 0; }
        catch(Exception) { Console.WriteLine("{\"ok\":false,\"code\":\"READ_REFUSED\"}"); return 0; }
    }
}
