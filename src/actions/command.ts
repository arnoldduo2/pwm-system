/**
 * Reads a shell command line into the programs it would run. Pure text work: nothing is run,
 * expanded or looked up, and no store is opened.
 *
 * This is not a sandbox and not a shell. It splits on the operators outside quotes, follows the
 * wrappers it knows (`sudo`, `bash -c`, `powershell -Command`, `agentrun run` and the like) and
 * reads command substitutions, because those run. An alias, a script file, a variable or another
 * interpreter can hide an action from it. Where the program itself cannot be read the segment is
 * marked opaque rather than guessed.
 */

export type Shell = "bash" | "powershell";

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
  /** Part of the command was not read at all: too long, or wrapped too deep. */
  readonly unread?: boolean;
}

/** Only this much of a command is read. A longer one is treated as unread. */
export const MAX_COMMAND_CHARS = 20_000;
const MAX_WRAPPERS = 4;
/** How deep substitutions inside substitutions are followed. */
const MAX_NESTING = 8;

interface Word {
  readonly text: string;
  readonly quoted: boolean;
  /** Holds a command substitution. */
  readonly substituted: boolean;
}

interface Piece {
  words: Word[];
  start: number;
  end: number;
  input?: string;
}

interface Heredoc {
  readonly delimiter: string;
  readonly piece: Piece;
}

const UNREAD: Segment = { words: [], raw: "", opaque: true, wrappers: [], unread: true };

/** Split `src` from `from` into pieces, until `closer` or the end. Returns where it stopped. */
function lex(
  src: string,
  shell: Shell,
  from: number,
  closer: ")" | "`" | null,
  nesting: number,
  out: Piece[],
): number {
  let piece: Piece = { words: [], start: from, end: from };
  let word: string | null = null;
  let quoted = false;
  let substituted = false;
  let dropNext = false;
  let open = 0;
  const heredocs: Heredoc[] = [];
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
    else piece.words.push({ text: word, quoted, substituted });
    word = null;
    quoted = false;
    substituted = false;
  };
  const endPiece = (at: number, next: number): void => {
    endWord();
    dropNext = false;
    piece.end = at;
    if (piece.words.length > 0 || heredocs.some((h) => h.piece === piece)) out.push(piece);
    piece = { words: [], start: next, end: next };
  };
  /** `$(` or a backquote: what it holds runs, so it is read as commands of its own. */
  const substitution = (at: number, inner: ")" | "`", skip: number): number => {
    word = (word ?? "") + (inner === ")" ? "$()" : "``");
    substituted = true;
    return lex(src, shell, at + skip, inner, nesting + 1, out);
  };
  /** Read the bodies of the here-documents opened on the line that just ended. */
  const bodies = (at: number): number => {
    let pos = at;
    for (const doc of heredocs.splice(0)) {
      const lines: string[] = [];
      while (pos < src.length) {
        const newline = src.indexOf("\n", pos);
        const stop = newline === -1 ? src.length : newline;
        const line = src.slice(pos, stop);
        pos = stop + 1;
        if (line.trim() === doc.delimiter) break;
        lines.push(line);
      }
      doc.piece.input = lines.join("\n");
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
      add(src.slice(src.indexOf("\n", i) + 1, stop), true);
      i = close === -1 ? src.length : close + 3;
    } else if (c === "'") {
      let j = i + 1;
      add("", true);
      for (;;) {
        const close = src.indexOf("'", j);
        if (close === -1) {
          add(src.slice(j));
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
      const close = src.indexOf("}", i + 2);
      const stop = close === -1 ? src.length : close + 1;
      add(src.slice(i, stop));
      i = stop;
    } else if (c === "#" && building() === null) {
      const newline = src.indexOf("\n", i);
      i = newline === -1 ? src.length : newline;
    } else if (c === "<" || c === ">" || (c === "&" && n === ">")) {
      if (/^\d+$/.test(building() ?? "") && bare()) word = null;
      else endWord();
      if (shell === "bash" && c === "<" && n === "<" && src.charAt(i + 2) !== "<") {
        const found = /^<<-?[ \t]*(\\?)(["']?)([^\s"';&|<>()]+)\2/.exec(src.slice(i, i + 200));
        if (found === null) {
          i += 2;
        } else {
          heredocs.push({ delimiter: found[3] ?? "", piece });
          i += found[0].length;
        }
      } else if ((c === "<" || c === ">") && n === "(") {
        i += 1;
      } else {
        const operator = /^(?:<<<|>>|>&|<&|>\||&>>|&>|<|>)/.exec(src.slice(i, i + 3));
        i += operator?.[0].length ?? 1;
        dropNext = true;
      }
    } else if (
      c === "&" &&
      shell === "powershell" &&
      n !== "&" &&
      building() === null &&
      piece.words.length === 0
    ) {
      i += 1; // The call operator: what follows is the program.
    } else if (c === ";" || c === "&" || c === "|") {
      endPiece(i, i + 1);
      i += 1;
    } else if (c === "(") {
      endPiece(i, i + 1);
      open += 1;
      i += 1;
    } else if (c === ")") {
      endPiece(i, i + 1);
      if (open === 0 && closer === ")") return i + 1;
      open = Math.max(0, open - 1);
      i += 1;
    } else if (shell === "powershell" && (c === "{" || c === "}")) {
      endPiece(i, i + 1);
      i += 1;
    } else {
      add(c);
      i += 1;
    }
  }
  endPiece(src.length, src.length);
  bodies(src.length);
  return src.length;
}

const KEYWORDS = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{", "}"]);

/** The base name of a program, lower case, without a Windows program extension. */
export function programName(word: string): string {
  const base = word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1);
  return base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
}

/** Options of a wrapper that take the next word with them. */
const WRAPPER_VALUES: Readonly<Record<string, readonly string[]>> = {
  sudo: ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-r", "-t", "-U"],
  env: ["-u", "-C"],
  time: ["-o", "-f"],
  nohup: [],
  xargs: ["-n", "-I", "-P", "-L", "-s", "-d", "-E", "-a"],
};

function skipOptions(words: readonly Word[], program: string): Word[] {
  const values = WRAPPER_VALUES[program] ?? [];
  let i = 1;
  while (i < words.length) {
    const text = words[i]?.text ?? "";
    if (program === "env" && /^[A-Za-z_]\w*=/.test(text)) i += 1;
    else if (text === "--") {
      i += 1;
      break;
    } else if (text.startsWith("-")) i += values.includes(text) ? 2 : 1;
    else break;
  }
  return words.slice(i);
}

interface Context {
  readonly shell: Shell;
  readonly raw: string;
  readonly input: string | undefined;
  readonly wrappers: readonly string[];
}

function joined(words: readonly Word[]): string {
  return words.map((w) => w.text).join(" ");
}

/** Take the wrappers off one piece and say what it runs. */
function unwrap(given: readonly Word[], ctx: Context): Segment[] {
  let words = [...given];
  const wrappers = [...ctx.wrappers];
  const shell = ctx.shell;
  const emit = (program: string, opaque: boolean): Segment[] => [
    {
      words: [program, ...words.slice(1).map((w) => w.text)],
      raw: ctx.raw,
      opaque,
      wrappers,
      ...(ctx.input === undefined ? {} : { input: ctx.input }),
    },
  ];
  /** What a wrapper runs from a string is read as a command line of its own. */
  const script = (text: string, inner: Shell, wrapper: string): Segment[] =>
    read(text, inner, [...wrappers, wrapper]);

  for (;;) {
    const head = words[0];
    if (head === undefined) return [];
    if (shell === "bash" && !head.quoted && KEYWORDS.has(head.text)) {
      words = words.slice(1);
      continue;
    }
    if (shell === "bash" && /^[A-Za-z_]\w*\+?=/.test(head.text)) {
      words = words.slice(1);
      continue;
    }
    if (shell === "powershell" && head.text.startsWith("$") && !head.substituted) {
      const next = words[1];
      if (next !== undefined && (next.text === "=" || next.text === "+=")) {
        // `$x = "text"` stores a string; `$x = git push` runs a command.
        if (words[2]?.quoted === true) return [];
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
    if (head.substituted || head.text.startsWith("$") || head.text.includes("``")) {
      return emit(program, true);
    }
    if (wrappers.length >= MAX_WRAPPERS && isWrapper(program, words)) return [UNREAD];
    const args = words.slice(1);

    if (Object.hasOwn(WRAPPER_VALUES, program)) {
      const rest = skipOptions(words, program);
      if (rest.length === 0) return emit(program, false);
      wrappers.push(program);
      words = rest;
      continue;
    }
    if (program === "bash" || program === "sh" || program === "zsh" || program === "dash") {
      const at = args.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w.text));
      const text = at === -1 ? undefined : args[at + 1]?.text;
      if (text !== undefined) return script(text, "bash", program);
      if (ctx.input !== undefined) return script(ctx.input, "bash", program);
      return emit(program, false);
    }
    if (program === "powershell" || program === "pwsh") {
      let i = 0;
      while (i < args.length) {
        const option = (args[i]?.text ?? "").toLowerCase();
        if (/^-(e|ec|enc|enco|encod|encode|encoded|encodedcommand)$/.test(option)) {
          return emit(program, true);
        }
        if (/^-(f|fi|fil|file)$/.test(option)) return emit(program, false);
        if (/^-c(o(m(m(a(n(d)?)?)?)?)?)?$/.test(option)) {
          i += 1;
          break;
        }
        if (
          /^-(ep|ex|executionpolicy|w|windowstyle|v|version|inputformat|outputformat|wd|workingdirectory)$/.test(
            option,
          )
        ) {
          i += 2;
        } else if (option.startsWith("-")) {
          i += 1;
        } else break;
      }
      const rest = args.slice(i);
      if (rest.length > 0) return script(joined(rest), "powershell", program);
      if (ctx.input !== undefined) return script(ctx.input, "powershell", program);
      return emit(program, false);
    }
    if (program === "cmd") {
      const at = args.findIndex((w) => /^\/\/?[ck]$/i.test(w.text));
      if (at === -1) return emit(program, false);
      // cmd keeps backslashes and joins with `&`, as the PowerShell reading does.
      return script(joined(args.slice(at + 1)), "powershell", "cmd");
    }
    const agent = agentrunArgs(program, args);
    if (agent !== null && agent[0]?.text === "run") {
      let inner: Shell = shell;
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
      const rest = agent.slice(i);
      if (rest.length === 0) return emit(program, false);
      wrappers.push("agentrun");
      words = rest;
      continue;
    }
    return emit(program, false);
  }
}

/** The words after `agentrun`, however it was started; null when this is something else. */
function agentrunArgs(program: string, args: readonly Word[]): readonly Word[] | null {
  if (program === "agentrun") return args;
  if (!/^(python[\d.]*|py)$/.test(program)) return null;
  const at = args.findIndex((w) => programName(w.text) === "agentrun.py");
  return at === -1 ? null : args.slice(at + 1);
}

function isWrapper(program: string, words: readonly Word[]): boolean {
  if (/^(bash|sh|zsh|dash|powershell|pwsh|cmd|agentrun)$/.test(program)) return true;
  return Object.hasOwn(WRAPPER_VALUES, program) && skipOptions(words, program).length > 0;
}

function read(text: string, shell: Shell, wrappers: readonly string[]): Segment[] {
  const pieces: Piece[] = [];
  lex(text, shell, 0, null, 0, pieces);
  return pieces.flatMap((p) =>
    unwrap(p.words, {
      shell,
      raw: text.slice(p.start, p.end).trim(),
      input: p.input,
      wrappers,
    }),
  );
}

export function readCommand(command: string, shell: Shell): readonly Segment[] {
  const segments = read(command.slice(0, MAX_COMMAND_CHARS), shell, []);
  return command.length > MAX_COMMAND_CHARS ? [...segments, UNREAD] : segments;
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
  const rule = ruleCommand.trim().toLowerCase().split(/\s+/);
  const [program, ...rest] = rule;
  if (program === undefined || program === "") return false;
  if (rest.length === 0 && segment.wrappers.includes(program)) return true;
  if (segment.words[0] !== program) return false;
  const given = operands(segment).map((w) => w.toLowerCase());
  const lower = segment.words.slice(1).map((w) => w.toLowerCase());
  const options = rest.filter((w) => w.startsWith("-"));
  const subcommands = rest.filter((w) => !w.startsWith("-"));
  return options.every((o) => lower.includes(o)) && subcommands.every((w, i) => given[i] === w);
}
