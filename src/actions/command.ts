/**
 * Reads a shell command line into the programs it would run. Pure text work: nothing is run,
 * expanded or looked up, and no store is opened.
 *
 * This is not a sandbox and not a shell. It splits on the operators outside quotes, follows the
 * wrappers it knows (`sudo`, `timeout`, `bash -c`, `powershell -Command`, `eval`,
 * `Start-Process`, `find -exec`, `agentrun run` and the like) and reads command substitutions,
 * because those run. Where the program itself cannot be read the segment is marked opaque rather
 * than guessed; what is unterminated, wrapped too deep or fed to a shell on its input is marked
 * unread.
 *
 * Out of reach, by design: another interpreter (`python -c`, `node -e`, `perl`, `ruby`), a
 * script file or package script (`bash x.sh`, `. ./x`, `powershell -File`, `pnpm run clean`), an
 * alias or shell function, a git alias, a command sent to another machine (`ssh`), and a
 * variable that supplies arguments rather than the program. None of those is looked into.
 */

export type Shell = "bash" | "powershell";

/** The rules a part of a command was read by. `cmd` is split as PowerShell is. */
export type Dialect = Shell | "cmd";

export interface Segment {
  /** The program (base name, lower case) and its arguments, with quoting removed. */
  readonly words: readonly string[];
  /** The text the segment was read from. */
  readonly raw: string;
  /** The program, or the rest of the line, could not be read. */
  readonly opaque: boolean;
  /** Wrappers that were taken off, outermost first. */
  readonly wrappers: readonly string[];
  /** The body of a here-document given to this command. */
  readonly input?: string;
  /** Part of the command was not read: too long, too deep, unterminated or fed to a shell. */
  readonly unread?: boolean;
  readonly shell: Dialect;
  /** It takes the output of the command before it. */
  readonly piped?: boolean;
  /** PowerShell: an opening bracket follows at once, so more is given than the words show. */
  readonly bracket?: boolean;
}

/** Only this much of a command is read. A longer one is treated as unread. */
export const MAX_COMMAND_CHARS = 20_000;
/** The most parts of one command that are looked at; the rest counts as not read. */
const MAX_SEGMENTS = 500;
const MAX_WRAPPERS = 4;
/** How deep substitutions inside substitutions are followed. */
const MAX_NESTING = 8;

interface Word {
  readonly text: string;
  readonly quoted: boolean;
  /** Holds a command substitution. */
  readonly substituted: boolean;
  /** Written as `$'...'` or `$"..."`: its text is made up as it runs. */
  readonly made?: boolean;
}

interface Piece {
  words: Word[];
  start: number;
  end: number;
  input?: string;
  /** Something in it was never closed. */
  broken?: boolean;
  piped?: boolean;
  herestring?: boolean;
  bracket?: boolean;
  /** Started with PowerShell's call operator: a variable here is a program, not a value. */
  called?: boolean;
  /** Inside `((...))`, or a `case` pattern: its first word is not a program. */
  data?: boolean;
}

interface Heredoc {
  readonly delimiter: string;
  /** A quoted delimiter: nothing in the body runs. */
  readonly quoted: boolean;
  readonly piece: Piece;
}

const UNREAD: Segment = {
  words: [],
  raw: "",
  opaque: true,
  wrappers: [],
  unread: true,
  shell: "bash",
};

const ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  t: "\t",
  r: "\r",
  "\\": "\\",
  "'": "'",
  '"': '"',
};

/** The text of `$'...'` from its first character, and where it ends (-1: never). */
function ansiQuoted(src: string, from: number): { text: string; end: number } {
  let text = "";
  let i = from;
  while (i < src.length) {
    const c = src.charAt(i);
    if (c === "'") return { text, end: i + 1 };
    if (c !== "\\") {
      text += c;
      i += 1;
      continue;
    }
    const code = /^(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|([0-7]{1,3}))/.exec(
      src.slice(i + 1, i + 6),
    );
    if (code === null) {
      const next = src.charAt(i + 1);
      text += ESCAPES[next] ?? `\\${next}`;
      i += 2;
    } else {
      const hex = code[1] ?? code[2];
      text += String.fromCharCode(parseInt(hex ?? code[3] ?? "0", hex === undefined ? 8 : 16));
      i += 1 + code[0].length;
    }
  }
  return { text, end: -1 };
}

/** Split `src` from `from` into pieces, until `closer` or the end. Returns where it stopped. */
function lex(
  src: string,
  shell: Shell,
  from: number,
  closer: ")" | "`" | null,
  nesting: number,
  out: Piece[],
  arithmetic = false,
  /** False for cmd, where `#` starts no comment. */
  comments = true,
): number {
  let piece: Piece = { words: [], start: from, end: from };
  let word: string | null = null;
  let quoted = false;
  let substituted = false;
  let made = false;
  let dropNext = false;
  let open = 0;
  const heredocs: Heredoc[] = [];
  /** The depth a `((` was opened at, while it still looks like arithmetic. */
  let sums: number | null = arithmetic ? -1 : null;
  let summed: Piece[] = [];
  /** Where the next `}`, `$(` or backquote after a `${` is, remembered between them. */
  let special = -1;
  let i = from;

  /** The word being built. Asked through a call: closures change it. */
  const building = (): string | null => word;
  const bare = (): boolean => !quoted;
  const add = (text: string, isQuoted = false): void => {
    word = (word ?? "") + text;
    quoted ||= isQuoted;
  };
  const endWord = (): void => {
    if (word === null) return;
    if (dropNext) dropNext = false;
    else piece.words.push({ text: word, quoted, substituted, ...(made ? { made } : {}) });
    word = null;
    quoted = false;
    substituted = false;
    made = false;
  };
  const endPiece = (at: number, next: number): void => {
    endWord();
    dropNext = false;
    piece.end = at;
    const kept =
      piece.words.length > 0 || piece.broken === true || heredocs.some((h) => h.piece === piece);
    if (kept) {
      if (sums !== null) {
        piece.data = true;
        summed.push(piece);
      }
      out.push(piece);
    }
    // A pipe still waits for its command across an empty piece, as at the end of a line.
    const piped = !kept && piece.piped === true;
    piece = { words: [], start: next, end: next, ...(piped ? { piped } : {}) };
  };
  /** `$(` or a backquote: what it holds runs, so it is read as commands of its own. */
  const substitution = (at: number, inner: ")" | "`", skip: number): number => {
    word = (word ?? "") + (inner === ")" ? "$()" : "``");
    substituted = true;
    const sum = shell === "bash" && inner === ")" && src.charAt(at + skip) === "(";
    return lex(src, shell, at + skip, inner, nesting + 1, out, sum);
  };
  /** Read what runs inside text that is otherwise only data. */
  const inside = (start: number, stop: number): void => {
    const limited = src.slice(0, stop);
    let j = start;
    while (j < stop) {
      const c = src.charAt(j);
      if (c === (shell === "bash" ? "\\" : "`")) j += 2;
      else if (c === "$" && src.charAt(j + 1) === "(") {
        if (nesting >= MAX_NESTING) {
          piece.broken = true;
          return;
        }
        const sum = shell === "bash" && src.charAt(j + 2) === "(";
        j = lex(limited, shell, j + 2, ")", nesting + 1, out, sum);
      } else if (shell === "bash" && c === "`" && nesting < MAX_NESTING) {
        j = lex(limited, shell, j + 1, "`", nesting + 1, out);
      } else j += 1;
    }
  };
  /** Read the bodies of the here-documents opened on the line that just ended. */
  const bodies = (at: number): number => {
    let pos = at;
    for (const doc of heredocs.splice(0)) {
      const lines: string[] = [];
      const start = Math.min(pos, src.length);
      let stop = start;
      let closed = false;
      while (pos < src.length) {
        const newline = src.indexOf("\n", pos);
        const end = newline === -1 ? src.length : newline;
        const line = src.slice(pos, end);
        pos = end + 1;
        closed = line.trim() === doc.delimiter;
        if (closed) break;
        lines.push(line);
        stop = end;
      }
      doc.piece.input = lines.join("\n");
      if (!closed) doc.piece.broken = true;
      if (!doc.quoted) inside(start, stop);
    }
    return Math.min(pos, src.length);
  };
  const doubleQuoted = (at: number): number => {
    let j = at + 1;
    add("", true);
    while (j < src.length) {
      const c = src.charAt(j);
      const n = src.charAt(j + 1);
      if (c === '"') {
        if (shell === "powershell" && n === '"') {
          add('"');
          j += 2;
          continue;
        }
        return j + 1;
      }
      if (shell === "bash" && c === "\\" && '"\\$`\n'.includes(n) && n !== "") {
        if (n !== "\n") add(n);
        j += 2;
      } else if (shell === "powershell" && c === "`") {
        add(n);
        j += 2;
      } else if (c === "$" && n === "(" && nesting < MAX_NESTING) {
        j = substitution(j, ")", 2);
      } else if (shell === "bash" && c === "`" && closer !== "`" && nesting < MAX_NESTING) {
        j = substitution(j, "`", 1);
      } else {
        add(c);
        j += 1;
      }
    }
    piece.broken = true;
    return j;
  };

  while (i < src.length) {
    const c = src.charAt(i);
    const n = src.charAt(i + 1);
    if (closer === "`" && c === "`") {
      endPiece(i, i + 1);
      return i + 1;
    }
    if (c === " " || c === "\t" || c === "\r") {
      endWord();
      i += 1;
    } else if (c === "\n") {
      endPiece(i, i + 1);
      i = bodies(i + 1);
      piece.start = i;
    } else if (shell === "bash" && c === "$" && n === "'") {
      const found = ansiQuoted(src, i + 2);
      add(found.text, true);
      made = true;
      if (found.end === -1) piece.broken = true;
      i = found.end === -1 ? src.length : found.end;
    } else if (shell === "bash" && c === "$" && n === '"') {
      made = true;
      i += 1;
    } else if (
      shell === "powershell" &&
      comments &&
      c === "<" &&
      n === "#" &&
      building() === null
    ) {
      const close = src.indexOf("#>", i + 2);
      if (close === -1) piece.broken = true;
      i = close === -1 ? src.length : close + 2;
    } else if (shell === "bash" && "&|<>()".includes(c) && inCondition(piece)) {
      add(c);
      i += 1;
    } else if (shell === "bash" && c === "\\") {
      if (n !== "\n" && n !== "\r") add(n);
      i += 2;
    } else if (shell === "powershell" && c === "`") {
      if (n !== "\n" && n !== "\r") add(n);
      i += 2;
    } else if (
      shell === "powershell" &&
      c === "@" &&
      (n === "'" || n === '"') &&
      /^\r?\n/.test(src.slice(i + 2, i + 4))
    ) {
      const close = src.indexOf(`\n${n}@`, i + 2);
      const stop = close === -1 ? src.length : close;
      const start = src.indexOf("\n", i) + 1;
      add(src.slice(start, stop), true);
      if (close === -1) piece.broken = true;
      if (n === '"') inside(start, stop);
      i = close === -1 ? src.length : close + 3;
    } else if (c === "'") {
      let j = i + 1;
      add("", true);
      for (;;) {
        const close = src.indexOf("'", j);
        if (close === -1) {
          add(src.slice(j));
          piece.broken = true;
          j = src.length;
          break;
        }
        add(src.slice(j, close));
        j = close + 1;
        if (shell !== "powershell" || src.charAt(j) !== "'") break;
        add("'");
        j += 1;
      }
      i = j;
    } else if (c === '"') {
      i = doubleQuoted(i);
    } else if (c === "$" && n === "(" && nesting < MAX_NESTING) {
      i = substitution(i, ")", 2);
    } else if (shell === "bash" && c === "`" && nesting < MAX_NESTING) {
      i = substitution(i, "`", 1);
    } else if (c === "$" && n === "{") {
      if (special < i + 2) {
        const next = shell === "bash" ? /\}|`|\$\(/g : /\}|\$\(/g;
        next.lastIndex = i + 2;
        special = next.exec(src)?.index ?? src.length;
      }
      if (special === src.length) {
        piece.broken = true;
        add(src.slice(i));
        i = src.length;
      } else if (src.charAt(special) === "}") {
        add(src.slice(i, special + 1));
        i = special + 1;
      } else {
        // Something inside it runs: read on, character by character.
        add("${");
        i += 2;
      }
    } else if (comments && c === "#" && building() === null) {
      const newline = src.indexOf("\n", i);
      i = newline === -1 ? src.length : newline;
    } else if (c === "<" || c === ">" || (c === "&" && n === ">")) {
      if (/^\d+$/.test(building() ?? "") && bare()) word = null;
      else endWord();
      const opens = shell === "bash" && c === "<" && n === "<" && src.charAt(i + 2) !== "<";
      if (opens && sums === null) {
        const found = /^<<-?[ \t]*(\\?)(["']?)([^\s"';&|<>()]+)\2/.exec(src.slice(i, i + 200));
        if (found === null) {
          i += 2;
        } else {
          const literal = found[1] !== "" || found[2] !== "";
          heredocs.push({ delimiter: found[3] ?? "", quoted: literal, piece });
          i += found[0].length;
        }
      } else if ((c === "<" || c === ">") && n === "(") {
        i += 1;
      } else {
        const operator = /^(?:<<<|>>|>&|<&|>\||&>>|&>|<|>)/.exec(src.slice(i, i + 3));
        if (operator?.[0] === "<<<") piece.herestring = true;
        i += operator?.[0].length ?? 1;
        dropNext = true;
      }
    } else if (c === "&" && shell === "powershell" && n !== "&" && calls(piece, building())) {
      endWord();
      piece.called = true;
      i += 1; // The call operator: what follows is the program.
      // A bracket after it works out which program: that cannot be read.
      if (/^[ \t]*\(/.test(src.slice(i, i + 40))) {
        piece.words.push({ text: "$()", quoted: false, substituted: true });
      }
    } else if (c === "|" && n === "|") {
      endPiece(i, i + 2);
      delete piece.piped;
      i += 2;
    } else if (c === "|") {
      endPiece(i, i + 1);
      piece.piped = true;
      i += n === "&" ? 2 : 1;
    } else if (c === ";" || c === "&") {
      if (!comments && c === ";") {
        endWord();
        piece.bracket = true;
      }
      endPiece(i, i + 1);
      i += 1;
    } else if (c === "(") {
      if (shell === "powershell") {
        endWord();
        if (piece.words.length > 0) piece.bracket = true;
      }
      endPiece(i, i + 1);
      if (shell === "bash" && n === "(" && sums === null) sums = open;
      open += 1;
      i += 1;
    } else if (c === ")") {
      endWord();
      if (shell === "bash" && open === 0 && closer !== ")") piece.data = true;
      endPiece(i, i + 1);
      if (open === 0 && closer === ")") return i + 1;
      open = Math.max(0, open - 1);
      if (sums !== null) {
        // `((a) b)` is two subshells, not arithmetic: its words are programs after all.
        if (open === sums + 1 && n !== ")") {
          for (const found of summed) delete found.data;
          sums = null;
          summed = [];
        } else if (open <= sums) {
          sums = null;
          summed = [];
        }
      }
      i += 1;
    } else if (shell === "powershell" && (c === "{" || c === "}")) {
      endPiece(i, i + 1);
      i += 1;
    } else {
      add(c);
      i += 1;
    }
  }
  if (closer !== null || inCondition(piece)) piece.broken = true;
  endPiece(src.length, src.length);
  bodies(src.length);
  return src.length;
}

/** Between `[[` and `]]` bash reads operators as part of the test, not as the end of a command. */
function inCondition(piece: Piece): boolean {
  const opening = piece.words.find((w) => w.quoted || !KEYWORDS.has(w.text));
  if (opening?.text !== "[[" || opening.quoted) return false;
  return !piece.words.some((w) => w.text === "]]");
}

/** Whether a `&` here is PowerShell's call operator rather than the end of a command. */
function calls(piece: Piece, word: string | null): boolean {
  if (word !== null) return /^\$[\w:]+\+?=$/.test(word);
  const last = piece.words.at(-1)?.text;
  return last === undefined || last === "=" || last === "+=";
}

const KEYWORDS = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{", "}"]);

/** The base name of a program, lower case, without a Windows program extension. */
export function programName(word: string): string {
  const base = word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1);
  return base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
}

/** Options of a wrapper that take the next word with them. */
const WRAPPER_VALUES: Readonly<Record<string, readonly string[]>> = {
  sudo: [
    "-u",
    "-g",
    "-h",
    "-p",
    "-C",
    "-D",
    "-R",
    "-T",
    "-r",
    "-t",
    "-U",
    "--user",
    "--group",
    "--host",
    "--prompt",
    "--close-from",
    "--chdir",
    "--chroot",
    "--command-timeout",
    "--role",
    "--type",
    "--other-user",
  ],
  doas: ["-u", "-a", "-C"],
  env: ["-u", "-C", "--unset", "--chdir"],
  time: ["-o", "-f"],
  nohup: [],
  xargs: [
    "-n",
    "-I",
    "-P",
    "-L",
    "-s",
    "-d",
    "-E",
    "-a",
    "--max-args",
    "--max-procs",
    "--max-lines",
    "--delimiter",
    "--arg-file",
  ],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  nice: ["-n", "--adjustment"],
  exec: ["-a"],
  stdbuf: ["-i", "-o", "-e", "--input", "--output", "--error"],
  command: [],
  setsid: [],
  busybox: [],
};

/** Names that mean something else outside a Unix shell, as `timeout` does on Windows. */
const UNIX_WRAPPERS = new Set(["timeout", "nice", "exec", "stdbuf", "command", "setsid"]);
/** Wrappers whose short options may be written together, the value taker last: `-nu root`. */
const CLUSTERED = new Set(["sudo", "doas"]);

function skipOptions(words: readonly Word[], program: string): Word[] {
  const values = WRAPPER_VALUES[program] ?? [];
  const takes = (text: string): boolean =>
    values.includes(text) ||
    (CLUSTERED.has(program) &&
      /^-[A-Za-z]{2,}$/.test(text) &&
      values.includes(`-${text.slice(-1)}`));
  let i = 1;
  while (i < words.length) {
    const text = words[i]?.text ?? "";
    if (program === "env" && /^[A-Za-z_]\w*=/.test(text)) i += 1;
    else if (text === "--") {
      i += 1;
      break;
    } else if (text.startsWith("-")) i += takes(text) ? 2 : 1;
    else break;
  }
  // `timeout` is given how long before what.
  return words.slice(program === "timeout" ? i + 1 : i);
}

/** What a wrapper runs, when this word is one here; null when it is an ordinary program. */
function wrapped(words: readonly Word[], program: string, dialect: Dialect): Word[] | null {
  if (!Object.hasOwn(WRAPPER_VALUES, program)) return null;
  if (dialect !== "bash" && UNIX_WRAPPERS.has(program)) return null;
  // `command -v x` only looks x up.
  if (program === "command" && words.slice(1, 3).some((w) => /^-[A-Za-z]*[vV]/.test(w.text))) {
    return null;
  }
  const rest = skipOptions(words, program);
  return rest.length === 0 ? null : rest;
}

/** `env -S "..."`: the string it is given is split into the command. */
function splitString(words: readonly Word[]): string | null {
  for (let i = 1; i < words.length; i += 1) {
    const text = words[i]?.text ?? "";
    if (!text.startsWith("-") && !/^[A-Za-z_]\w*=/.test(text)) return null;
    const found = /^(?:--split-string(?:=(.*))?|-[A-Za-z0-9]*?S(.*))$/s.exec(text);
    if (found === null) continue;
    const attached = found[1] ?? found[2] ?? "";
    const rest = words.slice(i + 1).map((w) => w.text);
    return [attached, ...rest].join(" ").trim();
  }
  return null;
}

interface Context {
  readonly dialect: Dialect;
  readonly raw: string;
  readonly input: string | undefined;
  readonly wrappers: readonly string[];
  readonly piped: boolean;
  readonly herestring: boolean;
  readonly bracket: boolean;
  readonly called: boolean;
  readonly data: boolean;
}

function joined(words: readonly Word[]): string {
  return words.map((w) => w.text).join(" ");
}

/** A script that is nothing but a variable: what will run is not in the command. */
const VARIABLE_ONLY = /^\$(\{[^}]*\}|[\w:.]+|\(\))$/;

const SHELL_PROGRAMS = new Set(["bash", "sh", "zsh", "dash", "ksh", "ash"]);

/** Whether the program cannot be known from the words. */
function unknowable(head: Word, ctx: Context): boolean {
  if (head.made === true) return true;
  const text = head.text;
  if (ctx.dialect === "powershell") {
    // A variable that nothing calls is a value: it runs no program.
    if (text.startsWith("$")) return ctx.called;
    return head.substituted;
  }
  if (head.substituted || text.includes("``")) return true;
  if (ctx.data) return false;
  if (ctx.dialect === "cmd") return /[$%^!]/.test(text);
  // A variable, a pattern or a list in braces names the program only as it runs.
  return text.includes("$") || (!head.quoted && /[*?]|\{[^{}]*,[^{}]*\}/.test(text));
}

/** Take the wrappers off one piece and say what it runs. */
function unwrap(given: readonly Word[], ctx: Context): Segment[] {
  let words = [...given];
  const wrappers = [...ctx.wrappers];
  const dialect = ctx.dialect;
  const segment = (program: string, opaque: boolean, unread = false): Segment => ({
    words: [program, ...words.slice(1).map((w) => w.text)],
    raw: ctx.raw,
    opaque,
    wrappers,
    shell: dialect,
    ...(ctx.input === undefined ? {} : { input: ctx.input }),
    ...(ctx.piped ? { piped: true } : {}),
    ...(ctx.bracket ? { bracket: true } : {}),
    ...(unread ? { unread: true } : {}),
  });
  const emit = (program: string, opaque: boolean): Segment[] => [segment(program, opaque)];
  /** What a wrapper runs from a string is read as a command line of its own. */
  const script = (text: string, inner: Dialect, wrapper: string): Segment[] =>
    read(text, inner, [...wrappers, wrapper]);
  const fed = ctx.piped || ctx.herestring || ctx.input !== undefined;
  /** A shell that takes its commands from its input: what can be seen of them, and the rest. */
  const fedShell = (program: string, inner: Dialect): Segment[] => [
    ...(ctx.input === undefined ? [] : script(ctx.input, inner, program)),
    segment(program, false, true),
  ];
  /** A command made from a string, with the word that it is not all there when it is made up. */
  const made = (program: string, inner: Segment[], known: boolean): Segment[] =>
    known ? inner : [...inner, segment(program, false, true)];

  for (;;) {
    const head = words[0];
    if (head === undefined) return [];
    if (dialect === "bash" && !head.quoted && KEYWORDS.has(head.text)) {
      words = words.slice(1);
      continue;
    }
    if (dialect === "bash" && /^[A-Za-z_]\w*\+?=/.test(head.text)) {
      words = words.slice(1);
      continue;
    }
    if (dialect === "powershell" && head.text.startsWith("$") && !head.substituted) {
      const next = words[1];
      if (next !== undefined && (next.text === "=" || next.text === "+=")) {
        // `$x = "text"` stores a string; `$x = git push` and `$x = & "git"` run a command.
        if (words[2]?.quoted === true && !ctx.called) return [];
        words = words.slice(2);
        continue;
      }
      const inline = /^\$[\w:]+\+?=(.+)$/.exec(head.text);
      if (inline !== null) {
        words = [{ ...head, text: inline[1] ?? "" }, ...words.slice(1)];
        continue;
      }
    }
    const program = programName(head.text);
    if (unknowable(head, ctx)) return emit(program, true);
    const args = words.slice(1);
    // A dot runs the file a variable names, in this session.
    if (dialect === "powershell" && head.text === "." && args[0]?.text.startsWith("$") === true) {
      return emit(program, true);
    }
    if (wrappers.length >= MAX_WRAPPERS && isWrapper(program, words, dialect)) return [UNREAD];

    if (program === "env") {
      const split = splitString(words);
      if (split !== null) return script(split, "bash", "env");
    }
    const rest = wrapped(words, program, dialect);
    if (rest !== null) {
      wrappers.push(program);
      words = rest;
      continue;
    }
    if (SHELL_PROGRAMS.has(program)) {
      const at = args.findIndex((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w.text));
      const text = at === -1 ? undefined : args.slice(at + 1).find((w) => !/^-/.test(w.text))?.text;
      // `xargs` adds to the command from its input, which is not on the line.
      const added = wrappers.includes("xargs");
      if (text !== undefined) return made(program, script(text, "bash", program), !added);
      const fromInput =
        args.some((w) => w.text === "-s" || w.text === "-") ||
        args.every((w) => w.text.startsWith("-"));
      if (added || (fed && fromInput)) return fedShell(program, "bash");
      return emit(program, false);
    }
    if (program === "powershell" || program === "pwsh") {
      let i = 0;
      while (i < args.length) {
        const written = (args[i]?.text ?? "").toLowerCase();
        if (written === "-" || !/^[-/]/.test(written)) break;
        const name = written.slice(1);
        const short = (full: string) => name !== "" && full.startsWith(name);
        if (name === "ec" || short("encodedcommand")) return emit(program, true);
        if (short("file")) return emit(program, false);
        if (short("command")) {
          i += 1;
          break;
        }
        const takesValue =
          name === "ep" ||
          name === "wd" ||
          [
            "executionpolicy",
            "windowstyle",
            "version",
            "inputformat",
            "outputformat",
            "workingdirectory",
            "configurationname",
          ].some(short);
        i += takesValue ? 2 : 1;
      }
      const run = args.slice(i);
      if (run.length === 0 || joined(run) === "-") {
        return fed ? fedShell(program, "powershell") : emit(program, false);
      }
      if (VARIABLE_ONLY.test(joined(run))) return [segment(program, true, true)];
      return script(joined(run), "powershell", program);
    }
    if (program === "cmd") {
      const switches = /^(?:\/\/?[a-z](?::\w+)?)*?\/\/?[ckr](.*)$/i;
      const at = args.findIndex((w) => switches.test(w.text));
      if (at === -1) return fed ? [segment(program, false, true)] : emit(program, false);
      const first = switches.exec(args[at]?.text ?? "")?.[1] ?? "";
      // cmd keeps backslashes and joins with `&`, as the PowerShell reading does.
      const text = [first, joined(args.slice(at + 1))].join(" ").trim();
      return script(text, "cmd", "cmd");
    }
    if (dialect === "bash" && program === "eval" && args.length > 0) {
      const known = !args.some((w) => w.substituted || w.text.includes("$"));
      return made(program, script(joined(args), "bash", "eval"), known);
    }
    if (dialect !== "bash" && (program === "iex" || program === "invoke-expression")) {
      const run = args.filter((w) => w.quoted || !/^-c[a-z]*$/i.test(w.text));
      if (run.length === 0) return [segment(program, false, true)];
      const known = !ctx.bracket && !run.some((w) => w.substituted || w.text.includes("$"));
      return made(program, script(joined(run), "powershell", "iex"), known);
    }
    if (dialect === "powershell" && /^(start-process|saps|start)$/.test(program)) {
      const started = startProcess(args);
      if (started === null) return emit(program, false);
      if (started.program.substituted || started.program.text.startsWith("$")) {
        return emit(program, true);
      }
      const inner = script(started.text, "powershell", "start-process");
      return made(program, inner, started.known && !ctx.bracket);
    }
    if (dialect === "bash" && program === "find") {
      const found = executed(args, { ...ctx, wrappers: [...wrappers, "find"] });
      return [segment(program, false), ...found];
    }
    const agent = agentrunArgs(program, args);
    if (agent !== null && agent[0]?.text === "run") {
      let inner: Dialect = dialect;
      let i = 1;
      while (i < agent.length) {
        const text = agent[i]?.text ?? "";
        if (text === "--shell") {
          inner = agent[i + 1]?.text === "powershell" ? "powershell" : "bash";
          i += 2;
        } else if (text === "-c") {
          return script(agent[i + 1]?.text ?? "", inner, "agentrun");
        } else if (text === "--") {
          i += 1;
          break;
        } else if (/^--(timeout|stall|label|cwd|name|max-output)$/.test(text)) {
          i += 2;
        } else if (text.startsWith("-")) {
          i += 1;
        } else break;
      }
      const run = agent.slice(i);
      if (run.length === 0) return emit(program, false);
      wrappers.push("agentrun");
      words = run;
      continue;
    }
    return emit(program, false);
  }
}

/** The commands `find` runs on what it finds. */
function executed(args: readonly Word[], ctx: Context): Segment[] {
  const found: Segment[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(args[i]?.text ?? "")) continue;
    let end = i + 1;
    while (end < args.length && args[end]?.text !== ";" && args[end]?.text !== "+") end += 1;
    found.push(...unwrap(args.slice(i + 1, end), { ...ctx, piped: false, herestring: false }));
    i = end;
  }
  return found;
}

const START_LIST = /^-(a|ar|arg|args|argu\w*)$/;
const START_VALUES = /^-(verb|workingdirectory|wd|windowstyle|credential|redirectstandard\w+)$/;

/** What `Start-Process` starts, written as a command line. `known`: nothing in it is made up. */
function startProcess(
  args: readonly Word[],
): { program: Word; text: string; known: boolean } | null {
  let program: Word | undefined;
  const list: Word[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i];
    if (word === undefined) continue;
    // A quoted word is a value even when it starts with a dash.
    const option = word.quoted ? "" : word.text.toLowerCase();
    const positional = !option.startsWith("-");
    if (START_LIST.test(option) || (positional && program !== undefined)) {
      let at = positional ? i : i + 1;
      // The list goes on while a comma joins the next word to it.
      for (; at < args.length; at += 1) {
        const taken = args[at];
        if (taken === undefined) break;
        list.push(taken);
        if (!taken.text.endsWith(",") && args[at + 1]?.text.startsWith(",") !== true) break;
      }
      i = at;
    } else if (/^-(filepath|file|path)$/.test(option)) {
      program = args[i + 1];
      i += 1;
    } else if (START_VALUES.test(option)) i += 1;
    else if (positional) program = word;
  }
  if (program === undefined) return null;
  const parts = list.flatMap((w) => w.text.split(",")).filter((p) => p !== "");
  const quote = (p: string) => (parts.length > 1 && /\s/.test(p) ? `"${p}"` : p);
  const name = /\s/.test(program.text) ? `& "${program.text}"` : program.text;
  const known = !list.some((w) => w.substituted || w.text.includes("$") || w.text === "@");
  return { program, text: [name, ...parts.map(quote)].join(" "), known };
}

/** The words after `agentrun`, however it was started; null when this is something else. */
function agentrunArgs(program: string, args: readonly Word[]): readonly Word[] | null {
  if (program === "agentrun") return args;
  if (!/^(python[\d.]*|py)$/.test(program)) return null;
  const at = args.findIndex((w) => programName(w.text) === "agentrun.py");
  return at === -1 ? null : args.slice(at + 1);
}

const OTHER_WRAPPERS =
  /^(powershell|pwsh|cmd|agentrun|eval|iex|invoke-expression|start-process|saps)$/;

function isWrapper(program: string, words: readonly Word[], dialect: Dialect): boolean {
  if (SHELL_PROGRAMS.has(program) || OTHER_WRAPPERS.test(program)) return true;
  return wrapped(words, program, dialect) !== null;
}

function read(text: string, dialect: Dialect, wrappers: readonly string[]): Segment[] {
  const pieces: Piece[] = [];
  const shell = dialect === "bash" ? "bash" : "powershell";
  lex(text, shell, 0, null, 0, pieces, false, dialect !== "cmd");
  return pieces.flatMap((p) => {
    const raw = text.slice(p.start, p.end).trim();
    const found = unwrap(p.words, {
      dialect,
      raw,
      input: p.input,
      wrappers,
      piped: p.piped === true,
      herestring: p.herestring === true,
      bracket: p.bracket === true,
      called: p.called === true,
      data: p.data === true,
    });
    if (p.broken !== true) return found;
    if (found.length === 0) return [{ ...UNREAD, raw }];
    return found.map((s) => ({ ...s, unread: true }));
  });
}

export function readCommand(command: string, shell: Shell): readonly Segment[] {
  let text = command.slice(0, MAX_COMMAND_CHARS).replaceAll("\r\n", "\n");
  // PowerShell takes typographic quotes for quotes.
  if (shell === "powershell") {
    text = text.replace(/[‘-‛]/g, "'").replace(/[“-„]/g, '"');
  }
  const segments = read(text, shell, []);
  const kept = segments.slice(0, MAX_SEGMENTS);
  const cut = command.length > MAX_COMMAND_CHARS || segments.length > MAX_SEGMENTS;
  return cut ? [...kept, UNREAD] : kept;
}

/** Options of a program that take the next word with them, so it is not read as a subcommand. */
const VALUE_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  git: ["-C", "-c", "--git-dir", "--work-tree", "--namespace"],
  kubectl: ["-n", "--namespace", "--context", "--kubeconfig"],
  docker: ["-H", "--host", "--context", "--config"],
  npm: ["--filter", "-F", "--prefix", "-C", "--workspace", "--dir"],
  pnpm: ["--filter", "-F", "--prefix", "-C", "--workspace", "--dir"],
  yarn: ["--cwd"],
  gh: ["-R", "--repo"],
  apt: ["-o"],
  "apt-get": ["-o"],
};

/** The arguments of a segment that are not options: its subcommand first. */
export function operands(segment: Segment): string[] {
  const values = VALUE_OPTIONS[segment.words[0] ?? ""] ?? [];
  const found: string[] = [];
  for (let i = 1; i < segment.words.length; i += 1) {
    const word = segment.words[i] ?? "";
    if (word.startsWith("-")) i += values.includes(word) ? 1 : 0;
    else found.push(word);
  }
  return found;
}

/**
 * Whether a segment runs the command a rule names: the program, then its subcommands in order.
 * A one-word rule also matches a wrapper that was taken off, so `sudo` can be named.
 */
export function startsWithCommand(segment: Segment, ruleCommand: string): boolean {
  return commandFinder([segment])(ruleCommand) === 0;
}

/**
 * Where rule commands are first met in one command line: the index of the first part that
 * starts with the one asked for, or -1. The line is gone through once, however many are asked.
 */
export function commandFinder(segments: readonly Segment[]): (ruleCommand: string) => number {
  const byProgram = new Map<string, number[]>();
  const byWrapper = new Map<string, number>();
  segments.forEach((segment, index) => {
    const program = segment.words[0];
    if (program !== undefined) {
      const list = byProgram.get(program);
      if (list === undefined) byProgram.set(program, [index]);
      else list.push(index);
    }
    for (const wrapper of segment.wrappers) {
      if (!byWrapper.has(wrapper)) byWrapper.set(wrapper, index);
    }
  });
  const views: ({ given: readonly string[]; lower: ReadonlySet<string> } | undefined)[] = [];
  const viewOf = (index: number, segment: Segment) =>
    (views[index] ??= {
      given: operands(segment).map((w) => w.toLowerCase()),
      lower: new Set(segment.words.slice(1).map((w) => w.toLowerCase())),
    });
  const found = new Map<string, number>();
  const find = (ruleCommand: string): number => {
    const [program, ...rest] = ruleCommand.split(" ");
    if (program === undefined || program === "") return -1;
    // A rule that names only a wrapper is met wherever that wrapper was taken off.
    const wrapped = rest.length === 0 ? (byWrapper.get(program) ?? -1) : -1;
    const options = rest.filter((w) => w.startsWith("-"));
    const subcommands = rest.filter((w) => !w.startsWith("-"));
    const first = (byProgram.get(program) ?? []).find((index) => {
      const segment = segments[index];
      if (segment === undefined) return false;
      if (rest.length === 0) return true;
      const view = viewOf(index, segment);
      return (
        options.every((o) => view.lower.has(o)) && subcommands.every((w, i) => view.given[i] === w)
      );
    });
    if (first === undefined) return wrapped;
    return wrapped === -1 ? first : Math.min(first, wrapped);
  };
  return (ruleCommand) => {
    const key = ruleCommand.trim().toLowerCase().split(/\s+/).join(" ");
    let at = found.get(key);
    if (at === undefined) found.set(key, (at = find(key)));
    return at;
  };
}
