import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
const skip = new Set(["node_modules", ".git", ".local", "dist", "coverage"]);
const failures: string[] = [],
  files: string[] = [];
const forbiddenPath =
  /(^|\/)(\.env(?:\..*)?|[^/]+\.(?:sqlite[^/]*|db|pdf|mp4|mov|pem|key)|raw|cleaned|ingest-input|snapshot-archive)(\/|$)/i;
function walk(root: string) {
  for (const name of readdirSync(root)) {
    if (skip.has(name)) continue;
    const file = join(root, name),
      stat = lstatSync(file),
      rel = relative(".", file);
    if (stat.isSymbolicLink()) {
      failures.push(`${rel}: 符号链接不能作为公开源码文件`);
      continue;
    }
    if (stat.isDirectory()) walk(file);
    else files.push(rel);
  }
}
walk(".");
let tracked: string[] = [];
try {
  tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    .split("\0")
    .filter(Boolean);
} catch {
  /* 工作副本可以位于 Git 仓库之外 */
}
for (const file of new Set([...files, ...tracked])) {
  if (
    file !== ".env.example" &&
    (forbiddenPath.test(file) || (tracked.includes(file) && file.split("/").some((p) => skip.has(p))))
  )
    failures.push(`${file}: 发现私人或本地运行文件`);
}
const patterns = [
  /(?:trends|ranges|reversals)-ch\d+/i,
  /\bS0[1-6]-[A-D]\b/,
  new RegExp("/" + "Users/[^/]+/"),
  /(?:sk|sk-proj)-[A-Za-z0-9_-]{16,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
for (const file of files) {
  if (
    !/\.(?:ts|tsx|js|json|md|yaml|yml|html|css)$/.test(file) &&
    !["LICENSE", ".env.example", ".gitignore", ".npmrc", ".node-version"].includes(file)
  )
    failures.push(`${file}: 文件类型尚未纳入公开审查范围`);
  if (file === "scripts/audit-public.ts") continue;
  const text = readFileSync(file, "utf8");
  if (patterns.some((p) => p.test(text))) failures.push(`${file}: 检测到敏感内容特征（不显示具体值）`);
  if (/(?:from\s*|import\s*\()['"][^'"\n]*(?:price-action-ai-agent|\.\.\/\.\.\/\.\.\/)/.test(text))
    failures.push(`${file}: 导入路径超出公开仓库`);
}
if (failures.length) {
  console.error([...new Set(failures)].join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `通过：已检查 ${files.length} 个公开文件，未检测到私人语料、本地运行文件、个人绝对路径或疑似凭据。发布前仍需人工核对。`,
  );
