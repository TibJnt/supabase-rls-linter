import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatResults, lintSqlFiles } from "./linter.js";

const IGNORED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".next",
  ".turbo"
]);

export async function runCli(argv, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;

  if (argv.includes("--help") || argv.includes("-h")) {
    stdout.write(helpText());
    return 0;
  }

  if (argv.includes("--version") || argv.includes("-v")) {
    stdout.write(`${await packageVersion()}\n`);
    return 0;
  }

  const unknownFlag = argv.find((arg) => arg.startsWith("-"));
  if (unknownFlag) {
    stderr.write(`Unknown option: ${unknownFlag}\n\n${helpText()}`);
    return 2;
  }

  try {
    const targets = argv.length > 0 ? argv : [cwd];
    const sqlPaths = await findSqlFiles(targets, cwd);

    if (sqlPaths.length === 0) {
      stdout.write("Supabase RLS Linter\n\nNo SQL files found.\n");
      return 0;
    }

    const files = await Promise.all(sqlPaths.map(async (filePath) => ({
      path: path.relative(cwd, filePath) || filePath,
      content: await fs.readFile(filePath, "utf8")
    })));

    const result = lintSqlFiles(files);
    stdout.write(`${formatResults(result)}\n`);
    return result.warnings.length > 0 ? 1 : 0;
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
}

export async function findSqlFiles(targets, cwd = process.cwd()) {
  const found = new Set();

  for (const target of targets) {
    const resolved = path.resolve(cwd, target);
    const stat = await fs.stat(resolved);

    if (stat.isDirectory()) {
      for (const filePath of await walkSqlFiles(resolved)) {
        found.add(filePath);
      }
      continue;
    }

    if (stat.isFile() && resolved.toLowerCase().endsWith(".sql")) {
      found.add(resolved);
    }
  }

  return [...found].sort((a, b) => a.localeCompare(b));
}

async function walkSqlFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".") && entry.name !== ".sql") {
      continue;
    }

    if (entry.isDirectory()) {
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      files.push(...await walkSqlFiles(path.join(directory, entry.name)));
      continue;
    }

    if (entry.isFile() && entry.name.toLowerCase().endsWith(".sql")) {
      files.push(path.join(directory, entry.name));
    }
  }

  return files;
}

function helpText() {
  return `Supabase RLS Linter

Usage:
  supabase-rls-linter [path]

Examples:
  supabase-rls-linter
  supabase-rls-linter ./supabase/migrations

Options:
  -h, --help     Show help
  -v, --version  Show version
`;
}

async function packageVersion() {
  const packagePath = fileURLToPath(new URL("../package.json", import.meta.url));
  const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
  return packageJson.version;
}
