/**
 * A small, safe arithmetic evaluator for the `calculate` tool. It parses its own grammar (no eval,
 * no Function): numbers, + - * / % ^, parentheses, unary minus, constants pi and e, and a fixed
 * set of functions. Anything else is a syntax error.
 */

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: (x, digits = 0) => Math.round(x * 10 ** digits) / 10 ** digits,
  floor: Math.floor,
  ceil: Math.ceil,
  min: Math.min,
  max: Math.max,
  log: Math.log10,
  ln: Math.log,
  exp: Math.exp,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
};
const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };

type Token = { kind: "num"; value: number } | { kind: "id"; value: string } | { kind: "op"; value: string };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const c = input[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(input.slice(i));
      if (!m) throw new Error(`Unexpected "${c}"`);
      tokens.push({ kind: "num", value: Number(m[0].replace(/_/g, "")) });
      i += m[0].length;
    } else if (/[a-z]/i.test(c)) {
      const m = /^[a-z]+/i.exec(input.slice(i))!;
      tokens.push({ kind: "id", value: m[0].toLowerCase() });
      i += m[0].length;
    } else if ("+-*/%^(),".includes(c)) {
      tokens.push({ kind: "op", value: c });
      i++;
    } else {
      throw new Error(`Unexpected "${c}"`);
    }
  }
  return tokens;
}

export function calculate(expression: string): number {
  if (expression.length > 500) throw new Error("Expression is too long");
  const tokens = tokenize(expression);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = (value?: string) => {
    const t = tokens[pos];
    if (!t || (value !== undefined && !(t.kind === "op" && t.value === value))) throw new Error(value ? `Expected "${value}"` : "Unexpected end");
    pos++;
    return t;
  };

  // expr := term (('+'|'-') term)* ; term := unary (('*'|'/'|'%') unary)*
  // unary := ('+'|'-') unary | power ; power := primary ('^' unary)?
  // So -3^2 = -(3^2) = -9 and 2^-1 = 0.5, as in standard notation.
  const expr = (): number => {
    let v = term();
    for (let t = peek(); t?.kind === "op" && (t.value === "+" || t.value === "-"); t = peek()) {
      pos++;
      v = t.value === "+" ? v + term() : v - term();
    }
    return v;
  };
  const term = (): number => {
    let v = unary();
    for (let t = peek(); t?.kind === "op" && "*/%".includes(t.value); t = peek()) {
      pos++;
      const r = unary();
      if ((t.value === "/" || t.value === "%") && r === 0) throw new Error("Division by zero");
      v = t.value === "*" ? v * r : t.value === "/" ? v / r : v % r;
    }
    return v;
  };
  const unary = (): number => {
    const t = peek();
    if (t?.kind === "op" && (t.value === "-" || t.value === "+")) {
      pos++;
      return t.value === "-" ? -unary() : unary();
    }
    return power();
  };
  const power = (): number => {
    const base = primary();
    const t = peek();
    if (t?.kind === "op" && t.value === "^") {
      pos++;
      return base ** unary();
    }
    return base;
  };
  const primary = (): number => {
    const t = take();
    if (t.kind === "num") return t.value;
    if (t.kind === "op" && t.value === "(") {
      const v = expr();
      take(")");
      return v;
    }
    if (t.kind === "id") {
      if (t.value in CONSTANTS) return CONSTANTS[t.value]!;
      const fn = FUNCTIONS[t.value];
      if (!fn) throw new Error(`Unknown name "${t.value}"`);
      take("(");
      const args = [expr()];
      while (peek()?.kind === "op" && peek()!.value === ",") {
        pos++;
        args.push(expr());
      }
      take(")");
      return fn(...args);
    }
    throw new Error(`Unexpected "${t.value}"`);
  };

  const result = expr();
  if (pos !== tokens.length) throw new Error(`Unexpected "${String(tokens[pos]?.value)}"`);
  if (!Number.isFinite(result)) throw new Error("The result is not a finite number");
  return result;
}
