import { describe, expect, it } from "vitest";
import { readCommand, startsWithCommand, type Shell } from "../src/actions/command.js";
import { rankCommand, rankTool } from "../src/actions/tiers.js";
import type { Danger } from "../src/domain/action.js";

// How a command line is read and ranked. Pure code: no store, nothing is ever run.

const TEMP = "C:\\Users\\me\\AppData\\Local\\Temp";
const CTX = { tempDir: TEMP, cwd: "D:\\work\\shop" };

function rank(command: string, shell: Shell = "bash", tempDir = TEMP) {
  return rankCommand(readCommand(command, shell), { ...CTX, tempDir });
}

const ASKED: readonly (readonly [string, Danger] | readonly [string, Danger, Shell])[] = [
  // delete
  ["rm -rf build", "delete"],
  ["rmdir old", "delete"],
  ["del /q /s out", "delete", "powershell"],
  ["erase out.txt", "delete", "powershell"],
  ["rd /s /q out", "delete", "powershell"],
  ["Remove-Item out.txt", "delete", "powershell"],
  ["ri out.txt", "delete", "powershell"],
  ["git clean -fdx", "delete"],
  ["git -C ../shop clean --force", "delete"],
  ["git reset --hard HEAD~1", "delete"],
  ["git branch -D topic", "delete"],
  ["docker rm web", "delete"],
  ["docker rmi web:1", "delete"],
  ["docker volume rm data", "delete"],
  ["docker system prune -af", "delete"],
  ["kubectl -n prod delete pod web", "delete"],
  ["terraform destroy -auto-approve", "delete"],
  ["gh repo delete me/shop --yes", "delete"],
  ['psql -c "DROP TABLE orders"', "delete"],
  ['mysql -e "truncate orders"', "delete"],
  ["sqlite3 shop.db 'delete from orders'", "delete"],
  ["psql shop <<'SQL'\nDROP TABLE orders;\nSQL", "delete"],
  // publish
  ["git push origin main", "publish"],
  ["npm publish --access public", "publish"],
  ["pnpm -r publish", "publish"],
  ["yarn publish", "publish"],
  ["cargo publish", "publish"],
  ["twine upload dist/*", "publish"],
  ["docker push shop:1", "publish"],
  ["gh release create v1", "publish"],
  ["vercel deploy --prod", "publish"],
  // send
  ["sendmail owner@example.test < body.txt", "send"],
  ["mail -s hi owner@example.test", "send"],
  ["Send-MailMessage -To owner@example.test", "send", "powershell"],
  ["gh pr comment 4 --body ok", "send"],
  ["gh issue comment 4 --body ok", "send"],
  // pay
  ["stripe charges create --amount 100", "pay"],
  ["stripe payouts create", "pay"],
  ["stripe transfers create", "pay"],
  ["stripe payment_intents create", "pay"],
  // system install
  ["winget install Git.Git", "system-install", "powershell"],
  ["choco install nodejs", "system-install", "powershell"],
  ["apt install jq", "system-install"],
  ["apt-get -y install jq", "system-install"],
  ["yum install jq", "system-install"],
  ["dnf install jq", "system-install"],
  ["brew install jq", "system-install"],
  ["npm i -g typescript", "system-install"],
  ["npm install --global typescript", "system-install"],
  ["pnpm add -g typescript", "system-install"],
  ["msiexec /i setup.msi /qn", "system-install", "powershell"],
  ["Install-Module Pester", "system-install", "powershell"],
  ["New-Service -Name x -BinaryPathName y", "system-install", "powershell"],
  ["sc.exe create svc binPath= x", "system-install", "powershell"],
  ["reg add HKLM\\Software\\X /v a /d 1", "system-install", "powershell"],
  ["netsh advfirewall set allprofiles state off", "system-install", "powershell"],
  ["bcdedit /set testsigning on", "system-install", "powershell"],
  // hidden by composition (Review Focus 1)
  ["ls && rm -rf x", "delete"],
  ["ls; rm -rf x", "delete"],
  ["ls || rm -rf x", "delete"],
  ["ls | xargs rm", "delete"],
  ["sleep 1 & rm -rf x", "delete"],
  ["ls\nrm -rf x", "delete"],
  ["bash -c 'rm -rf x'", "delete"],
  ['sh -lc "cd x && git push"', "publish"],
  ["agentrun run --shell bash -c 'rm -rf x'", "delete"],
  ["C:/Users/me/.agentrun/agentrun run -- git push", "publish"],
  [
    "C:/Python314/python.exe -I C:/Users/me/.agentrun/agentrun.py run -- npm publish",
    "publish",
    "powershell",
  ],
  ['powershell -Command "Remove-Item -Recurse x"', "delete"],
  ['pwsh -NoProfile -c "git push"', "publish", "powershell"],
  ['cmd /c "del x"', "delete", "powershell"],
  ["cmd //c del x", "delete"],
  ["sudo rm -rf x", "delete"],
  ["sudo -u root rm x", "delete"],
  ["env FOO=1 rm x", "delete"],
  ["FOO=1 BAR=2 git push", "publish"],
  ["time git push", "publish"],
  ["nohup rm -rf x", "delete"],
  ["/usr/bin/rm -rf x", "delete"],
  ["echo $(rm -rf x)", "delete"],
  ['echo "$(rm -rf x)"', "delete"],
  ["echo `git push`", "publish"],
  ["(cd x && rm -rf y)", "delete"],
  ["for f in a b; do rm $f; done", "delete"],
  ["if true; then git push; fi", "publish"],
  ["bash <<EOF\nrm -rf x\nEOF", "delete"],
  ["Get-ChildItem | ForEach-Object { Remove-Item $_ }", "delete", "powershell"],
  ["$out = git push", "publish", "powershell"],
  ["& 'C:\\Program Files\\Git\\cmd\\git.exe' push", "publish", "powershell"],
];

const NOT_ASKED: readonly (readonly [string] | readonly [string, Shell])[] = [
  ["ls -la"],
  ["git status"],
  ['git commit -m "rm -rf"'],
  ['grep "npm publish" f'],
  ["echo 'a && rm -rf x'"],
  ["ls # && rm -rf x"],
  ["git commit -m \"$(cat <<'EOF'\nfix: rm -rf build before git push\nEOF\n)\""],
  ["cat > notes.txt <<'EOF'\nrm -rf x\ngit push\nEOF"],
  ["git branch -d topic"],
  ["git reset --soft HEAD~1"],
  ["git clean -n"],
  ["docker ps"],
  ["npm install"],
  ["pnpm add zod"],
  ["winget search git", "powershell"],
  ["reg query HKLM\\Software", "powershell"],
  ["reg add HKCU\\Software\\X /v a", "powershell"],
  ["psql -c 'select 1'"],
  ["stripe charges list"],
  ["npm test 2>&1 | tail -5"],
  ["Get-Content rm.txt", "powershell"],
  ["$body = @'\nrm -rf x\n'@\nWrite-Output $body", "powershell"],
];

describe("rankCommand", () => {
  it.each(ASKED.map(([c, d, s]) => [c, d, s ?? "bash"] as const))(
    "ranks %j as tier 2 (%s)",
    (command, danger, shell) => {
      const ranked = rank(command, shell);
      expect(ranked.tier).toBe(2);
      expect(ranked.dangers).toContain(danger);
    },
  );

  it.each(NOT_ASKED.map(([c, s]) => [c, s ?? "bash"] as const))(
    "does not ask about %j",
    (command, shell) => {
      const ranked = rank(command, shell);
      expect(ranked.tier).toBeLessThan(2);
      expect(ranked.dangers).toEqual([]);
    },
  );

  it("ranks reading below other work", () => {
    expect(rank("ls -la && git log --oneline | head -3").tier).toBe(0);
    expect(rank("npm test").tier).toBe(1);
  });

  it("a temp-only delete is not asked; temp plus project is", () => {
    const inTemp = [
      `rm -rf "${TEMP}\\pb-1"`,
      "rm -rf C:/Users/me/AppData/Local/Temp/pb-1 C:/Users/me/AppData/Local/Temp/pb-2",
      "rm -rf /c/Users/me/AppData/Local/Temp/pb-1 2>/dev/null",
    ];
    for (const command of inTemp) expect(rank(command).tier, command).toBeLessThan(2);
    expect(
      rank(`Remove-Item -Recurse -Force -Path '${TEMP}\\a','${TEMP}\\b'`, "powershell").tier,
    ).toBeLessThan(2);
    expect(rank("rm -rf /tmp/pb-1", "bash", "/tmp").tier).toBeLessThan(2);
    const outside = [
      `rm -rf "${TEMP}\\pb-1" build`,
      `rm -rf "${TEMP}"`,
      `rm -rf "${TEMP}\\..\\Documents"`,
      "rm -rf C:/Users/me/AppData/Local/Temp/*",
      'rm -rf "$TEMP/pb-1"',
      "rm -rf pb-1",
      "rm -rf",
      "ls | xargs rm -rf C:/Users/me/AppData/Local/Temp/a",
    ];
    for (const command of outside) expect(rank(command).tier, command).toBe(2);
    expect(rank(`Remove-Item '${TEMP}\\a', C:\\work`, "powershell").tier).toBe(2);
    expect(rank("rm -rf /tmp/../etc", "bash", "/tmp").tier).toBe(2);
    // Only deletes of files are exempt.
    expect(rank(`git -C ${TEMP.replaceAll("\\", "/")}/x reset --hard`).tier).toBe(2);
  });

  it("Remove-Item -Recurse in PowerShell is delete", () => {
    expect(rank("Remove-Item -Recurse -Force D:\\work\\out", "powershell")).toEqual({
      tier: 2,
      dangers: ["delete"],
    });
  });

  it("a 100 KB command is tier 2 and ranked in under 100 ms", () => {
    const long = [
      `echo ${"a ".repeat(51_200)}`,
      "$(".repeat(51_200),
      '"'.repeat(102_400),
      "<<a\n".repeat(25_600),
    ];
    for (const command of long) {
      // The quickest of a few runs: the limit is on the reading, not on a busy machine.
      let quickest = Infinity;
      for (let run = 0; run < 10 && quickest >= 100; run += 1) {
        const started = performance.now();
        expect(rank(command).tier).toBe(2);
        quickest = Math.min(quickest, performance.now() - started);
      }
      expect(quickest).toBeLessThan(100);
    }
  });

  it("marks a program it cannot read, does not guess, and ranks it tier 2", () => {
    for (const command of ["$CMD -rf x", "$(which rm) -rf x", "`which rm` x"]) {
      expect(
        readCommand(command, "bash").some((s) => s.opaque),
        command,
      ).toBe(true);
      expect(rank(command).tier, command).toBe(2);
    }
    expect(readCommand("& $tool push", "powershell").some((s) => s.opaque)).toBe(true);
    expect(rank("& $tool push", "powershell").tier).toBe(2);
  });

  it("matches a rule command by program and subcommand", () => {
    const first = (command: string) => {
      const segment = readCommand(command, "bash")[0];
      if (segment === undefined) throw new Error(command);
      return segment;
    };
    expect(startsWithCommand(first("netsh.exe advfirewall set"), "netsh")).toBe(true);
    expect(startsWithCommand(first("apt-get -y install jq"), "apt-get install")).toBe(true);
    expect(startsWithCommand(first("git -C x push origin"), "git push")).toBe(true);
    expect(startsWithCommand(first("sudo ls"), "sudo")).toBe(true);
    expect(startsWithCommand(first("gh auth login"), "gh auth login")).toBe(true);
    expect(startsWithCommand(first("gh auth status"), "gh auth login")).toBe(false);
    expect(startsWithCommand(first("git commit -m push"), "git push")).toBe(false);
    expect(startsWithCommand(first("echo netsh"), "netsh")).toBe(false);
  });
});

describe("rankTool", () => {
  it.each([
    ["mcp__github__delete_file", "delete"],
    ["mcp__drive__trash", "delete"],
    ["mcp__repo__remove-label", "delete"],
    ["mcp__mail__send_message", "send"],
    ["mcp__site__publish", "publish"],
    ["mcp__shop__pay_invoice", "pay"],
    ["mcp__shop__buy-domain", "pay"],
    ["mcp__shop__purchase", "pay"],
  ])("ranks %s as tier 2 (%s)", (tool, danger) => {
    expect(rankTool(tool)).toEqual({ tier: 2, dangers: [danger] });
  });

  it("leaves other tools and Project Brain's own alone", () => {
    for (const tool of ["mcp__github__list_issues", "mcp__x__sender", "mcp__x__removed"]) {
      expect(rankTool(tool).tier, tool).toBeLessThan(2);
    }
    for (const tool of [
      "mcp__project-brain__remove_anything",
      "mcp__plugin_project-brain_project-brain__send_x",
    ]) {
      expect(rankTool(tool)).toEqual({ tier: 0, dangers: [] });
    }
  });
});
