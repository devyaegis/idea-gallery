# Add Idea Gallery to Windows like any other app: a Start menu shortcut (search for it, pin it to the taskbar).
# Sets up a private Python environment (.venv) with PySide6 for the window. Needs Python 3.10+ and Node.js 18+.
#   powershell -ExecutionPolicy Bypass -File install-app.ps1            add or update
#   powershell -ExecutionPolicy Bypass -File install-app.ps1 -Remove    take the shortcut away again
param([switch]$Remove)
$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Link = Join-Path ([Environment]::GetFolderPath("Programs")) "Idea Gallery.lnk"

if ($Remove) {
    Remove-Item -Force $Link -ErrorAction SilentlyContinue
    Write-Host "Removed the Idea Gallery shortcut."
    exit 0
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host "Install Node.js 18 or later first (https://nodejs.org)."; exit 1 }

$Py = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $Py)) { py -3 -m venv (Join-Path $Root ".venv"); if ($LASTEXITCODE -ne 0) { python -m venv (Join-Path $Root ".venv") } }
& $Py -m pip install --quiet --upgrade pip
& $Py -m pip install --quiet PySide6
if ($LASTEXITCODE -ne 0) { Write-Host "Couldn't install PySide6."; exit 1 }

# A shortcut that also carries the app's taskbar ID, so the running window, its taskbar button and a pinned
# shortcut are one and the same app (not "Python").
Add-Type -Language CSharp @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

namespace AppShortcut {
  [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder f, int cch, IntPtr fd, uint flags);
    void GetIDList(out IntPtr pidl);
    void SetIDList(IntPtr pidl);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int cch);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string s);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int cch);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string s);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int cch);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string s);
    void GetHotkey(out short k);
    void SetHotkey(short k);
    void GetShowCmd(out int c);
    void SetShowCmd(int c);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder s, int cch, out int i);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string s, int i);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string s, uint r);
    void Resolve(IntPtr hwnd, uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string s);
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    void GetCount(out uint n);
    void GetAt(uint i, out PropertyKey k);
    void GetValue(ref PropertyKey k, out PropVariant v);
    void SetValue(ref PropertyKey k, ref PropVariant v);
    void Commit();
  }

  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  public struct PropertyKey { public Guid fmtid; public uint pid; }

  [StructLayout(LayoutKind.Explicit)]
  public struct PropVariant {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr p;
    [FieldOffset(16)] public IntPtr pad;
  }

  public static class Shortcut {
    public static void Create(string lnk, string target, string args, string dir, string icon, string desc, string appId) {
      var link = (IShellLinkW)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
      link.SetPath(target);
      link.SetArguments(args);
      link.SetWorkingDirectory(dir);
      link.SetIconLocation(icon, 0);
      link.SetDescription(desc);
      var store = (IPropertyStore)link;
      var key = new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
      var v = new PropVariant { vt = 31, p = Marshal.StringToCoTaskMemUni(appId) };   // VT_LPWSTR
      try { store.SetValue(ref key, ref v); store.Commit(); } finally { Marshal.FreeCoTaskMem(v.p); }
      ((IPersistFile)link).Save(lnk, true);
    }
  }
}
"@

$Pyw = Join-Path $Root ".venv\Scripts\pythonw.exe"
[AppShortcut.Shortcut]::Create($Link, $Pyw, "`"$(Join-Path $Root 'app\window.py')`"", $Root,
    (Join-Path $Root "app\icon.ico"), "Mood boards from folders of images", "Devyaegis.IdeaGallery")
Write-Host "Ready: Start menu > Idea Gallery."
