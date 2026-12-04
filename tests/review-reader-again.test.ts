import { describe, expect, it } from "vitest";
import { readCommand, type Shell } from "../src/actions/command.js";
import { rankCommand } from "../src/actions/tiers.js";

// Findings of the second independent review of wave 3. The strings are only read, never run.

const TEMP = "C:\\Users\\me\\AppData\\Local\\Temp";
const FWD = TEMP.replaceAll("\\", "/");

const rank = (command: string, shell: Shell = "bash") =>
  rankCommand(readCommand(command, shell), { tempDir: TEMP, cwd: "D:\\work\\shop" });

type Row = readonly [string, Shell?];
const rows = (list: readonly Row[]) => list.map(([c, s]) => [c, s ?? "bash"] as const);
const ps = (...commands: string[]): Row[] => commands.map((c) => [c, "powershell"]);

function expectDelete(list: readonly Row[]) {
  it.each(rows(list))("asks about the delete in %j", (command, shell) => {
    const ranked = rank(command, shell);
    expect(ranked.tier).toBe(2);
    expect(ranked.dangers).toContain("delete");
  });
}

function expectAsked(list: readonly Row[]) {
  it.each(rows(list))("ranks %j as tier 2", (command, shell) => {
    expect(rank(command, shell).tier).toBe(2);
  });
}

function expectQuiet(list: readonly Row[]) {
  it.each(rows(list))("does not ask about %j", (command, shell) => {
    const ranked = rank(command, shell);
    expect(ranked.dangers).toEqual([]);
    expect(ranked.tier).toBeLessThan(2);
  });
}

describe("wrappers without end", () => {
  const starts = "start ".repeat(2500);
  it.each([
    [`Remove-Item -Recurse C:/x; ${starts}x`, "powershell"],
    [`git push --force; ${starts}x`, "powershell"],
    [`powershell -c "start start start start start start x"`, "bash"],
    [`powershell -c "${starts}x"`, "bash"],
    [`${"saps ".repeat(3000)}x`, "powershell"],
    [`${"find . -exec ".repeat(1500)}x`, "bash"],
    [`${"cmd /c ".repeat(2500)}x`, "powershell"],
    [`${"call ".repeat(3000)}x`, "powershell"],
    [`cmd /c "${"call ".repeat(3000)}x"`, "powershell"],
    [`cmd /c "${"if exist a ".repeat(1500)}x"`, "powershell"],
    [`${". ".repeat(9000)}x`, "powershell"],
    [`${"trap ".repeat(3000)}x EXIT`, "bash"],
    [`${"eval ".repeat(3000)}x`, "bash"],
    [`${"watch ".repeat(3000)}x`, "bash"],
    [`${"su -c ".repeat(3000)}x`, "bash"],
    [`${"flock f ".repeat(2000)}x`, "bash"],
    [`${"$(".repeat(3000)}x`, "powershell"],
    [`${"case a in a) ".repeat(1400)}x`, "bash"],
  ] as const)("reads %#, and never throws", (command, shell) => {
    expect(() => readCommand(command, shell)).not.toThrow();
  });

  it("keeps what came before, and calls the rest unread", () => {
    const first = rank(`Remove-Item -Recurse C:/x; ${starts}x`, "powershell");
    expect(first).toEqual({ tier: 2, dangers: ["delete"] });
    expect(rank(`${starts}x`, "powershell").tier).toBe(2);
    expect(rank(`powershell -c "start start start start start start x"`).tier).toBe(2);
    expect(rank(`${"find . -exec ".repeat(20)}ls`).tier).toBe(2);
  });
});

describe("quoted PowerShell text that nothing calls", () => {
  expectQuiet(
    ps(
      '"Exit: $($LASTEXITCODE)"',
      'git status; "exit=$($LASTEXITCODE)"',
      '"=== $(Get-Date -f o) ==="',
      '"Count: $($items.Count)"',
      '[Console]::WriteLine("a $($b)")',
      'Write-Output done\n"Count: $($items.Count)"',
      '$msg="Exit: $($LASTEXITCODE)"',
      '@"\nExit: $($LASTEXITCODE)\n"@',
    ),
  );
  expectDelete(ps('"gone: $(Remove-Item C:\\x)"', 'git status; "=$(rm -r C:\\x)="'));
  expectAsked(ps('& "$($tool)"', '& "x$(y)" -rf', '. "$(Get-Thing)"', "x$(y) -rf"));
});

describe("bash case patterns", () => {
  expectQuiet([
    ['case "$f" in *.ts|*.js) echo code;; esac'],
    ['case "$f" in\n  *.ts|*.js)\n    echo code\n    ;;\n  *.md) echo text ;;\nesac'],
    ['case $x in\n(a|b) ls ;;\n"$y") ls ;&\n*) ls\nesac\ngit status'],
    ['case "$f" in @(a|b)*) ls;; $HOME/*) ls;; esac'],
    ["for f in *; do case $f in *.ts) cat $f;; esac; done"],
    ['x=$(case "$f" in *.ts) echo a;; esac); echo "$x"'],
  ]);
  expectDelete([
    ["case $x in a) rm -rf build;; esac"],
    ["case $x in\n*.ts|*.js) ls;;\n*) rm -rf build\nesac"],
    ["case $x in a) ls;; esac; rm -rf build"],
    ["case $x in a) ls\nesac\nrm -rf build"],
    ["case $x in $(rm -rf build)) ls;; esac"],
    ["case $x in a|`rm -rf build`) ls;; esac"],
    ["case $x in a) case $y in b) ls;; esac;; *) rm -rf build;; esac"],
    ["echo case x in\nrm -rf build"],
  ]);
  expectAsked([["case $x in a) ls;;"], ["case $x in a; rm -rf build; esac"], ["case $x in *.ts"]]);
});

describe("a program in a folder named by a variable", () => {
  expectQuiet([
    ['"$HOME/.local/bin/ruff" check .'],
    ['"$VENV/bin/python" -m pytest'],
    ["${VENV}/bin/python -m pytest"],
    ['"$A/$B/tool" --help'],
  ]);
  expectDelete([['"$BIN/rm" -rf build']]);
  expectAsked([
    ["$PYTHON -m pytest"],
    ['"$VENV/bin/$tool" x'],
    ['"$(which x)/bin/python" -m pytest'],
    ['"${X:-rm -rf}/y" z'],
    ['"$VENV/bin/" x'],
    ['"$DIR/git" push'],
  ]);
});

describe("cmd idioms", () => {
  expectDelete(
    ps(
      'cmd /c "if exist build rmdir /s /q build"',
      'cmd //c "if exist build rmdir /s /q build"',
      'cmd /c "if not exist x del /q y"',
      'cmd /c "if /i not %A%==b del y"',
      'cmd /c "if errorlevel 1 del y"',
      'cmd /c "if defined X del y"',
      'cmd /c "if %n% EQU 1 del y"',
      'cmd /c "if exist x (del y) else (echo no)"',
      'cmd /c "if exist x (echo y) else del z"',
      'cmd /c "for %f in (*.log) do del %f"',
      'cmd /c "for /r %f in (*.log) do @del %f"',
      'cmd /c "call del y"',
      'cmd /c "@del y"',
      'cmd /c "start /b del y"',
      `cmd /c 'start "title" /min del y'`,
      'cmd /c "@if exist a call del a"',
    ),
  );
  expectDelete([["cmd //c 'if exist build rmdir /s /q build'"]]);
  expectAsked(
    ps(
      'cmd /c "if what is this"',
      'cmd /c "for something odd"',
      "cmd /c \"for /f %i in ('type x') do echo %i\"",
    ),
  );
  expectQuiet(
    ps(
      'cmd /c "if exist build echo yes"',
      'cmd /c "for %f in (a b) do echo %f"',
      'cmd /c "@echo off"',
    ),
  );
});

describe("more ways to run or to delete", () => {
  expectDelete([
    ["trap 'rm -rf build' EXIT"],
    ['trap -- "rm -rf build" INT TERM'],
    ["su -c 'rm -rf build'"],
    ["su - root -c 'rm -rf build'"],
    ["su root --command='rm -rf build'"],
    ["flock /tmp/l rm -rf build"],
    ["flock -w 5 /tmp/l -c 'rm -rf build'"],
    ["ionice -c3 rm -rf build"],
    ["ionice -c 3 -n 7 rm -rf build"],
    ["watch rm -rf build"],
    ["watch -n 1 'rm -rf build'"],
    ["coproc rm -rf build"],
    ["chroot /x rm -rf build"],
    ["parallel rm ::: a b"],
    [`parallel rm ${FWD}/a ::: /home`],
    ["parallel -j4 rm -rf ::: a"],
    ["builtin eval 'rm -rf build'"],
    ["truncate -s 0 app.log"],
    ["truncate -s0 app.log"],
    ["truncate --size=0 app.log"],
    ["gci C:\\x | ForEach-Object Delete", "powershell"],
    ["gci C:\\x | % Delete", "powershell"],
    ["gci C:\\x | foreach -MemberName Delete", "powershell"],
    [". Remove-Item C:\\x", "powershell"],
    ["return Remove-Item C:\\x", "powershell"],
    ["Remove-Item\u00a0C:\\x", "powershell"],
    ["Remove-Item\u00a0-Recurse\u2003C:\\x", "powershell"],
    [`Remove-Item ${TEMP}\\a\u00a0C:\\x`, "powershell"],
  ]);
  expectAsked([
    ["powershell \u2013enc ZQBjAGgAbwA=", "powershell"],
    ["pwsh \u2014EncodedCommand ZQBjAGgAbwA=", "powershell"],
    ["parallel ::: 'rm -rf a'"],
    ["ls | parallel"],
    ["echo x | su"],
    ['trap "$CLEANUP" EXIT'],
  ]);
  expectDelete([["powershell \u2013c Remove-Item C:\\x", "powershell"]]);
  expectQuiet([
    ["trap - EXIT"],
    ["trap -p"],
    ["watch -n 5 git status"],
    ["flock /tmp/l git status"],
    ["ionice -c3 ls"],
    ["truncate -s +1M disk.img"],
    ["gci | ForEach-Object Name", "powershell"],
    ["foreach ($f in $files) { $f.Name }", "powershell"],
    ["return $x", "powershell"],
    [". .\\profile.ps1", "powershell"],
    ["su - postgres"],
  ]);
});

describe("the exception for temporary files", () => {
  expectDelete([
    [`rm -rf $'${FWD}/a'`],
    [`rm -rf ${FWD}/a $'\\U0000002e'`],
    [`cp -a /home/me/link ${FWD}/l && rm -rf ${FWD}/l/x`],
    [`mv ~/Documents ${FWD}/x && rm -rf ${FWD}/x`],
    [`rsync -a /home/me/ ${FWD}/x; rm -rf ${FWD}/x`],
    [`tar -xf a.tar -C ${FWD}; rm -rf ${FWD}/x/y`],
    [
      `Move-Item C:\\Users\\me\\Documents ${TEMP}\\x; Remove-Item -Recurse ${TEMP}\\x`,
      "powershell",
    ],
    [`copy C:\\a ${TEMP}\\x; del ${TEMP}\\x`, "powershell"],
    [`ni ${TEMP}\\l -it j -Target C:\\x; ri ${TEMP}\\l\\y`, "powershell"],
    [`ni ${TEMP}\\l -ty:Junc -Value C:\\x; ri ${TEMP}\\l\\y`, "powershell"],
    [`New-Item ${TEMP}\\l -Target C:\\x -Item sym; ri ${TEMP}\\l\\y`, "powershell"],
    [`cmd /c "if exist ${TEMP}\\a del ${TEMP}\\a & del C:\\x"`, "powershell"],
  ]);
  expectQuiet([
    [`New-Item -ItemType File ${TEMP}\\f; Remove-Item ${TEMP}\\f`, "powershell"],
    [`ni ${TEMP}\\d -it:directory; ri ${TEMP}\\d`, "powershell"],
    [`cmd /c "if exist ${TEMP}\\a del ${TEMP}\\a"`, "powershell"],
    [`echo hi && rm -rf ${FWD}/a`],
  ]);
});

describe("cmd comparisons with an empty side", () => {
  expectDelete([
    ['cmd //c \'if not "%x%"=="" rmdir /s /q build\''],
    ['cmd //c \'if "%x%"=="" del y\''],
    ['cmd //c \'if ""=="" del y\''],
  ]);
  expectAsked([['cmd //c \'if "%x%"=="" git push --force\'']]);
  expectQuiet([['cmd //c \'if not "%x%"=="" echo set\'']]);
});

describe("a variable joined to other text is no folder", () => {
  expectAsked([
    ["rm$IFS-rf$IFS/home/docs"],
    ["rm${IFS}-rf${IFS}/home/docs"],
    ["rm$IFS-rf$IFS$HOME/docs"],
    ["git${IFS}push${IFS}-f${IFS}origin/main"],
    ["x$CMD/y"],
    ["$IFS/y"],
    ["$1/y"],
  ]);
  expectQuiet([['"$HOME/.local/bin/ruff" check .'], ["$A/${B}/bin/tool x"]]);
});
