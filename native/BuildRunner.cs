using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Diagnostics;
// Compile launcher. Assign suspended latexmk to a non-inheritable job before
// it can create children. Killing this helper closes the job, killing the tree.
internal static class BuildRunner {
    [StructLayout(LayoutKind.Sequential)] struct STARTUPINFO {public uint cb;public IntPtr reserved,desktop,title;public uint x,y,xSize,ySize,xChars,yChars,fill,flags;public ushort show,reserved2Length;public IntPtr reserved2,stdin,stdout,stderr;}
    [StructLayout(LayoutKind.Sequential)] struct PROCESSINFO {public IntPtr process,thread;public uint pid,tid;}
    [StructLayout(LayoutKind.Sequential)] struct BASIC {public long perProcess,perJob;public uint flags;public UIntPtr minWorking,maxWorking;public uint active;public UIntPtr affinity;public uint priority,scheduling;}
    [StructLayout(LayoutKind.Sequential)] struct IOCOUNTERS {public ulong a,b,c,d,e,f;}
    [StructLayout(LayoutKind.Sequential)] struct EXTENDED {public BASIC basic;public IOCOUNTERS counters;public UIntPtr processMemory,jobMemory,peakProcess,peakJob;}
    [StructLayout(LayoutKind.Sequential)] struct ACCOUNTING {public long totalUser,totalKernel,periodUser,periodKernel;public uint faults,totalProcesses,activeProcesses,terminatedProcesses;}
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security,IntPtr name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int cls,ref EXTENDED value,uint length);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int cls,out ACCOUNTING value,uint length,IntPtr returned);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessW(string executable,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string directory,ref STARTUPINFO startup,out PROCESSINFO info);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern uint GetDriveTypeW(string root);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandleW(Microsoft.Win32.SafeHandles.SafeFileHandle handle,StringBuilder path,uint capacity,uint flags);
    static void Regular(string p,bool directory){var a=File.GetAttributes(p);Need((a&(FileAttributes.ReparsePoint|FileAttributes.Offline))==0&&((a&FileAttributes.Directory)!=0)==directory,"Unsafe TeX installation path");}
    static string ValidateRoot(string root){
      Need(!String.IsNullOrEmpty(root)&&root.Length<=200&&Regex.IsMatch(root,@"^[A-Za-z]:\\[^\\]")&&root.IndexOfAny(new[]{';','%','!','&','^','\r','\n'})<0&&Char.ToUpperInvariant(root[0])!='G'&&String.Equals(Path.GetFullPath(root),root,StringComparison.OrdinalIgnoreCase)&&GetDriveTypeW(root.Substring(0,3))==3,"Fixed local TeX Live root required");
      string current=root.Substring(0,3);Regular(current,true);foreach(string part in root.Substring(3).Split('\\')){Need(part.Length>0&&part!="."&&part!=".."&&!part.EndsWith(".")&&!part.EndsWith(" ")&&part.IndexOfAny(Path.GetInvalidFileNameChars())<0&&!Regex.IsMatch(part,@"google\s*drive",RegexOptions.IgnoreCase),"Invalid TeX root component");current=Path.Combine(current,part);Regular(current,true);}return current;
    }
    static string Hex(byte[] data){return BitConverter.ToString(data).Replace("-",String.Empty);}
    static void Collect(string root,string relative,List<string> files,int depth=0){Need(depth<32,"TeX inventory depth limit");string full=Path.Combine(root,relative);Regular(full,true);foreach(string child in Directory.GetFileSystemEntries(full)){Need(files.Count<30000,"TeX inventory limit");string rel=child.Substring(root.Length+1);var attr=File.GetAttributes(child);Need((attr&(FileAttributes.ReparsePoint|FileAttributes.Offline))==0,"Linked TeX resource refused");if((attr&FileAttributes.Directory)!=0)Collect(root,rel,files,depth+1);else files.Add(rel);}}
    static void CheckFilePath(FileStream stream,string expected){var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandleW(stream.SafeFileHandle,b,(uint)b.Capacity,0);Need(n>0&&n<b.Capacity&&String.Equals(b.ToString(),@"\\?\"+expected,StringComparison.OrdinalIgnoreCase),"TeX resource path changed");}
    static void Executable(string exe){Regular(exe,false);using(var f=new FileStream(exe,FileMode.Open,FileAccess.Read,FileShare.Read))using(var r=new BinaryReader(f)){CheckFilePath(f,exe);Need(f.Length>=128&&r.ReadUInt16()==0x5a4d,"Invalid TeX executable");f.Position=60;int offset=r.ReadInt32();Need(offset>=64&&offset<=f.Length-4,"Invalid PE header");f.Position=offset;Need(r.ReadUInt32()==0x4550,"Invalid PE signature");}}
    static void RegularFile(string root,string relative){string current=root;string[] parts=relative.Split('\\');for(int i=0;i<parts.Length;i++){current=Path.Combine(current,parts[i]);Regular(current,i<parts.Length-1);}}
    static string Installation(string root,out string release){
      root=ValidateRoot(root);var bin=Path.Combine(root,"bin","windows");Regular(Path.Combine(root,"bin"),true);Regular(bin,true);Regular(Path.Combine(root,"texmf-dist"),true);Regular(Path.Combine(root,"tlpkg"),true);
      foreach(string name in new[]{"latexmk","platex","uplatex","pdflatex","lualatex","xelatex","pbibtex","upbibtex","dvipdfmx","mendex","upmendex","extractbb","kpsewhich"})Executable(Path.Combine(bin,name+".exe"));
      Regular(Path.Combine(root,"tlpkg","tlperl"),true);Regular(Path.Combine(root,"tlpkg","tlperl","bin"),true);Executable(Path.Combine(root,"tlpkg","tlperl","bin","perl.exe"));
      string db=Path.Combine(root,"tlpkg","texlive.tlpdb");Regular(db,false);Need(new FileInfo(db).Length<=64L*1024*1024,"TeX database limit");string year=null;bool installation=false;foreach(string line in File.ReadLines(db)){if(line=="name 00texlive.installation")installation=true;if(Regex.IsMatch(line,@"^depend release/\d{4}$"))year=line.Substring(line.Length-4);if(installation&&year!=null)break;}Need(installation&&year!=null,"TeX Live distribution database missing or invalid");release=year;
      string latexmk=Path.Combine(root,"texmf-dist","scripts","latexmk","latexmk.pl");Regular(latexmk,false);Regular(Path.Combine(root,"texmf-dist","web2c","texmf.cnf"),false);Regular(Path.Combine(bin,"runscript.tlu"),false);
      var files=new List<string>();foreach(string tree in new[]{@"bin\windows",@"texmf-dist\scripts",@"texmf-dist\web2c",@"tlpkg\tlperl"})Collect(root,tree,files);
      foreach(string tree in new[]{@"tlpkg\tlgs",@"tlpkg\asymptote64",@"tlpkg\tltcl",@"tlpkg\dviout",@"tlpkg\texworks",@"tlpkg\gpg",@"tlpkg\TeXLive",@"texmf-dist\pbibtex\bst",@"texmf-dist\bibtex\bst"}){string full=Path.Combine(root,tree);if(Directory.Exists(full))Collect(root,tree,files);}
      files.Add(@"tlpkg\texlive.tlpdb");foreach(string f in new[]{"texmf.cnf",@"texmf-config\web2c\texmf.cnf",@"texmf-var\web2c\texmf.cnf"})if(File.Exists(Path.Combine(root,f))){RegularFile(root,f);files.Add(f);}
      files.Sort(StringComparer.OrdinalIgnoreCase);long total=0;using(var sum=SHA256.Create()){foreach(string rel in files){string full=Path.Combine(root,rel);Regular(full,false);byte[] digest;using(var stream=new FileStream(full,FileMode.Open,FileAccess.Read,FileShare.Read)){CheckFilePath(stream,full);long length=stream.Length;total+=length;Need(length<=512L*1024*1024&&total<=3L*1024*1024*1024,"TeX inventory size limit");using(var sha=SHA256.Create())digest=sha.ComputeHash(stream);Need(stream.Position==length&&stream.Length==length,"TeX resource changed while checking");}byte[] row=Encoding.UTF8.GetBytes(rel.ToUpperInvariant()+"\0"+Hex(digest)+"\n");sum.TransformBlock(row,0,row.Length,row,0);}sum.TransformFinalBlock(new byte[0],0,0);return Hex(sum.Hash);}
    }
    static void Need(bool ok,string message){if(!ok)throw new InvalidOperationException(message+" (Win32 "+Marshal.GetLastWin32Error()+")");}
    static string Quote(string value){var b=new StringBuilder("\"");int slashes=0;foreach(char ch in value){if(ch=='\\'){slashes++;continue;}if(ch=='\"'){b.Append('\\',slashes*2+1);b.Append(ch);}else{b.Append('\\',slashes);b.Append(ch);}slashes=0;}b.Append('\\',slashes*2);b.Append('"');return b.ToString();}
    static int Main(string[] args){IntPtr job=IntPtr.Zero;PROCESSINFO pi=new PROCESSINFO();bool assigned=false;IDisposable cacheLease=null;
      try{
        if(args.Length==2&&args[0]=="--inspect-tex"){string release;string fingerprint=Installation(args[1],out release);Console.WriteLine(release+"|"+fingerprint);return 0;}
        string root=Environment.GetEnvironmentVariable("ARCANA_TEX_ROOT"),approved=Environment.GetEnvironmentVariable("ARCANA_TEX_FINGERPRINT"),year;
        Need(!String.IsNullOrEmpty(approved)&&Regex.IsMatch(approved,"^[A-F0-9]{64}$"),"No approved TeX installation fingerprint");
        var verification=Stopwatch.StartNew();try{if(Installation(root,out year)!=approved)throw new InvalidOperationException("Fingerprint changed");}catch(Exception e){Console.Error.WriteLine("TeX installation changed or invalid; explicit re-approval required: "+e.Message);return 126;}Console.WriteLine("ArcanaTeX TeX inventory verification ms: "+verification.ElapsedMilliseconds);
        string tex=Path.Combine(root,"bin","windows","latexmk.exe");
        string approvedPath=Path.Combine(root,"bin","windows")+";"+Path.Combine(Environment.GetEnvironmentVariable("SystemRoot")??@"C:\Windows","System32");Need(String.Equals(Environment.GetEnvironmentVariable("PATH"),approvedPath,StringComparison.OrdinalIgnoreCase),"Unexpected compiler PATH");
        Need(args.Length>=5&&args[0]=="-norc"&&File.Exists(tex),"Invalid build command");
        int escape=0;foreach(string a in args){if(a=="-latexoption=-shell-restricted"||a=="-latexoption=-no-shell-escape")escape++;else Need(a.IndexOf("shell-escape",StringComparison.OrdinalIgnoreCase)<0&&a.IndexOf("shell-restricted",StringComparison.OrdinalIgnoreCase)<0,"Unexpected shell option");}Need(escape==1,"Missing restricted options");
        string planRun=Environment.GetEnvironmentVariable("ARCANA_CACHE_PLAN_RUN"),planHash=Environment.GetEnvironmentVariable("ARCANA_CACHE_PLAN_HASH");
        if(planRun!=null||planHash!=null){try{cacheLease=ProjectReader.HoldBuildCache(planRun,planHash,Environment.CurrentDirectory);}catch{Console.Error.WriteLine("ArcanaTeX cache guard refused before compiler launch");return 124;}}
        job=CreateJobObject(IntPtr.Zero,IntPtr.Zero);Need(job!=IntPtr.Zero,"CreateJobObject");var limits=new EXTENDED();limits.basic.flags=0x2000;Need(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(EXTENDED))),"Kill-on-close job limit");
        var startup=new STARTUPINFO();startup.cb=(uint)Marshal.SizeOf(typeof(STARTUPINFO));startup.flags=0x100;startup.stdin=GetStdHandle(-10);startup.stdout=GetStdHandle(-11);startup.stderr=GetStdHandle(-12);
        var cmd=new StringBuilder(Quote(tex));foreach(string a in args)cmd.Append(' ').Append(Quote(a));
        var compilation=Stopwatch.StartNew();Need(CreateProcessW(tex,cmd,IntPtr.Zero,IntPtr.Zero,true,0x08000004,IntPtr.Zero,null,ref startup,out pi),"Create suspended latexmk");
        Need(AssignProcessToJobObject(job,pi.process),"Assign suspended latexmk to job");assigned=true;Need(ResumeThread(pi.thread)!=0xffffffff,"Resume latexmk");
        Need(WaitForSingleObject(pi.process,0xffffffff)==0,"Wait for compiler");uint code;Need(GetExitCodeProcess(pi.process,out code),"Read compiler exit code");
        // Never adopt a result while a compiler child remains active.
        ACCOUNTING aCount;var drain=Stopwatch.StartNew();do{Need(QueryInformationJobObject(job,1,out aCount,(uint)Marshal.SizeOf(typeof(ACCOUNTING)),IntPtr.Zero),"Query compiler job");if(aCount.activeProcesses==0||drain.ElapsedMilliseconds>=1000)break;System.Threading.Thread.Sleep(25);}while(true);
        Need(aCount.activeProcesses==0,"Compiler child remains active; job will be terminated");Console.WriteLine("ArcanaTeX compiler runtime ms: "+compilation.ElapsedMilliseconds);return unchecked((int)code);
      }catch(Exception e){Console.Error.WriteLine("ArcanaTeX build launcher: "+e.Message);return 125;}
      finally{if(!assigned&&pi.process!=IntPtr.Zero)TerminateProcess(pi.process,125);if(job!=IntPtr.Zero)CloseHandle(job);if(cacheLease!=null)cacheLease.Dispose();if(pi.thread!=IntPtr.Zero)CloseHandle(pi.thread);if(pi.process!=IntPtr.Zero)CloseHandle(pi.process);}
    }
}
