const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * RAW ESC/POS passthrough to a NORMAL Windows-installed printer queue
 * (Control Panel > Devices and Printers) — e.g. the customer's Rongta
 * RP350, installed via the vendor's own Windows driver and showing up as
 * "RONGTA 80mm Series Printer".
 *
 * WHY THIS MODULE EXISTS (see adapters.js's 'usb' transport for the other
 * path): @node-escpos/usb-adapter talks to a printer over libusb, which can
 * only see/claim a USB device when NO Windows driver is bound to it (or a
 * WinUSB/libusb-compatible driver, e.g. one Zadig installs). A printer set
 * up normally through its manufacturer's Windows driver is claimed by that
 * driver at the OS level, so libusb enumeration (findPrinter()) never sees
 * it — that's the entire reason "RONGTA 80mm Series Printer" showed up as
 * "No USB printers found": it was never actually missing, just invisible
 * to that specific transport. Replacing the driver with WinUSB would make
 * it libusb-visible, but that breaks the Windows print queue and is
 * explicitly out of scope.
 *
 * Instead, this sends the exact same ESC/POS byte buffer the other
 * transports send, straight through the Windows print spooler as a job
 * with datatype "RAW" — the driver passes the bytes through completely
 * unprocessed (no GDI rendering, no "fit to page"), the same way a
 * "Generic / Text Only" driver or a vendor ESC/POS receipt-printer driver
 * is documented to behave. This is Microsoft's own documented technique
 * for RAW printer access (KB322091: OpenPrinter / StartDocPrinter /
 * WritePrinter / EndDocPrinter via winspool.drv), implemented here through
 * PowerShell + Add-Type so NO extra native Node module is required beyond
 * what ships with every supported version of Windows — nothing here needs
 * node-gyp/electron-rebuild, and nothing needs installing on the customer's
 * machine after packaging.
 *
 * NOTE: this assumes the printer's Windows driver treats an RAW-datatype
 * job as a pure passthrough, which is standard for ESC/POS receipt-printer
 * drivers (including Rongta's own documented behavior) — but it has NOT
 * been verified here against physical hardware. Confirm with a real Test
 * Print on the customer's machine before relying on it.
 */

const RAW_PRINT_PS1 = `
param(
  [Parameter(Mandatory = $true)][string]$PrinterName,
  [Parameter(Mandatory = $true)][string]$DataFile,
  [string]$DocName = 'POS RAW Job'
)
$ErrorActionPreference = 'Stop'

Add-Type -Namespace RawPrint -Name Winspool -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct DOCINFOW {
  [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
  [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
  [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
}
[DllImport("winspool.drv", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern bool OpenPrinter(string pPrinterName, out IntPtr phPrinter, IntPtr pDefault);
[DllImport("winspool.drv", SetLastError = true)]
public static extern bool ClosePrinter(IntPtr hPrinter);
[DllImport("winspool.drv", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern bool StartDocPrinter(IntPtr hPrinter, int level, ref DOCINFOW pDocInfo);
[DllImport("winspool.drv", SetLastError = true)]
public static extern bool EndDocPrinter(IntPtr hPrinter);
[DllImport("winspool.drv", SetLastError = true)]
public static extern bool StartPagePrinter(IntPtr hPrinter);
[DllImport("winspool.drv", SetLastError = true)]
public static extern bool EndPagePrinter(IntPtr hPrinter);
[DllImport("winspool.drv", SetLastError = true)]
public static extern bool WritePrinter(IntPtr hPrinter, byte[] pBytes, int dwCount, out int dwWritten);
'@

$bytes = [System.IO.File]::ReadAllBytes($DataFile)
$hPrinter = [IntPtr]::Zero
if (-not [RawPrint.Winspool]::OpenPrinter($PrinterName, [ref]$hPrinter, [IntPtr]::Zero)) {
  throw "OpenPrinter failed for '$PrinterName' (Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))"
}
try {
  $docInfo = New-Object RawPrint.Winspool+DOCINFOW
  $docInfo.pDocName = $DocName
  $docInfo.pDataType = "RAW"
  if (-not [RawPrint.Winspool]::StartDocPrinter($hPrinter, 1, [ref]$docInfo)) {
    throw "StartDocPrinter failed (Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))"
  }
  try {
    if (-not [RawPrint.Winspool]::StartPagePrinter($hPrinter)) {
      throw "StartPagePrinter failed (Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))"
    }
    $written = 0
    if (-not [RawPrint.Winspool]::WritePrinter($hPrinter, $bytes, $bytes.Length, [ref]$written)) {
      throw "WritePrinter failed (Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))"
    }
    if ($written -ne $bytes.Length) {
      throw "WritePrinter wrote $written of $($bytes.Length) bytes"
    }
    [RawPrint.Winspool]::EndPagePrinter($hPrinter) | Out-Null
  } finally {
    [RawPrint.Winspool]::EndDocPrinter($hPrinter) | Out-Null
  }
} finally {
  [RawPrint.Winspool]::ClosePrinter($hPrinter) | Out-Null
}
`;

// Get-Printer (PrintManagement module) covers Windows 8 / Server 2012
// onward; Win32_Printer via WMI is the fallback for anything older.
const LIST_PRINTERS_PS1 = `
$ErrorActionPreference = 'Stop'
try {
  Get-Printer | Select-Object -ExpandProperty Name
} catch {
  Get-CimInstance -ClassName Win32_Printer | Select-Object -ExpandProperty Name
}
`;

function runPowerShellScript(script, args = []) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      reject(new Error('windows-only'));
      return;
    }
    const tmpScript = path.join(os.tmpdir(), `pos-raw-print-${Date.now()}-${Math.random().toString(36).slice(2)}.ps1`);
    try {
      fs.writeFileSync(tmpScript, script, 'utf-8');
    } catch (err) {
      reject(err);
      return;
    }
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpScript, ...args],
      { windowsHide: true, timeout: 15000 },
      (err, stdout, stderr) => {
        fs.unlink(tmpScript, () => {});
        if (err) {
          reject(new Error((stderr || err.message || String(err)).trim()));
          return;
        }
        resolve(stdout || '');
      }
    );
  });
}

/**
 * Lists installed Windows printer queue names — the same list Control
 * Panel > Devices and Printers shows, including "RONGTA 80mm Series
 * Printer" once its driver is installed. Returns [] on non-Windows or on
 * any discovery failure (never throws), matching the non-throwing
 * discovery contract listUSBDevices()/listSerialPorts() already follow.
 */
async function listWindowsPrinters() {
  if (process.platform !== 'win32') return [];
  try {
    const stdout = await runPowerShellScript(LIST_PRINTERS_PS1);
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((name) => ({ name, label: name }));
  } catch (err) {
    console.error('[printing] Windows printer discovery failed:', err.message);
    return [];
  }
}

/**
 * Sends `buffer` as a single RAW job to the given Windows printer queue
 * name. Throws on failure (mirrors writeDevice()'s reject-on-error
 * contract in adapters.js) — the caller (adapters.js's writeDevice) is
 * what turns that into the { success: false, reason } shape the rest of
 * the app expects.
 */
async function printWindowsRaw(printerName, buffer) {
  if (process.platform !== 'win32') {
    throw new Error('windows-raw-print-requires-windows');
  }
  if (!printerName) {
    throw new Error('windows-printer-name-required');
  }
  const tmpData = path.join(os.tmpdir(), `pos-raw-data-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  fs.writeFileSync(tmpData, buffer);
  try {
    await runPowerShellScript(RAW_PRINT_PS1, ['-PrinterName', printerName, '-DataFile', tmpData, '-DocName', 'POS Receipt']);
  } finally {
    fs.unlink(tmpData, () => {});
  }
}

module.exports = { listWindowsPrinters, printWindowsRaw };
