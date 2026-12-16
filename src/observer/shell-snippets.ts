/**
 * The shell side of the observer (wave 4): the text of the block `brain observe install` shows the
 * owner and, after a typed yes, puts in a shell profile.
 *
 * What a line holds: shell, time, exit code, the program (file name without extension) and, only
 * if the program is one that has subcommands and the next word looks like one, that one word,
 * then the folder. Never arguments, paths
 * or values: a line whose first word is an assignment, `export`, `set` or `$env:...` is dropped
 * whole. A line is written only when the folder is inside a root in the roots file (a plain-text
 * copy of the allowlist, rewritten by every ingest), so a line outside the allowlist never reaches
 * disk. There is no call to node per prompt, and an error in the block never changes the prompt
 * or the exit code the owner sees.
 */

import { TUNING } from "../config/tuning.js";

export type ObserveShell = "powershell" | "bash";

export const BLOCK_START = "# >>> project-brain observe >>>";
export const BLOCK_END = "# <<< project-brain observe <<<";
/** The first field of every spool line. */
export const SPOOL_VERSION = "v1";

/**
 * The only programs that may keep a subcommand word (`git status`, `pnpm test`). Every other
 * program is kept by name alone, because the word after an unknown program is as likely to be a
 * name, a host or a secret as a subcommand. `node` and `python` are left out on purpose: their
 * next word is a script or a module, not a verb. The block and the ingest both enforce this.
 */
export const SUBCOMMAND_PROGRAMS: readonly string[] = [
  "git",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "docker",
  "cargo",
  "go",
  "dotnet",
  "pip",
  "pipx",
  "kubectl",
  "make",
  "gh",
  "composer",
  "terraform",
  "helm",
  "brew",
  "winget",
  "choco",
  "scoop",
  "apt",
];

/** Programs whose line is dropped whole: they set values, so the rest of the line is the value. */
export const DROPPED_PROGRAMS: readonly string[] = [
  "export",
  "set",
  "setx",
  "declare",
  "typeset",
  "local",
  "readonly",
  "unset",
  "alias",
  "set-variable",
  "new-variable",
  "sv",
  "nv",
  "setenv",
  "read-host",
  "get-credential",
  "convertto-securestring",
];

/** The program word must look like this; anything else drops the line. */
export const PROGRAM_PATTERN = /^[A-Za-z][A-Za-z0-9._+-]{0,31}$/;
/** The one subcommand word must look like this. */
export const SUBCOMMAND_PATTERN = /^[a-z][a-z0-9-]{0,24}$/;

function ascii(value: string, what: string): string {
  // A profile is read by the shell in the encoding it guesses; the block is plain ASCII so that
  // no encoding can alter it, which means a path with other characters cannot be put in it.
  if (!/^[\x20-\x7e]+$/.test(value)) {
    throw new Error(
      `The ${what} path has characters a shell profile cannot hold safely (only plain ASCII is accepted): ${JSON.stringify(value)}.`,
    );
  }
  return value;
}

const psQuote = (value: string): string => `'${value.replaceAll("'", "''")}'`;
const bashQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

const alternatives = (words: readonly string[]): string => words.join("|");

function powershell(spoolFile: string, rootsFile: string): string[] {
  const spool = psQuote(ascii(spoolFile, "spool"));
  const roots = psQuote(ascii(rootsFile, "roots"));
  const withSub = words(SUBCOMMAND_PROGRAMS).join(",");
  const dropped = words(DROPPED_PROGRAMS).join(",");
  return [
    BLOCK_START,
    "# Added by `brain observe install`. For folders on your allowlist only, it appends one line per",
    "# command to a spool file: shell, time, exit code, the program name, at most one subcommand",
    "# word and the folder. Never arguments, paths or values. `brain observe uninstall` removes it.",
    `$global:__pbObserve = @{ Spool = ${spool}; Roots = ${roots}; Last = -1; Prompt = $global:__pbObserve.Prompt }`,
    "$__pbOld = Get-Command prompt -CommandType Function -ErrorAction SilentlyContinue",
    "if (-not ($__pbOld -and $__pbOld.ScriptBlock.ToString().Contains('__pbObserve.Spool'))) {",
    "  $global:__pbObserve.Prompt = if ($__pbOld) { $__pbOld.ScriptBlock } else { $null }",
    "  function global:prompt {",
    "    # __pbObserve.Spool marks this function as the observer's own, so a second load adds nothing.",
    "    $__pbOk = $?",
    "    $__pbCode = $global:LASTEXITCODE",
    "    try {",
    "      $__s = $global:__pbObserve",
    "      $__h = Get-History -Count 1 -ErrorAction Stop",
    "      if ($__h -and $__h.Id -ne $__s.Last) {",
    "        $__s.Last = $__h.Id",
    "        $__loc = Get-Location",
    "        if ($__loc.Provider.Name -eq 'FileSystem' -and [IO.File]::Exists($__s.Roots)) {",
    "          $__dir = $__loc.ProviderPath",
    "          $__in = $false",
    "          foreach ($__r in [IO.File]::ReadAllLines($__s.Roots)) {",
    "            $__r = $__r.TrimEnd([char]92)",
    "            if ($__r -and ($__dir.Equals($__r, 'OrdinalIgnoreCase') -or $__dir.StartsWith($__r + [char]92, 'OrdinalIgnoreCase'))) { $__in = $true; break }",
    "          }",
    "          if ($__in -and $__dir.IndexOf([char]9) -lt 0 -and $__dir.IndexOf([char]10) -lt 0) {",
    "            $__w = $__h.CommandLine.Trim() -split '\\s+', 3",
    "            $__first = $__w[0]",
    "            if ($__first -match '^[A-Za-z.\\\\/][^=]*$') {",
    "              $__p = [IO.Path]::GetFileNameWithoutExtension($__first)",
    `              $__yes = @(${withSub})`,
    `              $__drop = @(${dropped})`,
    "              if ($__p -match '^[A-Za-z][A-Za-z0-9._+-]{0,31}$' -and ($__drop -notcontains $__p.ToLowerInvariant())) {",
    "                $__sub = ''",
    "                if ($__w.Count -gt 1 -and $__w[1] -cmatch '^[a-z][a-z0-9-]{0,24}$' -and ($__yes -contains $__p.ToLowerInvariant())) { $__sub = $__w[1] }",
    "                $__rc = 0",
    "                if (-not $__pbOk) {",
    "                  $__rc = 1",
    "                  $__app = Get-Command $__first -CommandType Application -ErrorAction Ignore | Select-Object -First 1",
    "                  if ($__app -and $__pbCode -is [int] -and $__pbCode -gt 0 -and $__pbCode -lt 256) { $__rc = $__pbCode }",
    "                }",
    "                $__fi = New-Object IO.FileInfo($__s.Spool)",
    `                if (-not ($__fi.Exists -and $__fi.Length -ge ${String(TUNING.shellSpoolMaxBytes)})) {`,
    "                $__t = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()",
    `                $__line = (@('${SPOOL_VERSION}', 'powershell', $__t, $__rc, $__p, $__sub, $__dir) -join [char]9) + [char]10`,
    "                $__dirName = [IO.Path]::GetDirectoryName($__s.Spool)",
    "                if (-not [IO.Directory]::Exists($__dirName)) { [void][IO.Directory]::CreateDirectory($__dirName) }",
    "                $__fs = [IO.File]::Open($__s.Spool, 'Append', 'Write', 'ReadWrite')",
    "                try { $__b = [Text.Encoding]::UTF8.GetBytes($__line); $__fs.Write($__b, 0, $__b.Length) } finally { $__fs.Dispose() }",
    "                }",
    "              }",
    "            }",
    "          }",
    "        }",
    "      }",
    "    } catch { }",
    "    if ($null -ne $__pbCode) { $global:LASTEXITCODE = $__pbCode }",
    "    if ($__pbOk) { $null = $true } else { Write-Error 'x' -ErrorAction Ignore }",
    "    if ($global:__pbObserve.Prompt) { & $global:__pbObserve.Prompt } else { 'PS ' + $executionContext.SessionState.Path.CurrentLocation + ('>' * ($nestedPromptLevel + 1)) + ' ' }",
    "  }",
    "}",
    BLOCK_END,
  ];
}

function words(list: readonly string[]): string[] {
  return list.map((w) => `'${w}'`);
}

function bash(spoolFile: string, rootsFile: string): string[] {
  // Forward slashes work for Git Bash, WSL and every other bash, and keep the folder cut simple.
  const spool = bashQuote(ascii(spoolFile, "spool").replaceAll(String.fromCharCode(92), "/"));
  const roots = bashQuote(ascii(rootsFile, "roots").replaceAll(String.fromCharCode(92), "/"));
  return [
    BLOCK_START,
    "# Added by `brain observe install`. For folders on your allowlist only, it appends one line per",
    "# command to a spool file: shell, time, exit code, the program name, at most one subcommand",
    "# word and the folder. Never arguments, paths or values. `brain observe uninstall` removes it.",
    'if [[ $- == *i* ]] && [ "${BASH_VERSINFO[0]:-0}" -ge 4 ] && [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" != *__pb_observe* ]]; then',
    `  __pb_spool=${spool}`,
    `  __pb_roots=${roots}`,
    '  __pb_hist=""',
    "  __pb_record() {",
    "    local l n first rest p sub dir r ok t",
    "    l=$(HISTTIMEFORMAT= builtin history 1) || return 0",
    '    l="${l#"${l%%[![:space:]]*}"}"',
    '    n="${l%%[[:space:]]*}"',
    '    [[ "$n" =~ ^[0-9]+$ ]] && [ "$n" != "$__pb_hist" ] || return 0',
    '    __pb_hist="$n"',
    '    [ -s "$__pb_roots" ] || return 0',
    '    dir="$PWD"',
    "    case \"$dir\" in *$'\\t'* | *$'\\n'*) return 0 ;; esac",
    "    ok=0",
    '    while IFS= read -r r || [ -n "$r" ]; do',
    '      r="${r%/}"',
    '      [ -n "$r" ] || continue',
    '      if [ "${dir,,}" = "${r,,}" ] || [[ "${dir,,}/" == "${r,,}/"* ]]; then ok=1; break; fi',
    '    done < "$__pb_roots"',
    '    [ "$ok" = 1 ] || return 0',
    '    l="${l#"$n"}"',
    '    l="${l#"${l%%[![:space:]]*}"}"',
    "    l=\"${l%%$'\\n'*}\"",
    '    first="${l%%[[:space:]]*}"',
    '    rest="${l#"$first"}"',
    '    rest="${rest#"${rest%%[![:space:]]*}"}"',
    '    sub="${rest%%[[:space:]]*}"',
    '    case "$first" in *=* | \\$* | \\"* | \\\'* | \\(* | \\{* | \\&* | -* | "") return 0 ;; esac',
    '    p="${first##*/}"',
    '    p="${p%.*}"',
    '    [[ "$p" =~ ^[A-Za-z][A-Za-z0-9._+-]{0,31}$ ]] || return 0',
    '    p="${p,,}"',
    `    case "$p" in ${alternatives(DROPPED_PROGRAMS)}) return 0 ;; esac`,
    '    [[ "$sub" =~ ^[a-z][a-z0-9-]{0,24}$ ]] || sub=""',
    `    case "$p" in ${alternatives(SUBCOMMAND_PROGRAMS)}) ;; *) sub="" ;; esac`,
    `    [ -f "$__pb_spool" ] && [ "$(wc -c < "$__pb_spool")" -ge ${String(TUNING.shellSpoolMaxBytes)} ] && return 0`,
    '    t="${EPOCHSECONDS:-$(date +%s)}"',
    `    printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' '${SPOOL_VERSION}' bash "$t" "$__pb_rc" "$p" "$sub" "$dir" >> "$__pb_spool"`,
    "  }",
    "  __pb_observe() {",
    "    local __pb_rc=$?",
    '    mkdir -p "${__pb_spool%/*}" 2>/dev/null',
    "    __pb_record 2>/dev/null || true",
    "    return $__pb_rc",
    "  }",
    '  case "$(declare -p PROMPT_COMMAND 2>/dev/null)" in',
    '    "declare -a"*) PROMPT_COMMAND=(__pb_observe "${PROMPT_COMMAND[@]}") ;;',
    '    *) PROMPT_COMMAND="__pb_observe${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;;',
    "  esac",
    "fi",
    BLOCK_END,
  ];
}

/**
 * The text of the block, between the markers `# >>> project-brain observe >>>` and
 * `# <<< project-brain observe <<<`, with `\n` line endings and no trailing newline.
 */
export function snippetFor(shell: ObserveShell, spoolFile: string, rootsFile: string): string {
  const lines =
    shell === "powershell" ? powershell(spoolFile, rootsFile) : bash(spoolFile, rootsFile);
  return lines.join("\n");
}
