param([int]$AppPid,[string]$PathToEnter)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
public class ClipP {
 public delegate bool CB(IntPtr h, IntPtr ignored);
 [DllImport("user32.dll")]static extern bool EnumWindows(CB c, IntPtr x);
 [DllImport("user32.dll")]static extern bool EnumChildWindows(IntPtr h, CB c, IntPtr x);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder b,int n);
 [DllImport("user32.dll")]static extern int GetDlgCtrlID(IntPtr h);
 [DllImport("user32.dll")]static extern IntPtr GetDlgItem(IntPtr h,int id);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern IntPtr SendMessageTimeout(IntPtr h,uint m,IntPtr w,string l,uint flags,uint timeout,out UIntPtr result);
 [DllImport("user32.dll")]static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 public static string Seen="";
 static string Class(IntPtr h) {var b=new StringBuilder(96);GetClassName(h,b,96);return b.ToString();}
 public static bool Enter(uint pid,string text) {
  bool sent=false;
  EnumWindows((h,x)=>{
   uint p;GetWindowThreadProcessId(h,out p);
   if(p!=pid||Class(h)!="#32770"||!IsWindowVisible(h))return true;
   IntPtr edit=IntPtr.Zero,ok=GetDlgItem(h,1);
   var seen=new List<string>();
   EnumChildWindows(h,(c,y)=>{var cl=Class(c);int id=GetDlgCtrlID(c);seen.Add(cl+":"+id);
    if(cl=="Button"&&id==1)ok=c;
    if(cl=="Edit"&&IsWindowVisible(c)&&(edit==IntPtr.Zero||id==1001||id==1148))edit=c;
    return true;
   },IntPtr.Zero);
   Seen=String.Join(",",seen);
   if(edit==IntPtr.Zero||ok==IntPtr.Zero)return true;
   UIntPtr outp;
   if(SendMessageTimeout(edit,12,IntPtr.Zero,text,2,1500,out outp)==IntPtr.Zero)return true;
   sent=PostMessage(h,0x111,(IntPtr)1,ok);
   return !sent;
  },IntPtr.Zero);
  return sent;
 }
}
"@
$end=(Get-Date).AddSeconds(15)
do {
 if([ClipP]::Enter($AppPid,$PathToEnter)){Write-Output 'Submitted the application-owned Windows file picker';exit 0}
 Start-Sleep -Milliseconds 160
}while((Get-Date) -lt $end)
throw ('Could not submit application-owned dialog. Controls: '+[ClipP]::Seen)
