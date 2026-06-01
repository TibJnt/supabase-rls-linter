import { isIdentifierToken, isWord, parseQualifiedName, splitSqlStatements, tokenize } from "./sql.js";

export const SENSITIVE_TABLE_NAMES = new Set([
  "users",
  "profiles",
  "orders",
  "payments",
  "messages",
  "private_notes",
  "subscriptions"
]);

const POLICY_COMMANDS = new Set(["all", "select", "insert", "update", "delete"]);
const ROLE_STOP_WORDS = new Set(["as", "for", "using", "with"]);

export function lintSqlFiles(files) {
  const tables = new Map();

  for (const file of files) {
    const statements = splitSqlStatements(file.content);
    for (const statement of statements) {
      const line = lineNumberAt(file.content, statement.start);
      collectStatement(tables, statement.text, file.path, line);
    }
  }

  const warnings = buildWarnings(tables);

  return {
    tables: [...tables.values()].sort((a, b) => a.display.localeCompare(b.display)),
    warnings
  };
}

export function formatResults(result) {
  const lines = ["Supabase RLS Linter", ""];
  const tableCount = result.tables.length;
  lines.push(`Found ${tableCount} ${tableCount === 1 ? "table" : "tables"}.`);
  lines.push("");

  if (tableCount === 0) {
    lines.push("No CREATE TABLE, ALTER TABLE RLS, or CREATE POLICY statements found.");
  }

  for (const table of result.tables) {
    const tableWarnings = result.warnings.filter((warning) => warning.tableKey === table.key);
    const hasError = tableWarnings.some((warning) => warning.severity === "error");
    const icon = hasError ? "❌" : tableWarnings.length > 0 ? "⚠️" : "✅";
    const rls = table.rlsEnabled ? "RLS enabled" : "RLS not enabled";
    const policyCount = table.policies.length;
    const policyText = `${policyCount} ${policyCount === 1 ? "policy" : "policies"} found`;

    lines.push(`${icon} ${table.display}: ${rls}, ${policyText}`);

    for (const warning of tableWarnings) {
      lines.push(`   - ${warning.message}`);
    }
  }

  lines.push("");
  const count = result.warnings.length;
  lines.push(`${count} ${count === 1 ? "warning" : "warnings"} found.`);
  return lines.join("\n");
}

function collectStatement(tables, statement, filePath, line) {
  const tokens = tokenize(statement);
  if (tokens.length === 0) return;

  const createdTable = parseCreateTable(tokens);
  if (createdTable) {
    const table = ensureTable(tables, createdTable, filePath);
    table.created = true;
    return;
  }

  const rlsTable = parseEnableRls(tokens);
  if (rlsTable) {
    const table = ensureTable(tables, rlsTable, filePath);
    table.rlsEnabled = true;
    return;
  }

  const policy = parseCreatePolicy(statement, tokens, filePath, line);
  if (policy) {
    const table = ensureTable(tables, policy.table, filePath);
    table.policies.push(policy);
  }
}

function ensureTable(tables, ref, filePath) {
  if (!tables.has(ref.key)) {
    tables.set(ref.key, {
      ...ref,
      created: false,
      rlsEnabled: false,
      policies: [],
      files: new Set()
    });
  }

  const table = tables.get(ref.key);
  table.files.add(filePath);
  return table;
}

function parseCreateTable(tokens) {
  if (!isWord(tokens[0], "create")) return null;

  const tableIndex = tokens.findIndex((token) => isWord(token, "table"));
  if (tableIndex === -1) return null;

  let index = tableIndex + 1;
  if (isWord(tokens[index], "if") && isWord(tokens[index + 1], "not") && isWord(tokens[index + 2], "exists")) {
    index += 3;
  }

  return parseQualifiedName(tokens, index);
}

function parseEnableRls(tokens) {
  if (!isWord(tokens[0], "alter") || !isWord(tokens[1], "table")) return null;

  let index = 2;
  if (isWord(tokens[index], "if") && isWord(tokens[index + 1], "exists")) {
    index += 2;
  }

  const table = parseQualifiedName(tokens, index);
  if (!table) return null;

  return hasKeywordSequence(tokens.slice(table.endIndex), ["enable", "row", "level", "security"]) ? table : null;
}

function parseCreatePolicy(statement, tokens, filePath, line) {
  if (!isWord(tokens[0], "create") || !isWord(tokens[1], "policy")) return null;

  const onIndex = tokens.findIndex((token, index) => index > 1 && isWord(token, "on"));
  if (onIndex === -1) return null;

  const policyNameTokens = tokens.slice(2, onIndex).filter(isIdentifierToken);
  const policyName = policyNameTokens.map((token) => token.raw).join(" ").trim() || "(unnamed policy)";
  const table = parseQualifiedName(tokens, onIndex + 1);
  if (!table) return null;

  const command = parsePolicyCommand(tokens, table.endIndex);
  const roles = parsePolicyRoles(tokens, table.endIndex);

  return {
    name: policyName,
    table,
    command,
    roles,
    using: extractUsingExpression(statement, tokens),
    withCheck: extractWithCheckExpression(statement, tokens),
    filePath,
    line
  };
}

function parsePolicyCommand(tokens, startIndex) {
  for (let index = startIndex; index < tokens.length; index += 1) {
    if (!isWord(tokens[index], "for")) continue;
    const command = tokens[index + 1]?.value;
    return POLICY_COMMANDS.has(command) ? command : "all";
  }

  return "all";
}

function parsePolicyRoles(tokens, startIndex) {
  const roles = [];

  for (let index = startIndex; index < tokens.length; index += 1) {
    if (!isWord(tokens[index], "to")) continue;

    for (let roleIndex = index + 1; roleIndex < tokens.length; roleIndex += 1) {
      const token = tokens[roleIndex];
      if (token.type === "word" && ROLE_STOP_WORDS.has(token.value)) break;
      if (isIdentifierToken(token)) roles.push(token.value.toLowerCase());
    }
    break;
  }

  return roles;
}

function extractUsingExpression(statement, tokens) {
  const usingIndex = tokens.findIndex((token) => isWord(token, "using"));
  if (usingIndex === -1) return null;
  return extractParenthesizedExpression(statement, tokens[usingIndex + 1]);
}

function extractWithCheckExpression(statement, tokens) {
  const withIndex = tokens.findIndex((token, index) => isWord(token, "with") && isWord(tokens[index + 1], "check"));
  if (withIndex === -1) return null;
  return extractParenthesizedExpression(statement, tokens[withIndex + 2]);
}

function extractParenthesizedExpression(statement, openToken) {
  if (openToken?.value !== "(") return null;

  let depth = 0;
  let index = openToken.start;
  let mode = "normal";

  while (index < statement.length) {
    const ch = statement[index];
    const next = statement[index + 1];

    if (mode === "single-quote") {
      if (ch === "'") {
        if (next === "'") {
          index += 2;
          continue;
        }
        mode = "normal";
      }
      index += 1;
      continue;
    }

    if (mode === "double-quote") {
      if (ch === "\"") {
        if (next === "\"") {
          index += 2;
          continue;
        }
        mode = "normal";
      }
      index += 1;
      continue;
    }

    if (ch === "'") {
      mode = "single-quote";
      index += 1;
      continue;
    }

    if (ch === "\"") {
      mode = "double-quote";
      index += 1;
      continue;
    }

    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return statement.slice(openToken.end, index).trim();
      }
    }

    index += 1;
  }

  return null;
}

function buildWarnings(tables) {
  const warnings = [];

  for (const table of tables.values()) {
    if (table.created && !table.rlsEnabled) {
      warnings.push(warning(table, "error", "rls-disabled", "RLS is not enabled"));
    }

    if (table.created && table.policies.length === 0) {
      warnings.push(warning(table, "error", "no-policies", "no policies found"));
    }

    for (const policy of table.policies) {
      addPolicyWarnings(warnings, table, policy);
    }
  }

  return warnings;
}

function addPolicyWarnings(warnings, table, policy) {
  const command = policy.command.toUpperCase();
  const policyLabel = `${command} policy ${policy.name}`;
  const expressions = [
    ["USING", policy.using],
    ["WITH CHECK", policy.withCheck]
  ].filter(([, expression]) => expression !== null);

  for (const [clause, expression] of expressions) {
    const alwaysTrue = isAlwaysTrueExpression(expression);
    if (alwaysTrue) {
      warnings.push(warning(table, "warning", "policy-uses-true", `${policyLabel} has ${clause} (true)`, policy));
      continue;
    }

    if (!containsAuthUid(expression)) {
      warnings.push(warning(table, "warning", "missing-auth-uid", `${policyLabel} ${clause} does not call auth.uid()`, policy));
    }
  }

  if ((policy.command === "insert" || policy.command === "update" || policy.command === "all") && !policy.withCheck) {
    warnings.push(warning(table, "warning", "missing-with-check", `${policyLabel} is missing WITH CHECK`, policy));
  }

  if (isSensitiveTable(table.name) && allowsPublicAccess(policy)) {
    warnings.push(warning(table, "warning", "public-sensitive-table", `${policyLabel} applies to PUBLIC/anon on sensitive table ${table.display}`, policy));
  }
}

function warning(table, severity, code, message, policy = null) {
  return {
    tableKey: table.key,
    table: table.display,
    severity,
    code,
    message,
    policy
  };
}

function isSensitiveTable(name) {
  return SENSITIVE_TABLE_NAMES.has(name.toLowerCase());
}

function allowsPublicAccess(policy) {
  return policy.roles.length === 0 || policy.roles.includes("public") || policy.roles.includes("anon");
}

function containsAuthUid(expression) {
  return /\bauth\s*\.\s*uid\s*\(/i.test(expression);
}

function isAlwaysTrueExpression(expression) {
  let normalized = expression.trim().replace(/\s+/g, " ").toLowerCase();
  let changed = true;

  while (changed) {
    changed = false;
    if (normalized.startsWith("(") && normalized.endsWith(")") && wrapsWholeExpression(normalized)) {
      normalized = normalized.slice(1, -1).trim();
      changed = true;
    }
  }

  return normalized === "true";
}

function wrapsWholeExpression(expression) {
  let depth = 0;
  for (let index = 0; index < expression.length; index += 1) {
    const ch = expression[index];
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (depth === 0 && index < expression.length - 1) return false;
  }
  return depth === 0;
}

function hasKeywordSequence(tokens, words) {
  let cursor = 0;
  for (const token of tokens) {
    if (isWord(token, words[cursor])) {
      cursor += 1;
      if (cursor === words.length) return true;
    }
  }
  return false;
}

function lineNumberAt(input, offset) {
  let line = 1;
  for (let index = 0; index < offset; index += 1) {
    if (input[index] === "\n") line += 1;
  }
  return line;
}
