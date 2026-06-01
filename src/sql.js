const IDENTIFIER_START = /[A-Za-z_]/;
const IDENTIFIER_PART = /[A-Za-z0-9_$]/;

export function splitSqlStatements(sql) {
  const statements = [];
  let current = "";
  let statementStart = 0;
  let i = 0;
  let mode = "normal";
  let dollarTag = null;

  const pushStatement = (end) => {
    const text = current.trim();
    if (text.length > 0) {
      statements.push({ text, start: statementStart, end });
    }
    current = "";
    statementStart = end + 1;
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (mode === "line-comment") {
      if (ch === "\n") {
        current += "\n";
        mode = "normal";
      }
      i += 1;
      continue;
    }

    if (mode === "block-comment") {
      if (ch === "*" && next === "/") {
        current += " ";
        mode = "normal";
        i += 2;
        continue;
      }
      current += ch === "\n" ? "\n" : " ";
      i += 1;
      continue;
    }

    if (mode === "single-quote") {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += next;
          i += 2;
          continue;
        }
        mode = "normal";
      }
      i += 1;
      continue;
    }

    if (mode === "double-quote") {
      current += ch;
      if (ch === "\"") {
        if (next === "\"") {
          current += next;
          i += 2;
          continue;
        }
        mode = "normal";
      }
      i += 1;
      continue;
    }

    if (mode === "dollar-quote") {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        mode = "normal";
        continue;
      }
      current += ch;
      i += 1;
      continue;
    }

    if (ch === "-" && next === "-") {
      current += " ";
      mode = "line-comment";
      i += 2;
      continue;
    }

    if (ch === "/" && next === "*") {
      current += " ";
      mode = "block-comment";
      i += 2;
      continue;
    }

    if (ch === "'") {
      current += ch;
      mode = "single-quote";
      i += 1;
      continue;
    }

    if (ch === "\"") {
      current += ch;
      mode = "double-quote";
      i += 1;
      continue;
    }

    const tag = readDollarTag(sql, i);
    if (tag) {
      current += tag;
      dollarTag = tag;
      mode = "dollar-quote";
      i += tag.length;
      continue;
    }

    if (ch === ";") {
      pushStatement(i);
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  pushStatement(sql.length);
  return statements;
}

export function tokenize(statement) {
  const tokens = [];
  let i = 0;

  while (i < statement.length) {
    const ch = statement[i];
    const next = statement[i + 1];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (ch === "-" && next === "-") {
      i += 2;
      while (i < statement.length && statement[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < statement.length && !(statement[i] === "*" && statement[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    if (ch === "\"") {
      const start = i;
      let value = "";
      i += 1;
      while (i < statement.length) {
        if (statement[i] === "\"") {
          if (statement[i + 1] === "\"") {
            value += "\"";
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        value += statement[i];
        i += 1;
      }
      tokens.push({ type: "identifier", value, raw: statement.slice(start, i), start, end: i });
      continue;
    }

    if (ch === "'") {
      const start = i;
      i += 1;
      while (i < statement.length) {
        if (statement[i] === "'") {
          if (statement[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      tokens.push({ type: "string", value: statement.slice(start, i), raw: statement.slice(start, i), start, end: i });
      continue;
    }

    const tag = readDollarTag(statement, i);
    if (tag) {
      const start = i;
      i += tag.length;
      while (i < statement.length && !statement.startsWith(tag, i)) {
        i += 1;
      }
      i = Math.min(statement.length, i + tag.length);
      tokens.push({ type: "string", value: statement.slice(start, i), raw: statement.slice(start, i), start, end: i });
      continue;
    }

    if (IDENTIFIER_START.test(ch)) {
      const start = i;
      i += 1;
      while (i < statement.length && IDENTIFIER_PART.test(statement[i])) {
        i += 1;
      }
      const raw = statement.slice(start, i);
      tokens.push({ type: "word", value: raw.toLowerCase(), raw, start, end: i });
      continue;
    }

    tokens.push({ type: "symbol", value: ch, raw: ch, start: i, end: i + 1 });
    i += 1;
  }

  return tokens;
}

export function parseQualifiedName(tokens, startIndex) {
  let index = startIndex;
  if (isWord(tokens[index], "only")) {
    index += 1;
  }

  const parts = [];
  const rawParts = [];

  while (index < tokens.length) {
    const token = tokens[index];
    if (!isIdentifierToken(token)) {
      break;
    }

    parts.push(identifierValue(token));
    rawParts.push(token.raw);
    index += 1;

    if (tokens[index]?.value !== ".") {
      break;
    }
    index += 1;
  }

  if (parts.length === 0) {
    return null;
  }

  const table = parts[parts.length - 1];
  const schema = parts.length > 1 ? parts[parts.length - 2] : "public";
  const display = schema === "public" ? table : `${schema}.${table}`;

  return {
    key: `${schema}.${table}`,
    schema,
    name: table,
    display,
    raw: rawParts.join("."),
    endIndex: index
  };
}

export function isWord(token, value) {
  return token?.type === "word" && token.value === value;
}

export function isIdentifierToken(token) {
  return token?.type === "word" || token?.type === "identifier";
}

export function identifierValue(token) {
  return token.type === "word" ? token.value : token.value;
}

function readDollarTag(input, index) {
  if (input[index] !== "$") return null;

  let cursor = index + 1;
  while (cursor < input.length && /[A-Za-z0-9_]/.test(input[cursor])) {
    cursor += 1;
  }

  if (input[cursor] !== "$") return null;
  return input.slice(index, cursor + 1);
}
