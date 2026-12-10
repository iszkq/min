param([string]$ImagePath,[Parameter(Mandatory=$true)][string]$CacheRoot,[switch]$Server)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if(-not [Environment]::Is64BitProcess){throw 'ONEOCR_REQUIRES_X64'}
$package=Get-AppxPackage Microsoft.ScreenSketch | Where-Object {$_.Architecture -eq 'X64'} | Sort-Object Version -Descending | Select-Object -First 1
if(-not $package){throw 'ONEOCR_NOT_INSTALLED'}
$source=@('SnippingToolSandbox','SnippingTool/SnippingTool.Vision.Interop','SnippingTool') | ForEach-Object {Join-Path $package.InstallLocation $_} | Where-Object {Test-Path -LiteralPath (Join-Path $_ 'oneocr.onemodel')} | Select-Object -First 1
if(-not $source){throw 'ONEOCR_COMPONENTS_MISSING'}
$root=Join-Path $CacheRoot $package.PackageFullName
$null=New-Item -ItemType Directory -Path $root -Force
foreach($name in @('oneocr.dll','onnxruntime.dll','oneocr.onemodel')){
 $from=Join-Path $source $name;$to=Join-Path $root $name
 if($name.EndsWith('.dll')){$sign=Get-AuthenticodeSignature -LiteralPath $from;if($sign.Status -ne 'Valid' -or $sign.SignerCertificate.Subject -notmatch 'Microsoft Corporation'){throw 'ONEOCR_SIGNATURE_INVALID'}}
 $hash=(Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash
 if(-not (Test-Path -LiteralPath $to) -or (Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash -ne $hash){$tmp=$to+'.'+[guid]::NewGuid().ToString('N');try{Copy-Item -LiteralPath $from -Destination $tmp;if((Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash -ne $hash){throw 'ONEOCR_CACHE_INVALID'};Move-Item -LiteralPath $tmp -Destination $to -Force}finally{if(Test-Path -LiteralPath $tmp){Remove-Item -LiteralPath $tmp}}}
 if((Get-Item -LiteralPath $to).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'ONEOCR_CACHE_REPARSE_POINT'}
}
# Interop ABI and initialization constant documented by MIT-licensed oneocr-rs.
# Microsoft DLLs/models remain local dependencies, never redistributed by mxchat.
$argument='kj)TGtrK>f]b[Piow.gU+nC@s'+('"'*6)+'4'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Drawing;
using System.Drawing.Imaging;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class MxchatOneOcr {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr LoadLibraryEx(string path,IntPtr file,uint flags);
 [DllImport("kernel32.dll",CharSet=CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr module,string name);
 [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Create(out IntPtr handle);
 [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Init(IntPtr options,byte value);
 [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Pipeline([MarshalAs(UnmanagedType.LPUTF8Str)]string model,[MarshalAs(UnmanagedType.LPUTF8Str)]string argument,IntPtr options,out IntPtr handle);
 [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int SetMax(IntPtr options,int count);
 [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Run(IntPtr pipeline,ref Pixels pixels,IntPtr options,out IntPtr result);
 [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Count(IntPtr result,out long count);
 [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Line(IntPtr result,long index,out IntPtr line);
 [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Content(IntPtr line,out IntPtr text);
 [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void Release(IntPtr handle);
 [StructLayout(LayoutKind.Sequential)] struct Pixels {public int format,width,height,reserved;public long stride;public IntPtr data;}
 static T Function<T>(IntPtr module,string name) where T:class {var p=GetProcAddress(module,name);if(p==IntPtr.Zero)throw new Exception("Missing export: "+name);return Marshal.GetDelegateForFunctionPointer(p,typeof(T)) as T;}
 static void Check(int status,string phase){if(status!=0)throw new Exception(phase+" returned "+status);}
 public class LineResult {public string text;public float y;public float bottom;public float x;}
 static IntPtr module=IntPtr.Zero,init=IntPtr.Zero,pipeline=IntPtr.Zero,options=IntPtr.Zero;
 public static void Prepare(string folder,string argument) {
  if(pipeline!=IntPtr.Zero)return;
  module=LoadLibraryEx(Path.Combine(folder,"oneocr.dll"),IntPtr.Zero,0x900);
  if(module==IntPtr.Zero)throw new Exception("DLL load failed: "+Marshal.GetLastWin32Error());
  try {
  Check(Function<Create>(module,"CreateOcrInitOptions")(out init),"Create init options");
  Check(Function<Init>(module,"OcrInitOptionsSetUseModelDelayLoad")(init,0),"Configure model");
  // The private model loader uses a narrow path; an ASCII relative name also supports Unicode user profiles.
  Environment.CurrentDirectory=folder;
  Check(Function<Pipeline>(module,"CreateOcrPipeline")("oneocr.onemodel",argument,init,out pipeline),"Load model");
  Check(Function<Create>(module,"CreateOcrProcessOptions")(out options),"Create process options");
  Check(Function<SetMax>(module,"OcrProcessOptionsSetMaxRecognitionLineCount")(options,1000),"Set line limit");
  }catch{Close();throw;}
 }
 public static void Close() {
  if(module==IntPtr.Zero)return;
  if(options!=IntPtr.Zero){Function<Release>(module,"ReleaseOcrProcessOptions")(options);options=IntPtr.Zero;}
  if(pipeline!=IntPtr.Zero){Function<Release>(module,"ReleaseOcrPipeline")(pipeline);pipeline=IntPtr.Zero;}
  if(init!=IntPtr.Zero){Function<Release>(module,"ReleaseOcrInitOptions")(init);init=IntPtr.Zero;}
 }
 public static LineResult[] Recognize(string folder,Bitmap bitmap,string argument) {
  Prepare(folder,argument);IntPtr result=IntPtr.Zero;
  try {
   var data=bitmap.LockBits(new Rectangle(0,0,bitmap.Width,bitmap.Height),ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
   try{var pixels=new Pixels{format=3,width=bitmap.Width,height=bitmap.Height,stride=data.Stride,data=data.Scan0};Check(Function<Run>(module,"RunOcrPipeline")(pipeline,ref pixels,options,out result),"Recognize");}
   finally{bitmap.UnlockBits(data);}
  long count;Check(Function<Count>(module,"GetOcrLineCount")(result,out count),"Count lines");
  if(count<0||count>1000)throw new Exception("Invalid result count");
  var lines=new List<LineResult>();
  for(long i=0;i<count;i++){IntPtr line,text;Check(Function<Line>(module,"GetOcrLine")(result,i,out line),"Read line");Check(Function<Content>(module,"GetOcrLineContent")(line,out text),"Read content");int size=0;while(size<1048576&&Marshal.ReadByte(text,size)!=0)size++;if(size==1048576)throw new Exception("Text limit");var bytes=new byte[size];Marshal.Copy(text,bytes,0,size);IntPtr bounds;Check(Function<Content>(module,"GetOcrLineBoundingBox")(line,out bounds),"Read bounds");var points=new float[8];Marshal.Copy(bounds,points,0,8);lines.Add(new LineResult{text=Encoding.UTF8.GetString(bytes),y=Math.Min(Math.Min(points[1],points[3]),Math.Min(points[5],points[7])),bottom=Math.Max(Math.Max(points[1],points[3]),Math.Max(points[5],points[7])),x=Math.Min(points[0],points[6])});}
  return lines.ToArray();
  } finally {if(result!=IntPtr.Zero)Function<Release>(module,"ReleaseOcrResult")(result);}
 }
}
'@

function Invoke-MxOcrImage([string]$ImagePath) {
# Read and close the file before decoding. A persistent GDI+ worker must not
# retain a Windows file lock after returning a result to the parent.
$stream=[IO.MemoryStream]::new([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $ImagePath).ProviderPath),$false)
$sourceImage=$null
try {
 $sourceImage=[Drawing.Image]::FromStream($stream)
 if([long]$sourceImage.Width*$sourceImage.Height -gt 50331648){throw 'OCR_IMAGE_TOO_LARGE'}
 $scale=[Math]::Min(1,2048.0/$sourceImage.Width);$width=[int][Math]::Ceiling($sourceImage.Width*$scale);$height=[int][Math]::Ceiling($sourceImage.Height*$scale)
 $all=[Collections.Generic.List[object]]::new();$limit=1400;$overlap=160;$step=$limit-$overlap
 for($top=0;$top -lt $height;$top+=$step){
  $h=[Math]::Min($limit,$height-$top);$tile=[Drawing.Bitmap]::new($width,$h,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try{$g=[Drawing.Graphics]::FromImage($tile);try{$g.Clear([Drawing.Color]::White);$g.DrawImage($sourceImage,[Drawing.Rectangle]::new(0,0,$width,$h),[single]0,[single]($top/$scale),[single]($width/$scale),[single]($h/$scale),[Drawing.GraphicsUnit]::Pixel)}finally{$g.Dispose()}
   foreach($line in [MxchatOneOcr]::Recognize($root,$tile,$argument)){$center=($line.y+$line.bottom)/2;if($top -gt 0 -and $center -lt $overlap/2){continue};if($top+$h -lt $height -and $center -ge $h-$overlap/2){continue};$all.Add([pscustomobject]@{text=$line.text;y=$top+$line.y;x=$line.x})}
  }finally{$tile.Dispose()}
  if($top+$h -ge $height){break}
 }
 $result=@{text=(($all | Sort-Object y,x | ForEach-Object {$_.text}) -join "`n");engine='oneocr'}
}finally{if($null -ne $sourceImage){$sourceImage.Dispose()};$stream.Dispose()}
$result | ConvertTo-Json -Compress
}

try {
 if($Server){
  [MxchatOneOcr]::Prepare($root,$argument)
  [Console]::WriteLine('{"ready":true}')
  while($null -ne ($line=[Console]::ReadLine())){
   try{$request=$line|ConvertFrom-Json;Invoke-MxOcrImage ([string]$request.imagePath)}
   catch{[Console]::WriteLine('{"error":"本机图片识别失败，请重试"}')}
  }
 }else{Invoke-MxOcrImage $ImagePath}
}finally{[MxchatOneOcr]::Close()}
