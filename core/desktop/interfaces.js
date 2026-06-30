// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — Interface Contracts (DIP foundation)
// Spec: Volume 9 Ch2/Ch6/Ch7/Ch13; MEP Part 5 (SOLID/DIP), Part 15 (secure
// automation). Higher-level components depend ONLY on these abstractions — never
// raw Node APIs — so future providers (computer-use, robotjs, SSH, cloud storage,
// containers, remote execution, OS-native sandboxes) replace the default impls
// WITHOUT changing business logic (GR7, OCP). Per the M16 sign-off requirements.
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IDesktopDriver — native window + input actions (Ch3/Ch4). Backed by
 * the computer-use integration; a Mock backs tests. Screen → reuse M12 Vision.
 *   id; listWindows(); focusWindow(id); moveWindow/resizeWindow/minimize/maximize(id,..)
 *   move(x,y); click(opts); doubleClick(opts); drag(from,to); type(text); hotkey(keys)
 *   captureScreen()
 */
const IDesktopDriver = ['id', 'listWindows', 'focusWindow', 'click', 'type', 'captureScreen'];

/**
 * @interface IFileSystem — file operations (Ch6). Default = Node fs/promises;
 * future SSH/cloud/container providers implement the same contract.
 *   read(p); write(p,data); copy(src,dst); move(src,dst); delete(p);
 *   list(dir); mkdir(dir); exists(p); stat(p); search(dir,pattern); watch(p,cb)
 */
const IFileSystem = ['read', 'write', 'copy', 'move', 'delete', 'list', 'mkdir', 'exists', 'stat', 'search', 'watch'];

/**
 * @interface IProcessManager — process control (Ch7). Default = Node child_process.
 *   start(cmd,args,opts)→{pid}; stop(pid); status(pid); output(pid); list(); wait(pid)
 */
const IProcessManager = ['start', 'stop', 'status', 'output', 'list'];

/**
 * @interface ISandbox — workspace isolation (Ch13). Swappable for OS-native
 * sandboxes/containers/VMs later.
 *   root; resolve(p)→jailed-abs-path (throws on escape); within(p); limits(); cleanup()
 */
const ISandbox = ['resolve', 'within', 'limits', 'cleanup'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IDesktopDriver, IFileSystem, IProcessManager, ISandbox, assertImplements };
