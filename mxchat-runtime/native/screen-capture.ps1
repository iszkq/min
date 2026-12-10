$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class NativeScreenPixels {
  [StructLayout(LayoutKind.Sequential)] struct Point {public int x,y;}
  [StructLayout(LayoutKind.Sequential)] struct Rect {public int left,top,right,bottom;}
  [StructLayout(LayoutKind.Sequential)] struct MonitorInfo {public int size;public Rect monitor,work;public uint flags;}
  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point point,uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor,ref MonitorInfo info);
  [DllImport("user32.dll",SetLastError=true)] static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
  [DllImport("gdi32.dll", SetLastError=true)] static extern bool BitBlt(IntPtr destination, int dx, int dy, int width, int height, IntPtr source, int sx, int sy, uint operation);
  static Rect Monitor(int x,int y){
    var info=new MonitorInfo();info.size=Marshal.SizeOf(typeof(MonitorInfo));
    if(!GetMonitorInfo(MonitorFromPoint(new Point{x=x+1,y=y+1},2),ref info))throw new Win32Exception();
    return info.monitor;
  }
  public static string Bounds(int x,int y){
    var previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
    try{var r=Monitor(x,y);return String.Format("{{\"x\":{0},\"y\":{1},\"width\":{2},\"height\":{3}}}",r.left,r.top,r.right-r.left,r.bottom-r.top);}
    finally{SetThreadDpiAwarenessContext(previous);}
  }
  public static void Cover(long handle,int x,int y){
    var previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
    try{var r=Monitor(x,y);if(!SetWindowPos(new IntPtr(handle),new IntPtr(-1),r.left,r.top,r.right-r.left,r.bottom-r.top,0x10|0x200))throw new Win32Exception();}
    finally{SetThreadDpiAwarenessContext(previous);}
  }
  public static string Capture(int x, int y, int width, int height) {
    if (width < 2 || height < 2 || width > 30000 || height > 30000 || (long)width * height > 48 * 1024 * 1024)
      throw new ArgumentException("Invalid capture size");
    var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
    try {
      using (var bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb))
      using (var graphics = Graphics.FromImage(bitmap))
      using (var bytes = new MemoryStream()) {
        var source = GetDC(IntPtr.Zero);
        var destination = graphics.GetHdc();
        try {
          if (source == IntPtr.Zero || !BitBlt(destination, 0, 0, width, height, source, x, y, 0x40CC0020))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        } finally { graphics.ReleaseHdc(destination); if (source != IntPtr.Zero) ReleaseDC(IntPtr.Zero, source); }
        bitmap.Save(bytes, ImageFormat.Png);
        return Convert.ToBase64String(bytes.ToArray());
      }
    } finally { SetThreadDpiAwarenessContext(previous); }
  }
  public static string Frame(int x,int y,int width,int height){
    if(width<2||height<2||(long)width*height>12*1024*1024)throw new ArgumentException("Invalid live frame size");
    var previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
    try{using(var bitmap=new Bitmap(width,height,PixelFormat.Format32bppArgb)){
      using(var graphics=Graphics.FromImage(bitmap)){
        var source=GetDC(IntPtr.Zero);var destination=graphics.GetHdc();
        try{if(source==IntPtr.Zero||!BitBlt(destination,0,0,width,height,source,x,y,0x40CC0020))throw new Win32Exception();}
        finally{graphics.ReleaseHdc(destination);if(source!=IntPtr.Zero)ReleaseDC(IntPtr.Zero,source);}
      }
      var bits=bitmap.LockBits(new Rectangle(0,0,width,height),ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
      try{var bytes=new byte[width*height*4];for(int row=0;row<height;row++)Marshal.Copy(IntPtr.Add(bits.Scan0,row*bits.Stride),bytes,row*width*4,width*4);return Convert.ToBase64String(bytes);}
      finally{bitmap.UnlockBits(bits);}
    }}finally{SetThreadDpiAwarenessContext(previous);}
  }
}
'@
[Console]::WriteLine('READY')
while ($null -ne ($request = [Console]::ReadLine())) {
  try {
    $parts = $request.Split(',')
    if($parts[0] -eq 'MONITOR' -and $parts.Length -eq 3){[Console]::WriteLine([NativeScreenPixels]::Bounds([int]$parts[1],[int]$parts[2]));continue}
    if($parts[0] -eq 'COVER' -and $parts.Length -eq 4){[NativeScreenPixels]::Cover([long]$parts[1],[int]$parts[2],[int]$parts[3]);[Console]::WriteLine('OK');continue}
    if($parts[0] -eq 'FRAME' -and $parts.Length -eq 5){[Console]::WriteLine([NativeScreenPixels]::Frame([int]$parts[1],[int]$parts[2],[int]$parts[3],[int]$parts[4]));continue}
    if ($parts.Length -ne 4) { throw 'Invalid capture request' }
    [Console]::WriteLine([NativeScreenPixels]::Capture([int]$parts[0], [int]$parts[1], [int]$parts[2], [int]$parts[3]))
  } catch { [Console]::Error.WriteLine($_.Exception.GetBaseException().Message); [Console]::WriteLine('ERROR') }
}
