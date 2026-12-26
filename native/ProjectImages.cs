// Image operations only. All paths are confined by the existing native
// handle-relative traversal, root identity, and no-link/no-overwrite checks.
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal static partial class ProjectReader {
    const int ImageLimit=64*1048576;
    static readonly HashSet<string> ImageExtensions=new HashSet<string>(StringComparer.OrdinalIgnoreCase){".png",".jpg",".jpeg",".webp",".pdf",".eps",".svg",".gif",".bmp",".tif",".tiff"};
    static readonly Regex TrashId=new Regex("^[a-f0-9]{32}$",RegexOptions.CultureInvariant);
    sealed class ImageTrash {
        public string id {get;set;} public string[] parts {get;set;}
        public string sha256 {get;set;} public int bytes {get;set;}
        public string parentId {get;set;} public string rootId {get;set;}
        public string security {get;set;} public string created {get;set;} public string zoneSha256 {get;set;}
    }
    static bool ImageName(string name){return SafeName(name)&&ImageExtensions.Contains(Path.GetExtension(name));}
    static bool ImageOp(string op){return op=="image-folder"||op=="image-stat"||op=="image-add"||op=="image-delete"||op=="image-rename"||op=="image-trash-list"||op=="image-restore";}
    static bool ImagePart(string name){return SafeName(name)&&!new[]{".git",".svn",".hg","node_modules","arcanatex-result"}.Contains(name,StringComparer.OrdinalIgnoreCase);}
    static string ImageHash(byte[] data){return Sha(data);}
    static string[] ImportParts(string full,string storageRoot){
        Require(full!=null&&full.Length>3&&full.Length<=1024&&full[1]==':'&&full[2]=='\\'&&Char.ToUpperInvariant(full[0])!='G'&&GetDriveTypeW(full.Substring(0,3))==3,"LOCAL_FIXED_DRIVE_REQUIRED");
        Require(String.Equals(full,Environment.GetEnvironmentVariable("ARCANA_APPROVED_IMAGE_SOURCE"),StringComparison.OrdinalIgnoreCase),"IMAGE_SOURCE_DENIED");
        string[] components=full.Substring(3).Split('\\');
        Require(components.Length<=MaxDepth&&components.All(ImagePart)&&ImageName(components.Last()),"INVALID_NAME");
        foreach(string area in new[]{"app","development","backups","recovery","workspace","config","project_idea"})Require(!Overlaps(full,Path.Combine(storageRoot,area)),"IMAGE_SOURCE_DENIED");
        return components;
    }
    static bool Prefix(byte[] body,params byte[] prefix){return body.Length>=prefix.Length&&prefix.SequenceEqual(body.Take(prefix.Length));}
    static bool AsciiAt(byte[] b,int offset,string s){return b.Length>=offset+s.Length&&Encoding.ASCII.GetString(b,offset,s.Length)==s;}
    static bool ImageSignature(byte[] b,string name){
        switch(Path.GetExtension(name).ToLowerInvariant()){
            case ".png":return Prefix(b,137,80,78,71,13,10,26,10);
            case ".jpg":case ".jpeg":return Prefix(b,255,216,255);
            case ".webp":return AsciiAt(b,0,"RIFF")&&AsciiAt(b,8,"WEBP");
            case ".pdf":return AsciiAt(b,0,"%PDF-");
            case ".eps":return AsciiAt(b,0,"%!PS")||Prefix(b,0xc5,0xd0,0xd3,0xc6);
            case ".gif":return AsciiAt(b,0,"GIF87a")||AsciiAt(b,0,"GIF89a");
            case ".bmp":return AsciiAt(b,0,"BM");
            case ".tif":case ".tiff":return Prefix(b,73,73,42,0)||Prefix(b,77,77,0,42);
            case ".svg":
                // Do not parse XML, resolve entities, or render SVG here.
                string start=Encoding.UTF8.GetString(b,0,Math.Min(b.Length,16384)).TrimStart('\uFEFF',' ','\t','\r','\n');
                return (start.StartsWith("<svg",StringComparison.Ordinal)||start.StartsWith("<?xml",StringComparison.Ordinal))&&Regex.IsMatch(start,@"<svg(?:\s|>)",RegexOptions.CultureInvariant);
            default:return false;
        }
    }
    static byte[] ImportBytes(string full,string storageRoot,string destination,out byte[] zone){
        string[] parts=ImportParts(full,storageRoot);Require(String.Equals(parts.Last(),destination,StringComparison.Ordinal),"INVALID_NAME");
        string drive=full.Substring(0,3),expected=drive;var handles=new List<SafeFileHandle>();
        try{
            SafeFileHandle current=CreateFileW("\\\\?\\"+drive,ReadAccess,ShareDirectory,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparseWin32,IntPtr.Zero);
            handles.Add(current);Inspect(current,true);CheckPath(current,drive);
            for(int i=0;i<parts.Length;i++){bool directory=i<parts.Length-1;current=OpenChild(current,parts[i],directory);handles.Add(current);expected=Path.Combine(expected,parts[i]);CheckPath(current,expected);}
            using(var meta=CaptureZone(handles[handles.Count-2],parts.Last(),current,expected)){var data=Bytes(current,expected,ImageLimit);Require(ImageSignature(data,destination),"INVALID_IMAGE");meta.Verify(current,expected);zone=meta.Body;return data;}
        }finally{for(int i=handles.Count-1;i>=0;i--)handles[i].Dispose();}
    }
    static void PublishImage(SafeFileHandle parent,string dir,string name,byte[] data,byte[] security,byte[] zone){
        Require(ImageName(name)&&data.Length>0&&data.Length<=ImageLimit,"INVALID_IMAGE");
        string tmp="arcanatex-image-"+Guid.NewGuid().ToString("N")+".tmp";
        using(var fresh=OpenChildWith(parent,tmp,false,WriteAccess,ShareFile,CreateNew)){
            bool renamed=false;
            try{
                WriteVerified(fresh,Path.Combine(dir,tmp),data);PutZone(parent,tmp,fresh,Path.Combine(dir,tmp),zone);
                if(security!=null)Require(FileSecurity(fresh).SequenceEqual(security),"SECURITY_METADATA_UNVERIFIED");
                CheckPath(parent,dir);RenameByHandle(fresh,parent,name,false);renamed=true;
                CheckPath(fresh,Path.Combine(dir,name));Require(Sha(Bytes(fresh,Path.Combine(dir,name),ImageLimit))==Sha(data),"SAVE_VERIFY_FAILED");VerifyZone(parent,name,fresh,Path.Combine(dir,name),zone);
            }finally{if(!renamed)RemoveByHandle(fresh);}
        }
    }
    static ImageTrash ReadTrash(SafeFileHandle state,string dir,string id,string rootId){
        Require(id!=null&&TrashId.IsMatch(id),"INVALID_REQUEST");
        ImageTrash meta;
        using(var f=OpenChild(state,id+".json",false)){meta=Json.Deserialize<ImageTrash>(new UTF8Encoding(false,true).GetString(Bytes(f,Path.Combine(dir,id+".json"),32768)));}
        Require(meta!=null&&(meta.zoneSha256==null||HashPattern.IsMatch(meta.zoneSha256))&&meta.id==id&&meta.rootId==rootId&&meta.parts!=null&&meta.parts.Length>0&&meta.parts.Length<=MaxDepth&&meta.parts.All(ImagePart)&&ImageName(meta.parts.Last())&&HashPattern.IsMatch(meta.sha256??"")&&meta.bytes>0&&meta.bytes<=ImageLimit&&meta.security!=null&&meta.security.Length<=16384&&meta.parentId!=null&&meta.created!=null,"SAVE_VERIFY_FAILED");
        return meta;
    }
    static object PublicTrash(ImageTrash m){return new{id=m.id,relative=String.Join("/",m.parts),parts=m.parts,bytes=m.bytes,created=m.created};}
    static Response ExecuteImage(Request request,SafeFileHandle parent,string dir,string rootId,string storageRoot){
        string[] parts=request.parts??new string[0];Require(parts.All(ImagePart),"INVALID_NAME");
        string op=request.op;
        if(op=="image-folder")return Reply(rootId,new{identity=Inspect(parent,true).Identity});
        if(op=="image-stat"){
            Require(parts.Length>0&&ImageName(parts.Last()),"UNSUPPORTED_FILE");
            using(var file=OpenChild(parent,parts.Last(),false)){
                string target=Path.Combine(dir,parts.Last());var data=Bytes(file,target,ImageLimit);
                Require(data.Length>0,"INVALID_IMAGE");return Reply(rootId,new{identity=Inspect(file,false).Identity,sha256=Sha(data),bytes=data.Length});
            }
        }
        if(op=="image-add"){
            Require(parts.Length>0&&ImageName(parts.Last())&&Inspect(parent,true).Identity==request.parentIdentity,"FILE_CHANGED");
            byte[] zone;var data=ImportBytes(request.sourcePath,storageRoot,parts.Last(),out zone);
            PublishImage(parent,dir,parts.Last(),data,null,zone);return Reply(rootId,new{bytes=data.Length});
        }
        // The separate trash key cannot collide with any valid project filename.
        var stateHandles=new List<SafeFileHandle>();
        try{
            if(op=="image-rename"){
                Require(parts.Length>0&&ImageName(parts.Last())&&ImageName(request.newName)&&Path.GetExtension(parts.Last()).Equals(Path.GetExtension(request.newName),StringComparison.OrdinalIgnoreCase),"INVALID_NAME");
                string old=parts.Last(),target=Path.Combine(dir,old);Require(!old.Equals(request.newName,StringComparison.OrdinalIgnoreCase),"INVALID_NAME");
                using(var file=OpenChildWith(parent,old,false,ReadAccess|ReadControl|0x10000,ShareFile,FileOpen)){
                    using(var zone=CaptureZone(parent,old,file,target)){var data=Bytes(file,target,ImageLimit);
                    Require(Inspect(file,false).Identity==request.fileIdentity&&Sha(data)==request.expectedSha256,"FILE_CHANGED");
                    zone.Verify(file,target);RenameByHandle(file,parent,request.newName,false);CheckPath(file,Path.Combine(dir,request.newName));
                    Require(Sha(Bytes(file,Path.Combine(dir,request.newName),ImageLimit))==request.expectedSha256,"SAVE_VERIFY_FAILED");
                    zone.Verify(file,Path.Combine(dir,request.newName));}
                }
                return Reply(rootId,new{changed=true});
            }
            string stateDir;
            var state=StateDirectory(storageRoot,"recovery",request.root,rootId,new[]{"<image-trash>"},stateHandles,out stateDir);
            if(op=="image-trash-list"){
                Require(parts.Length==0,"INVALID_REQUEST");var names=Names(state);var rows=new List<object>();
                foreach(string n in names.Where(n=>n.EndsWith(".json",StringComparison.Ordinal)&&TrashId.IsMatch(n.Substring(0,n.Length-5)))){
                    string id=n.Substring(0,n.Length-5);if(names.Contains(id+".restored",StringComparer.OrdinalIgnoreCase))continue;
                    var m=ReadTrash(state,stateDir,id,rootId);rows.Add(PublicTrash(m));
                }
                return Reply(rootId,rows);
            }
            Require(parts.Length>0&&ImageName(parts.Last()),"UNSUPPORTED_FILE");
            string name=parts.Last(),dest=Path.Combine(dir,name);
            if(op=="image-delete"){
                var existing=Names(state);
                int pending=existing.Count(n=>n.EndsWith(".json",StringComparison.Ordinal)&&TrashId.IsMatch(n.Substring(0,n.Length-5))&&!existing.Contains(n.Substring(0,n.Length-5)+".restored",StringComparer.OrdinalIgnoreCase));
                // Reserve a future restoration marker for every published record.
                Require(existing.Length+pending+3<=MaxEntries-8,"TOO_MANY_ENTRIES");
                using(var file=OpenChildWith(parent,name,false,ReadAccess|ReadControl|0x10000,ShareFile,FileOpen)){
                    using(var zone=CaptureZone(parent,name,file,dest)){var data=Bytes(file,dest,ImageLimit);string hash=Sha(data);
                    Require(data.Length>0&&Inspect(file,false).Identity==request.fileIdentity&&hash==request.expectedSha256,"FILE_CHANGED");
                    var meta=new ImageTrash{id=Guid.NewGuid().ToString("N"),parts=parts,sha256=hash,bytes=data.Length,parentId=Inspect(parent,true).Identity,rootId=rootId,security=Convert.ToBase64String(FileSecurity(file)),created=DateTime.UtcNow.ToString("o"),zoneSha256=ZoneHash(zone.Body)};
                    Require(meta.security.Length<=16384,"SECURITY_METADATA_UNVERIFIED");
                    CreateVerified(state,stateDir,meta.id+".bin",data,zone.Body);
                    CreateVerified(state,stateDir,meta.id+".json",Encoding.UTF8.GetBytes(Json.Serialize(meta)));
                    using(var stored=OpenChild(state,meta.id+".bin",false)){Require(Sha(Bytes(stored,Path.Combine(stateDir,meta.id+".bin"),ImageLimit))==hash,"SAVE_VERIFY_FAILED");VerifyZone(state,meta.id+".bin",stored,Path.Combine(stateDir,meta.id+".bin"),zone.Body);}
                    CheckPath(file,dest);Require(Sha(Bytes(file,dest,ImageLimit))==hash,"FILE_CHANGED");
                    zone.Verify(file,dest);Require(RemoveByHandle(file),"SAVE_REPLACE_REFUSED");
                    return Reply(rootId,PublicTrash(meta));}
                }
            }
            Require(op=="image-restore","INVALID_REQUEST");
            var record=ReadTrash(state,stateDir,request.version,rootId);
            Require(record.parts.SequenceEqual(parts)&&record.parentId==Inspect(parent,true).Identity&&!Names(state).Contains(record.id+".restored",StringComparer.OrdinalIgnoreCase),"FILE_CHANGED");
            using(var saved=OpenChild(state,record.id+".bin",false)){
                var data=Bytes(saved,Path.Combine(stateDir,record.id+".bin"),ImageLimit);
                Require(data.Length==record.bytes&&Sha(data)==record.sha256,"SAVE_VERIFY_FAILED");
                var zone=ReadZone(state,record.id+".bin",saved,Path.Combine(stateDir,record.id+".bin"));Require(ZoneHash(zone)==record.zoneSha256,"SAVE_VERIFY_FAILED");
                PublishImage(parent,dir,name,data,Convert.FromBase64String(record.security),zone);
            }
            // Retain the checked backup even after restoration, but hide it from
            // the restore list. Crash before marker: no-overwrite restore refuses.
            CreateVerified(state,stateDir,record.id+".restored",Encoding.ASCII.GetBytes(record.sha256));
            return Reply(rootId,new{changed=true});
        }finally{for(int i=stateHandles.Count-1;i>=0;i--)stateHandles[i].Dispose();}
    }
}
