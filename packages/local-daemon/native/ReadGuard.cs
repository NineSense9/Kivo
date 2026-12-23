// Windows x64. Lock every parent against rename while opening a child.
// No path in command line, stderr or response. No shell or writes.
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;
class ReadGuard {
  [StructLayout(LayoutKind.Sequential)]
  struct Info {
    public uint attrs;
    public System.Runtime.InteropServices.ComTypes.FILETIME creation, access, modified;
    public uint volume, sizeHi, sizeLo, links, idHi, idLo;
    public string Id {get{return volume+"-"+idHi+"-"+idLo;}}
    public long Ticks {get{return ((long)modified.dwHighDateTime<<32)|(uint)modified.dwLowDateTime;}}
    public long Size {get{return ((long)sizeHi<<32)|sizeLo;}}
    public string Stamp {get{return Id+"-"+Ticks+"-"+Size;}}
  }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr sa,uint mode,uint flags,IntPtr template);
  [DllImport("kernel32.dll")]
  static extern bool GetFileInformationByHandle(SafeFileHandle file,out Info info);
  static SafeFileHandle Open(string p,bool directory,bool read,out Info info){
    // OPEN_REPARSE_POINT | BACKUP_SEMANTICS. No FILE_SHARE_DELETE.
    var h=CreateFile(p,read ? 0x80000000u : 0x80u,read?1u:3u,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
    if(h.IsInvalid || !GetFileInformationByHandle(h,out info) || (info.attrs & 0x440)!=0 ||
       ((info.attrs & 16)!=0)!=directory || (!directory && info.links!=1)){
      h.Dispose(); throw new IOException();
    }
    return h;
  }
  static int count;
  static void Scan(string d,string prefix,int depth){
    if(depth>32)throw new InvalidDataException();
    foreach(string p in Directory.EnumerateFileSystemEntries(d)){
      if(++count>12000)throw new InvalidDataException();
      string name=prefix+Path.GetFileName(p);
      try {
        var a=File.GetAttributes(p);
        if((a & (FileAttributes.ReparsePoint|FileAttributes.Device|FileAttributes.Temporary))!=0) continue;
        bool dir=(a & FileAttributes.Directory)!=0;
        Info x;
        using(Open(p,dir,false,out x)){
          if(dir) Scan(p,name+"/",depth+1);
          else Console.WriteLine(name+"\t"+x.Stamp+"\t"+x.Size+"\t"+DateTime.FromFileTimeUtc(x.Ticks).ToString("o"));
        }
      } catch(UnauthorizedAccessException){}catch(IOException){}
    }
  }
  static int Main(){
    Console.InputEncoding=new System.Text.UTF8Encoding(false);
    Console.OutputEncoding=new System.Text.UTF8Encoding(false);
    var locks=new List<SafeFileHandle>();
    try {
      string op=Console.ReadLine(),root=Console.ReadLine(),id=Console.ReadLine(),relative=Console.ReadLine(),stamp=Console.ReadLine();
      long offset=long.Parse(Console.ReadLine());
      string p=Path.GetPathRoot(root);
      Info x=new Info();
      foreach(string s in root.Substring(p.Length).Split('\\')){
        p=Path.Combine(p,s); locks.Add(Open(p,true,false,out x));
      }
      if(op=="root"){Console.Write(x.Id);return 0;}
      if(x.Id!=id)return 1;
      if(op=="scan"){Scan(p,"",0);return 0;}
      string[] parts=relative.Split('/');
      for(int i=0;i<parts.Length-1;i++){
        p=Path.Combine(p,parts[i]);locks.Add(Open(p,true,false,out x));
      }
      using(var h=Open(Path.Combine(p,parts[parts.Length-1]),false,true,out x)){
        if(x.Stamp!=stamp)return 1;
        if(op=="stat")return 0;
        using(var f=new FileStream(h,FileAccess.Read)){
          if(op=="hash"){
            using(var sha=SHA256.Create())Console.Write(BitConverter.ToString(sha.ComputeHash(f)).Replace("-","").ToLowerInvariant());
          }else{
            f.Position=offset;
            var b=new byte[1048576]; int len=f.Read(b,0,b.Length);
            Console.Write(Convert.ToBase64String(b,0,len));
          }
          if(!GetFileInformationByHandle(h,out x)||x.Stamp!=stamp||x.links!=1)return 1;
        }
      }
      return 0;
    } catch(InvalidDataException){return 2;}catch{return 1;}
    finally{foreach(var h in locks)h.Dispose();}
  }
}
