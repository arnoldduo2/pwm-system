import fs from "node:fs";
import path from "node:path";
import { BLOCK_END, BLOCK_START, type ObserveShell } from "./shell-snippets.js";

/**
 * Showing, applying and removing the marked block in a shell profile (wave 4). The owner's own
 * lines are never changed or lost: the profile is handled as bytes (as `latin1` text for any
 * 8-bit encoding, so even bytes that are not valid UTF-8 survive; as UTF-16 for a UTF-16 file),
 * the block is plain ASCII, the file's encoding mark and line endings are kept, a backup copy is
 * made before any write, and a damaged block (one marker without the other) is never guessed at.
 */

type Encoding = "utf16le" | "utf16be" | "bytes";

interface Decoded {
  readonly encoding: Encoding;
  /** The bytes of the encoding mark, put back as they were. */
  readonly mark: Buffer;
  readonly text: string;
  readonly eol: "\n" | "\r\n";
  readonly existed: boolean;
}

export interface ProfileChange {
  /** The profile text before and after, without any encoding mark, for showing to the owner. */
  readonly before: string;
  readonly after: string;
  readonly changed: boolean;
}

export interface ProfileWrite {
  readonly changed: boolean;
  /** The backup copy made before writing; null when nothing was written or nothing existed. */
  readonly backup: string | null;
}

export class ProfileError extends Error {}

function swap16(buffer: Buffer): Buffer {
  const copy = Buffer.from(buffer);
  copy.swap16();
  return copy;
}

function decode(bytes: Buffer, existed: boolean, shell: ObserveShell): Decoded {
  let encoding: Encoding = "bytes";
  let markLength = 0;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = "utf16le";
    markLength = 2;
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = "utf16be";
    markLength = 2;
  } else if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    markLength = 3;
  } else if (bytes.includes(0)) {
    throw new ProfileError(
      "The profile looks like UTF-16 without a byte order mark. Nothing was changed.",
    );
  }
  const body = bytes.subarray(markLength);
  let text: string;
  if (encoding === "utf16le") {
    if (body.length % 2 !== 0)
      throw new ProfileError("The profile is damaged. Nothing was changed.");
    text = body.toString("utf16le");
  } else if (encoding === "utf16be") {
    if (body.length % 2 !== 0)
      throw new ProfileError("The profile is damaged. Nothing was changed.");
    text = swap16(body).toString("utf16le");
  } else {
    text = body.toString("latin1");
  }
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/(?<!\r)\n/g) ?? []).length;
  const eol =
    crlf === 0 && lf === 0 ? (shell === "powershell" ? "\r\n" : "\n") : crlf > lf ? "\r\n" : "\n";
  return { encoding, mark: Buffer.from(bytes.subarray(0, markLength)), text, eol, existed };
}

function encode(decoded: Decoded, text: string): Buffer {
  if (decoded.encoding === "utf16le") {
    return Buffer.concat([decoded.mark, Buffer.from(text, "utf16le")]);
  }
  if (decoded.encoding === "utf16be") {
    return Buffer.concat([decoded.mark, swap16(Buffer.from(text, "utf16le"))]);
  }
  return Buffer.concat([decoded.mark, Buffer.from(text, "latin1")]);
}

function read(file: string, shell: ObserveShell): Decoded {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return decode(Buffer.alloc(0), false, shell);
    }
    throw new ProfileError(`The profile ${file} cannot be read. Nothing was changed.`);
  }
  return decode(bytes, true, shell);
}

interface Found {
  /** Index of the first character of the start marker's line, and just past the end marker's line. */
  readonly from: number;
  readonly to: number;
}

function findBlock(text: string): Found | null {
  const starts = [...text.matchAll(new RegExp(`^${escapeRegex(BLOCK_START)}[ \\t]*\\r?$`, "gm"))];
  const ends = [...text.matchAll(new RegExp(`^${escapeRegex(BLOCK_END)}[ \\t]*\\r?$`, "gm"))];
  if (starts.length === 0 && ends.length === 0) return null;
  const start = starts[0];
  const end = ends[0];
  if (starts.length !== 1 || ends.length !== 1 || start === undefined || end === undefined) {
    throw new ProfileError(
      "The profile holds a damaged Project Brain block (a marker without its pair, or more than one). Nothing was changed; please remove the block by hand.",
    );
  }
  if (end.index < start.index) {
    throw new ProfileError(
      "The profile's Project Brain markers are out of order. Nothing was changed.",
    );
  }
  let to = end.index + end[0].length;
  if (text[to] === "\n") to += 1;
  return { from: start.index, to };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function withEol(text: string, eol: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\n", eol);
}

function installed(decoded: Decoded, snippet: string): string {
  const block = withEol(snippet, decoded.eol);
  const found = findBlock(decoded.text);
  if (found !== null) {
    return `${decoded.text.slice(0, found.from)}${block}${decoded.eol}${decoded.text.slice(found.to)}`;
  }
  if (decoded.text === "") return `${block}${decoded.eol}`;
  const lead = decoded.text.endsWith("\n") ? decoded.eol : `${decoded.eol}${decoded.eol}`;
  return `${decoded.text}${lead}${block}${decoded.eol}`;
}

function removed(decoded: Decoded): string {
  const found = findBlock(decoded.text);
  if (found === null) return decoded.text;
  let from = found.from;
  // The blank line install put in front of the block goes with it.
  const before = decoded.text.slice(0, from);
  const blank = /\r?\n(\r?\n)$/.exec(before);
  if (blank !== null) from = before.length - (blank[1] ?? "").length;
  return `${decoded.text.slice(0, from)}${decoded.text.slice(found.to)}`;
}

/** What installing the block would do to the profile. Reads only. */
export function profileChange(
  shell: ObserveShell,
  profileFile: string,
  snippet: string,
): ProfileChange {
  const decoded = read(profileFile, shell);
  const after = installed(decoded, snippet);
  return { before: decoded.text, after, changed: after !== decoded.text };
}

/** What removing the block would do. Reads only. */
export function removalChange(shell: ObserveShell, profileFile: string): ProfileChange {
  const decoded = read(profileFile, shell);
  const after = removed(decoded);
  return { before: decoded.text, after, changed: after !== decoded.text };
}

export function backupName(profileFile: string, now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  return `${profileFile}.project-brain.bak-${stamp}`;
}

function write(profileFile: string, decoded: Decoded, after: string, now: Date): ProfileWrite {
  let target = profileFile;
  if (decoded.existed) {
    try {
      target = fs.realpathSync(profileFile);
      fs.accessSync(target, fs.constants.W_OK);
    } catch {
      throw new ProfileError(
        `The profile ${profileFile} cannot be written (read-only?). Nothing was changed.`,
      );
    }
  } else {
    fs.mkdirSync(path.dirname(profileFile), { recursive: true });
  }
  // The rewritten profile and its backup keep the old file's mode: a private profile stays private.
  let mode: number | null = null;
  let backup: string | null = null;
  if (decoded.existed) {
    mode = fs.statSync(target).mode & 0o777;
    backup = backupName(profileFile, now);
    let name = backup;
    for (let n = 2; fs.existsSync(name); n += 1) name = `${backup}-${String(n)}`;
    backup = name;
    try {
      fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(backup, mode);
    } catch {
      throw new ProfileError(
        "A backup copy of the profile could not be made. Nothing was changed.",
      );
    }
  }
  const temp = `${target}.project-brain.tmp-${String(process.pid)}`;
  try {
    fs.writeFileSync(temp, encode(decoded, after), { flag: "wx", mode: mode ?? 0o666 });
    // The creation mode is cut by the umask, so it is set again.
    if (mode !== null) fs.chmodSync(temp, mode);
    fs.renameSync(temp, target);
  } catch {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Nothing more to do.
    }
    throw new ProfileError(
      `The profile ${profileFile} could not be written. It is as it was${backup === null ? "" : `; a copy is at ${backup}`}.`,
    );
  }
  return { changed: true, backup };
}

/**
 * Put the block into the profile. A second install of the same block changes nothing and makes no
 * backup. The file is created only when `create` is set.
 */
export function applyProfile(
  shell: ObserveShell,
  profileFile: string,
  snippet: string,
  options: { create?: boolean; now?: Date } = {},
): ProfileWrite {
  const decoded = read(profileFile, shell);
  if (!decoded.existed && options.create !== true) {
    throw new ProfileError(`The profile ${profileFile} does not exist. Nothing was changed.`);
  }
  const after = installed(decoded, snippet);
  if (after === decoded.text && decoded.existed) return { changed: false, backup: null };
  return write(profileFile, decoded, after, options.now ?? new Date());
}

/** Take the marked block out and nothing else. A backup keeps whatever was inside it. */
export function removeProfileBlock(
  shell: ObserveShell,
  profileFile: string,
  options: { now?: Date } = {},
): ProfileWrite {
  const decoded = read(profileFile, shell);
  if (!decoded.existed) return { changed: false, backup: null };
  const after = removed(decoded);
  if (after === decoded.text) return { changed: false, backup: null };
  return write(profileFile, decoded, after, options.now ?? new Date());
}

/** Whether the profile holds the block. Never throws. */
export function profileHasBlock(shell: ObserveShell, profileFile: string): boolean {
  try {
    return findBlock(read(profileFile, shell).text) !== null;
  } catch {
    return false;
  }
}
