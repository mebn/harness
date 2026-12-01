// Process inspection.
import { execFile } from "node:child_process";
import koffi from "koffi";
import { isWindows } from "./platform";

interface Toolhelp {
  snapshot: (flags: number, pid: number) => unknown;
  first: (h: unknown, e: ProcessEntry) => boolean;
  next: (h: unknown, e: ProcessEntry) => boolean;
  close: (h: unknown) => boolean;
  entrySize: number;
}

interface ProcessEntry {
  dwSize: number;
  th32ProcessID?: number;
  th32ParentProcessID?: number;
  szExeFile?: string;
}

const TH32CS_SNAPPROCESS = 0x2;
const INVALID_HANDLE_VALUE = 0xffffffffffffffffn;

let toolhelp: Toolhelp | undefined;

/** Loads the Toolhelp32 functions from kernel32 once. */
function loadToolhelp(): Toolhelp {
  if (toolhelp) return toolhelp;
  const k = koffi.load("kernel32.dll");
  const entry = koffi.struct("PROCESSENTRY32W", {
    dwSize: "uint32",
    cntUsage: "uint32",
    th32ProcessID: "uint32",
    th32DefaultHeapID: "uintptr_t",
    th32ModuleID: "uint32",
    cntThreads: "uint32",
    th32ParentProcessID: "uint32",
    pcPriClassBase: "int32",
    dwFlags: "uint32",
    szExeFile: koffi.array("char16_t", 260, "String"),
  });
  toolhelp = {
    snapshot: k.func("void* __stdcall CreateToolhelp32Snapshot(uint32 dwFlags, uint32 th32ProcessID)"),
    first: k.func("bool __stdcall Process32FirstW(void* hSnapshot, _Inout_ PROCESSENTRY32W* lppe)"),
    next: k.func("bool __stdcall Process32NextW(void* hSnapshot, _Inout_ PROCESSENTRY32W* lppe)"),
    close: k.func("bool __stdcall CloseHandle(void* hObject)"),
    entrySize: koffi.sizeof(entry),
  };
  return toolhelp;
}

/**
 * Reports whether a process has started others that are still running (console hosts
 * aside), such as a command running in a shell.
 */
export async function hasChildProcesses(pid: number): Promise<boolean> {
  if (!isWindows()) {
    // pgrep exits 0 when it finds a match.
    return new Promise((resolve) => execFile("pgrep", ["-P", String(pid)], (err) => resolve(!err)));
  }
  let th: Toolhelp;
  try {
    th = loadToolhelp();
  } catch {
    return false;
  }
  const snap = th.snapshot(TH32CS_SNAPPROCESS, 0);
  if (!snap || koffi.address(snap) === INVALID_HANDLE_VALUE) return false;
  try {
    const e: ProcessEntry = { dwSize: th.entrySize };
    for (let ok = th.first(snap, e); ok; ok = th.next(snap, e)) {
      if (e.th32ParentProcessID !== pid || e.th32ProcessID === pid) continue;
      const name = (e.szExeFile ?? "").toLowerCase();
      if (name !== "conhost.exe" && name !== "openconsole.exe") return true;
    }
    return false;
  } finally {
    th.close(snap);
  }
}
