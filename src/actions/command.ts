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
  /** A word of it was written as `$'...'` or `$"..."`. */
  readonly made?: boolean;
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
  /** Where in the text the first quoted part begins: 0 for a word that opens with a quote. */
  readonly quoteAt?: number;
  /** Where in the text the last pair of quotes with nothing in it stands. */
  readonly emptyAt?: number;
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

/** What PowerShell also takes for a space, and for the dash before a parameter. */
const PS_SPACE = /[\v\f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
const PS_DASH = /[\u2013-\u2015]/;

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
  let quoteAt: number | undefined;
  let emptyAt: number | undefined;
  let dropNext = false;
  let open = 0;
  const heredocs: Heredoc[] = [];
  /** The depth a `((` was opened at, while it still looks like arithmetic. */
  let sums: number | null = arithmetic ? -1 : null;
  let summed: Piece[] = [];
  /** The bracket depth each open `case` of bash was started at. */
  const cases: number[] = [];
  /** Reading the patterns of a `case`, which are not commands. */
  let pattern = false;
  let patternDepth = 0;
  /** A `case ... in` has just been completed. */
  let entering = false;
  /** Where the next `}`, `$(` or backquote after a `${` is, remembered between them. */
  let special = -1;
  let i = from;

  /** The word being built. Asked through a call: closures change it. */
  const building = (): string | null => word;
  const bare = (): boolean => !quoted;
  const headed = (): boolean => entering;
  const add = (text: string, isQuoted = false): void => {
    if (isQuoted && !quoted) quoteAt = word?.length ?? 0;
    word = (word ?? "") + text;
    quoted ||= isQuoted;
  };
  const endWord = (): void => {
    if (word === null) return;
    const added = {
      text: word,
      quoted,
      substituted,
      ...(made ? { made } : {}),
      ...(quoteAt === undefined ? {} : { quoteAt }),
      ...(emptyAt === undefined ? {} : { emptyAt }),
    };
    const dropped = dropNext;
    if (dropNext) dropNext = false;
    else piece.words.push(added);
    word = null;
    quoted = false;
    substituted = false;
    made = false;
    quoteAt = undefined;
    emptyAt = undefined;
    if (shell === "bash" && !dropped) followCase(added);
  };
  /** Note where a `case` begins and ends. */
  const followCase = (last: Word): void => {
    if (last.quoted || (last.text !== "in" && last.text !== "esac")) return;
    // Keywords may stand before it, and only a few: no long line is gone through twice.
    const from = piece.words.findIndex((w) => w.quoted || !KEYWORDS.has(w.text));
    if (from === -1) return;
    const count = piece.words.length - from;
    if (last.text === "esac" && cases.length > 0 && count === 1) {
      cases.pop();
      pattern = false;
      piece.words = [];
    } else if (!pattern && last.text === "in" && count === 3) {
      const first = piece.words[from];
      entering = first?.text === "case" && !first.quoted;
    }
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
    if (src.charAt(j) === '"') emptyAt = word?.length ?? 0;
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
    if (headed()) {
      entering = false;
      if (piece.words.length > 0) endPiece(i, i);
      cases.push(open);
      pattern = true;
      patternDepth = 0;
    }
    if (closer === "`" && c === "`") {
      if (cases.length > 0) piece.broken = true;
      endPiece(i, i + 1);
      return i + 1;
    }
    // The word before may be the `esac` that ends the patterns.
    if (pattern && patternDepth === 0 && ")|;&<>".includes(c)) endWord();
    if (pattern && c === "(") {
      // The bracket that may open a pattern, or one inside it.
      if (building() !== null || piece.words.length > 0 || patternDepth > 0) {
        patternDepth += 1;
        add(c);
      }
      i += 1;
    } else if (pattern && c === ")") {
      if (patternDepth > 0) {
        patternDepth -= 1;
        add(c);
      } else {
        endWord();
        pattern = false;
        if (piece.broken === true) endPiece(i, i + 1);
        piece = { words: [], start: i + 1, end: i + 1 };
      }
      i += 1;
    } else if (pattern && c === "|") {
      if (patternDepth > 0) add(c);
      else endWord();
      i += 1;
    } else if (pattern && c === "\n") {
      endWord();
      i = bodies(i + 1);
    } else if (pattern && ";&<>".includes(c)) {
      // Not a pattern bash would take: read on as commands, and say it was not all understood.
      pattern = false;
      cases.length = 0;
      piece.broken = true;
    } else if (cases.at(-1) === open && c === ";" && (n === ";" || n === "&")) {
      endPiece(i, i + 1);
      pattern = true;
      patternDepth = 0;
      i += src.startsWith(";;&", i) ? 3 : 2;
    } else if (
      c === " " ||
      c === "\t" ||
      c === "\r" ||
      (shell === "powershell" && PS_SPACE.test(c))
    ) {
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
      if (open === 0 && closer === ")" && cases.length > 0) piece.broken = true;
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
      add(shell === "powershell" && PS_DASH.test(c) && building() === null ? "-" : c);
      i += 1;
    }
  }
  endWord();
  if (closer !== null || inCondition(piece) || cases.length > 0) piece.broken = true;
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
  ionice: ["-c", "-n", "-p", "-P", "-u", "--class", "--classdata", "--pid", "--pgid", "--uid"],
  coproc: [],
  builtin: [],
};

/** Names that mean something else outside a Unix shell, as `timeout` does on Windows. */
const UNIX_WRAPPERS = new Set([
  "timeout",
  "nice",
  "exec",
  "stdbuf",
  "command",
  "setsid",
  "ionice",
  "coproc",
  "builtin",
]);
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

/** One named variable and nothing else. `IFS` is what splits words, so it names no folder. */
const FOLDER_VARIABLE = /^\$(?:\{(?!IFS\})[A-Za-z_]\w*\}|(?!IFS$)[A-Za-z_]\w*)$/;

/** Only the folder is named by a variable: the program itself is written out. */
function folderOnly(head: Word): boolean {
  const slash = head.text.lastIndexOf("/");
  if (slash <= 0 || !/^[\w.+-]+$/.test(head.text.slice(slash + 1))) return false;
  // A variable must be a whole part of the folder: joined to other text it can spell a command
  // (`rm$IFS-rf$IFS/x`).
  const parts = head.text.slice(0, slash).split("/");
  const written = parts.filter((part) => !FOLDER_VARIABLE.test(part)).join("/");
  return !written.includes("$") && (head.quoted || !/[*?{}]/.test(written));
}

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
  if (text.includes("$") && folderOnly(head)) return false;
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
    ...(words.some((w) => w.made === true) ? { made: true } : {}),
    ...(unread ? { unread: true } : {}),
  });
  const emit = (program: string, opaque: boolean): Segment[] => [segment(program, opaque)];
  /** No more is followed: every way further in asks this first, so that reading always ends. */
  const deep = (): boolean => wrappers.length >= MAX_WRAPPERS;
  /** What a wrapper runs from a string is read as a command line of its own. */
  const script = (text: string, inner: Dialect, wrapper: string): Segment[] =>
    deep() ? [UNREAD] : read(text, inner, [...wrappers, wrapper]);
  /** The call operator, or a dot, was given: what follows is a program. */
  let called = ctx.called;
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
    // cmd takes `@` before a command only to keep it from being shown.
    if (dialect === "cmd" && head.text.startsWith("@")) {
      const text = head.text.replace(/^@+/, "");
      words = text === "" ? words.slice(1) : [{ ...head, text }, ...words.slice(1)];
      continue;
    }
    if (dialect === "powershell" && head.text.startsWith("$") && !head.substituted) {
      const next = words[1];
      if (next !== undefined && (next.text === "=" || next.text === "+=")) {
        // `$x = "text"` stores a string; `$x = git push` and `$x = & "git"` run a command.
        if (words[2]?.quoted === true && !called) return [];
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
    // Text that opens with a quote and is not called is a value; what runs inside it was read.
    const opens = head.quoteAt === 0 && head.substituted;
    if (dialect === "powershell" && opens && !called && wrappers.length === ctx.wrappers.length) {
      return [];
    }
    if (unknowable(head, { ...ctx, called })) return emit(program, true);
    const args = words.slice(1);
    if (dialect === "powershell" && !head.quoted) {
      if (head.text === "." && args.length > 0) {
        // A dot runs what follows in this session; a file a variable names cannot be read.
        if (args[0]?.text.startsWith("$") === true) return emit(program, true);
        called = true;
        words = args;
        continue;
      }
      if (/^(return|throw)$/i.test(head.text) && args.length > 0) {
        words = args;
        continue;
      }
    }
    if (dialect === "cmd") {
      const next = batch(program, args, ctx.bracket);
      if (next === "unread") return [segment(program, false, true)];
      if (next !== null) {
        if (next.length === 0) return emit(program, false);
        if (deep()) return [UNREAD];
        wrappers.push(program);
        words = next;
        continue;
      }
    }

    if (program === "env") {
      const split = splitString(words);
      if (split !== null) return script(split, "bash", "env");
    }
    const rest = wrapped(words, program, dialect);
    if (rest !== null) {
      if (deep()) return [UNREAD];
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
    if (dialect === "bash" && program === "trap") {
      const given = args.filter((w) => w.text !== "--");
      const [action] = given;
      // `-p` and `-l` only print; one word, or `-`, sets nothing to run.
      if (action === undefined || given.length < 2 || /^(-.*)?$/.test(action.text)) {
        return emit(program, false);
      }
      if (VARIABLE_ONLY.test(action.text)) return [segment(program, false, true)];
      return script(action.text, "bash", "trap");
    }
    if (dialect === "bash" && program === "su") {
      const option = /^(?:--(?:session-)?command(?:=(.*))?|-[A-Za-z]*?c(.*))$/s;
      const at = args.findIndex((w) => option.test(w.text));
      if (at === -1) return fed ? fedShell(program, "bash") : emit(program, false);
      const found = option.exec(args[at]?.text ?? "");
      const attached = found?.[1] ?? found?.[2] ?? "";
      const text = attached === "" ? (args[at + 1]?.text ?? "") : attached;
      if (VARIABLE_ONLY.test(text)) return [segment(program, false, true)];
      return script(text, "bash", "su");
    }
    if (dialect === "bash" && (program === "flock" || program === "chroot")) {
      const values = program === "flock" ? ["-w", "-E", "--timeout", "--conflict-exit-code"] : [];
      // First the lock file, or the new root; then what is run.
      const after = operandsAfter(args, values).slice(1);
      const first = after[0]?.text;
      if (first === "-c" || first === "--command") {
        return script(after[1]?.text ?? "", "bash", program);
      }
      if (after.length === 0) return fed ? fedShell(program, "bash") : emit(program, false);
      if (deep()) return [UNREAD];
      wrappers.push(program);
      words = after;
      continue;
    }
    if (dialect === "bash" && program === "watch") {
      const run = operandsAfter(args, ["-n", "-q", "--interval", "--equexit"]);
      if (run.length === 0) return emit(program, false);
      return script(joined(run), "bash", "watch");
    }
    if (dialect === "bash" && program === "parallel") {
      const values = ["-j", "-n", "-N", "-P", "-d", "-a", "--jobs", "--max-args", "--delimiter"];
      const run = operandsAfter(args, [...values, "--arg-file"]);
      const end = run.findIndex((w) => /^::::?\+?$/.test(w.text));
      const line = end === -1 ? run : run.slice(0, end);
      // Without a command, the commands themselves come from the arguments or the input.
      if (line.length === 0) return [segment(program, false, true)];
      return script(joined(line), "bash", "parallel");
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
      const runs = args.some((w) => FIND_RUNS.test(w.text));
      if (runs && deep()) return [segment(program, false), UNREAD];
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
      if (deep()) return [UNREAD];
      wrappers.push("agentrun");
      words = run;
      continue;
    }
    return emit(program, false);
  }
}

/** The words after the options of a program, some of which take the next word with them. */
function operandsAfter(args: readonly Word[], values: readonly string[]): Word[] {
  let i = 0;
  while (i < args.length) {
    const text = args[i]?.text ?? "";
    if (text === "--") return args.slice(i + 1);
    if (!text.startsWith("-")) break;
    i += values.includes(text) ? 2 : 1;
  }
  return args.slice(i);
}

/**
 * What the words of cmd that run another command lead to: the command, nothing (an empty list),
 * "unread" where they are not understood, or null when this is an ordinary program.
 */
function batch(program: string, args: readonly Word[], bracket: boolean): Word[] | "unread" | null {
  const lower = (i: number) => (args[i]?.text ?? "").toLowerCase();
  if (program === "call" || program === "else" || program === "do") return args.slice();
  if (program === "start") {
    let i = 0;
    let titled = false;
    for (; i < args.length; i += 1) {
      if (lower(i).startsWith("/")) i += /^\/(d|node|affinity|machine)$/.test(lower(i)) ? 1 : 0;
      else if (!titled && args[i]?.quoted === true) titled = true;
      else break;
    }
    return args.slice(i);
  }
  if (program === "if") {
    let i = 0;
    while (lower(i) === "/i" || lower(i) === "not") i += 1;
    const left = lower(i);
    const right = lower(i + 1);
    if (/^(exist|errorlevel|defined|cmdextversion)$/.test(left)) i += 2;
    else if (/.==./.test(left)) i += 1;
    // `"%x%"==""`: the other side is the empty quotes at the end of this word.
    else if (left.endsWith("==")) i += args[i]?.emptyAt === left.length ? 1 : 2;
    else if (right === "==" || /^(equ|neq|lss|leq|gtr|geq)$/.test(right)) i += 3;
    else if (right.startsWith("==")) i += 2;
    else return "unread";
    if (i < args.length) return args.slice(i);
    // What it runs may be inside the bracket that follows; with neither, it was not understood.
    return i === args.length && bracket ? [] : "unread";
  }
  if (program === "for") {
    const at = args.findIndex((w, i) => /^%%?\S$/.test(w.text) && lower(i + 1) === "in");
    // `for /f` can run its set as a command, which is not read.
    const runsSet = args.slice(0, Math.max(at, 0)).some((w) => w.text.toLowerCase() === "/f");
    return at === -1 || at + 2 !== args.length || !bracket || runsSet ? "unread" : [];
  }
  return null;
}

const FIND_RUNS = /^-(exec|execdir|ok|okdir)$/;

/** The commands `find` runs on what it finds. */
function executed(args: readonly Word[], ctx: Context): Segment[] {
  const found: Segment[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (!FIND_RUNS.test(args[i]?.text ?? "")) continue;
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
