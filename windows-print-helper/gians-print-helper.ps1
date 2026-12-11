# Gian's Foodhouse — Windows Local Print Helper
# Zero-dependency PowerShell HTTP bridge on http://127.0.0.1:9123
# Lists Windows printers and sends raw 58mm ESC/POS bytes directly via winspool.drv
# (Bypassing Chrome Print Preview and GDI driver rasterization errors).

param(
  [int]$Port = 9123
)

$ErrorActionPreference = 'Stop'
$logFile = Join-Path $PSScriptRoot 'helper.log'

function Write-HelperLog {
  param([string]$Message)
  try {
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
    Add-Content -Path $logFile -Value $line -ErrorAction SilentlyContinue
  } catch {}
}

# Stop any older instance of gians-print-helper.ps1 so port $Port is free
try {
  $oldProcs = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*gians-print-helper.ps1*' }
  foreach ($op in $oldProcs) {
    Stop-Process -Id $op.ProcessId -Force -ErrorAction SilentlyContinue
  }
  if ($oldProcs) { Start-Sleep -Milliseconds 300 }
} catch {}

# Compile Win32 RawPrinterHelper once per session
$rawPrinterCode = @'
using System;
using System.Runtime.InteropServices;

public class GiansRawPrinterHelper
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA
    {
        [MarshalAs(UnmanagedType.LPStr)]
        public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)]
        public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)]
        public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);

    public static void SendBytesToPrinter(string printerName, byte[] bytes, string docName)
    {
        if (string.IsNullOrWhiteSpace(printerName))
            throw new ArgumentException("Printer name is required.");
        if (bytes == null || bytes.Length == 0)
            throw new ArgumentException("Print payload is empty.");

        IntPtr hPrinter = IntPtr.Zero;
        DOCINFOA di = new DOCINFOA();
        di.pDocName = string.IsNullOrWhiteSpace(docName) ? "Gians POS Receipt" : docName;
        di.pDataType = "RAW";

        if (!OpenPrinter(printerName.Normalize(), out hPrinter, IntPtr.Zero))
        {
            int err = Marshal.GetLastWin32Error();
            throw new Exception("OpenPrinter failed for '" + printerName + "' (Win32 Error " + err + ").");
        }

        try
        {
            if (!StartDocPrinter(hPrinter, 1, di))
            {
                int err = Marshal.GetLastWin32Error();
                throw new Exception("StartDocPrinter failed (Win32 Error " + err + ").");
            }
            try
            {
                if (!StartPagePrinter(hPrinter))
                {
                    int err = Marshal.GetLastWin32Error();
                    throw new Exception("StartPagePrinter failed (Win32 Error " + err + ").");
                }
                try
                {
                    IntPtr unmanagedPtr = Marshal.AllocCoTaskMem(bytes.Length);
                    try
                    {
                        Marshal.Copy(bytes, 0, unmanagedPtr, bytes.Length);
                        int written = 0;
                        if (!WritePrinter(hPrinter, unmanagedPtr, bytes.Length, out written))
                        {
                            int err = Marshal.GetLastWin32Error();
                            throw new Exception("WritePrinter failed (Win32 Error " + err + ").");
                        }
                    }
                    finally
                    {
                        Marshal.FreeCoTaskMem(unmanagedPtr);
                    }
                }
                finally
                {
                    EndPagePrinter(hPrinter);
                }
            }
            finally
            {
                EndDocPrinter(hPrinter);
            }
        }
        finally
        {
            ClosePrinter(hPrinter);
        }
    }
}
'@

if (-not ('GiansRawPrinterHelper' -as [type])) {
  Add-Type -TypeDefinition $rawPrinterCode -Language CSharp
}
Add-Type -AssemblyName System.Drawing

function Add-CorsHeaders {
  param($Context)
  $res = $Context.Response
  $origin = $Context.Request.Headers['Origin']
  if ($origin) {
    $res.Headers['Access-Control-Allow-Origin'] = $origin
    $res.Headers['Vary'] = 'Origin'
  } else {
    $res.Headers['Access-Control-Allow-Origin'] = '*'
  }
  $res.Headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
  $res.Headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization'
  # Required by Chrome Private Network Access when HTTPS sites call http://127.0.0.1
  $res.Headers['Access-Control-Allow-Private-Network'] = 'true'
}

function Send-Json {
  param(
    $Context,
    [int]$StatusCode,
    $Payload
  )
  Add-CorsHeaders -Context $Context
  $res = $Context.Response
  $res.StatusCode = $StatusCode
  $res.ContentType = 'application/json; charset=utf-8'
  $json = $Payload | ConvertTo-Json -Depth 6 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $res.ContentLength64 = $bytes.Length
  $res.OutputStream.Write($bytes, 0, $bytes.Length)
  $res.OutputStream.Close()
}

function Get-InstalledWindowsPrinters {
  # Use .NET InstalledPrinters directly (~70ms) instead of slow WMI Get-Printer (~1.7s+)
  $defaultName = ''
  try {
    $defaultSettings = New-Object System.Drawing.Printing.PrinterSettings
    $defaultName = $defaultSettings.PrinterName
  } catch {}

  $list = @()
  foreach ($name in [System.Drawing.Printing.PrinterSettings]::InstalledPrinters) {
    $printerName = [string]$name
    $list += [PSCustomObject]@{
      name      = $printerName
      isDefault = ($printerName -eq $defaultName)
    }
  }
  return $list
}

$listener = New-Object System.Net.HttpListener
$prefix = "http://127.0.0.1:$Port/"
$listener.Prefixes.Add($prefix)

try {
  $listener.Start()
} catch {
  Write-HelperLog "Failed to start HttpListener on $prefix : $($_.Exception.Message)"
  throw
}

Write-HelperLog "Listening on $prefix (PID $PID)"
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Gian's Foodhouse - Windows Local Print Helper" -ForegroundColor Cyan
Write-Host "  Listening on $prefix" -ForegroundColor Green
Write-Host "  Keep this window open while using the Cashier POS." -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Cyan

try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $req = $context.Request
    $path = $req.Url.AbsolutePath.TrimEnd('/').ToLowerInvariant()
    $method = $req.HttpMethod.ToUpperInvariant()

    try {
      if ($method -eq 'OPTIONS') {
        Add-CorsHeaders -Context $context
        $context.Response.StatusCode = 204
        $context.Response.OutputStream.Close()
        continue
      }

      if ($method -eq 'GET' -and ($path -eq '' -or $path -eq '/health')) {
        Send-Json -Context $context -StatusCode 200 -Payload @{
          ok      = $true
          service = 'gians-windows-print-helper'
          version = '1.1.0'
        }
        continue
      }

      if ($method -eq 'GET' -and $path -eq '/printers') {
        $printers = Get-InstalledWindowsPrinters
        Send-Json -Context $context -StatusCode 200 -Payload @{
          ok       = $true
          printers = $printers
        }
        continue
      }

      if ($method -eq 'POST' -and $path -eq '/print') {
        $reader = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
        $bodyText = $reader.ReadToEnd()
        $reader.Close()

        $body = $bodyText | ConvertFrom-Json
        $printerName = [string]$body.printerName
        $dataBase64 = [string]$body.dataBase64
        $docName = if ($body.docName) { [string]$body.docName } else { 'Gians POS Receipt' }

        if ([string]::IsNullOrWhiteSpace($printerName)) {
          Send-Json -Context $context -StatusCode 400 -Payload @{ ok = $false; error = 'Missing printerName.' }
          continue
        }
        if ([string]::IsNullOrWhiteSpace($dataBase64)) {
          Send-Json -Context $context -StatusCode 400 -Payload @{ ok = $false; error = 'Missing dataBase64.' }
          continue
        }

        $rawBytes = [Convert]::FromBase64String($dataBase64)
        [GiansRawPrinterHelper]::SendBytesToPrinter($printerName, $rawBytes, $docName)
        Write-HelperLog "Printed $($rawBytes.Length) bytes to '$printerName' ($docName)"
        Write-Host "[$(Get-Date -Format 'HH:mm:ss')] Printed $($rawBytes.Length) bytes to '$printerName' ($docName)" -ForegroundColor Green

        Send-Json -Context $context -StatusCode 200 -Payload @{
          ok          = $true
          printerName = $printerName
          bytesSent   = $rawBytes.Length
        }
        continue
      }

      Send-Json -Context $context -StatusCode 404 -Payload @{ ok = $false; error = 'Endpoint not found.' }
    } catch {
      $errMsg = $_.Exception.Message
      Write-HelperLog "Print error: $errMsg"
      Write-Host "[$(Get-Date -Format 'HH:mm:ss')] Print error: $errMsg" -ForegroundColor Red
      Send-Json -Context $context -StatusCode 500 -Payload @{
        ok    = $false
        error = $errMsg
      }
    }
  }
} finally {
  if ($listener.IsListening) {
    $listener.Stop()
  }
  $listener.Close()
}
