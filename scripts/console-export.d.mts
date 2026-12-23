// Type declarations for console-export.mjs. They are written by hand for the same reason as in the header comment of
// console-probe.d.mts.
//
// **This file does not have the whole runner, only what the tests call.** The rest of the runner grabs CDP, clicks and
// makes billed reads, which is not something for a test to call. Adding a declaration is the claim "this may be used
// from outside", so only what is really called from outside is listed.

/**
 * The directory that receives the downloads, and **which branch it came from**.
 *
 * With FIREXPORT_EXPORT_OUT it does mkdir -p on that path, uses it and marks it 'user-supplied'; without it, it makes
 * one with mkdtemp under os.tmpdir() and marks it 'harness-temp'. Whether the report prints the `rm -rf` line hangs on
 * this value alone. The "the download directory: calls the producer, not the judge" tests in
 * test/console.export.test.ts call this function directly.
 *
 * **Both branches return an absolute path.** mkdtemp simply appends to the string os.tmpdir() gives, so a relative
 * TMPDIR yields a relative path, and the user can give FIREXPORT_EXPORT_OUT as a relative path too. The value goes both
 * to the `rm -rf` line of the report and to downloadPath of Browser.setDownloadBehavior, and the two have different
 * working directories. So it is resolved (not realpath: symbolic links are left as they are).
 *
 * It throws two things.
 *  - HarnessError('BAD_ARGS'): FIREXPORT_EXPORT_OUT or os.tmpdir() contains a line break (\n or \r). Refused **before
 *    the directory is made**. POSIX allows such names, so making it would succeed, and then a line we did not write
 *    would slip into the line-based report.
 *  - HarnessError('OUT_DIR_UNWRITABLE'): it could not be made.
 *
 * Both are exit 3, but they mean different things. The first is a wrong call of the harness; the second is the disk not
 * cooperating. The return type is the same.
 */
export declare function makeDownloadDir(): { dir: string; provenance: 'harness-temp' | 'user-supplied' }
