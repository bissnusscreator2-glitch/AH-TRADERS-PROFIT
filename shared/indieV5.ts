import type {
  CodeDiagnosticItem,
  IndicatorParamSchemaItem,
  IndicatorStyleConfig,
} from '../src/types/admin.ts';

export type IndieDiagnosticCategory =
  | 'VERSION'
  | 'SYNTAX'
  | 'UNSUPPORTED_PINE'
  | 'SECURITY'
  | 'METADATA'
  | 'TYPE'
  | 'SYMBOL';

export interface IndiePlotSpec {
  id: string;
  title: string;
  seriesType: 'line' | 'histogram';
  color: string;
  lineWidth: 1 | 2 | 3;
  lineStyle: 'solid' | 'dashed' | 'dotted';
  opacity: number;
  visible: boolean;
}

export interface IndieHLineSpec {
  price: number;
  title: string;
  color: string;
  lineStyle: 'solid' | 'dashed' | 'dotted';
}

export interface IndieIndicatorMetadata {
  name: string;
  description: string;
  placement: 'OVERLAY' | 'PANE';
  overlayMainPane: boolean;
  paramsSchema: IndicatorParamSchemaItem[];
  defaultParams: Record<string, number | boolean | string>;
  defaultStyle: IndicatorStyleConfig;
  plots: IndiePlotSpec[];
  hlines: IndieHLineSpec[];
  paramOrder: string[];
}

export interface IndieDiagnostic extends CodeDiagnosticItem {
  category: IndieDiagnosticCategory;
  suggestion?: string;
}

export interface IndieCompileResult {
  ok: boolean;
  language: 'INDIE_V5';
  metadata: IndieIndicatorMetadata;
  compiledJs: string;
  compiledUiJs: string;
  diagnostics: IndieDiagnostic[];
  securityIssues: string[];
}

const DEFAULT_PLOT_PALETTE = ['#D4AF37', '#F5D76E', '#00D68F', '#3B82F6', '#EC4899', '#A855F7'];

const INDIE_NAMED_COLORS: Record<string, string> = {
  'color.GOLD': '#D4AF37',
  'color.YELLOW': '#F5D76E',
  'color.RED': '#FF4D5A',
  'color.GREEN': '#00D68F',
  'color.LIME': '#22C55E',
  'color.BLUE': '#3B82F6',
  'color.AQUA': '#22D3EE',
  'color.CYAN': '#22D3EE',
  'color.PURPLE': '#A855F7',
  'color.FUCHSIA': '#EC4899',
  'color.PINK': '#EC4899',
  'color.ORANGE': '#F97316',
  'color.WHITE': '#F5F5F5',
  'color.GRAY': '#9CA3AF',
  'color.GREY': '#9CA3AF',
  'color.SILVER': '#D1D5DB',
  'color.BLACK': '#111827',
  'color.NAVY': '#1D4ED8',
  'color.TEAL': '#14B8A6',
  'color.MAROON': '#991B1B',
  'color.OLIVE': '#84CC16',
};

const FORBIDDEN_INDIE_IMPORTS = new Set([
  'os',
  'sys',
  'subprocess',
  'shutil',
  'socket',
  'http',
  'urllib',
  'requests',
  'pathlib',
  'io',
  'ctypes',
  'importlib',
  'builtins',
  'pickle',
  'json',
  'fs',
  'child_process',
  'net',
  'vm',
]);

const FORBIDDEN_INDIE_IDENTIFIERS = new Set([
  'eval',
  'exec',
  '__import__',
  'compile',
  'globals',
  'locals',
  'vars',
  'getattr',
  'setattr',
  'delattr',
  'window',
  'document',
  'globalThis',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'process',
  'require',
  'module',
  'Function',
  '__proto__',
  'constructor',
  'prototype',
]);

const PINE_UNSUPPORTED_RULES: Array<{ pattern: RegExp; feature: string; suggestion: string }> = [
  {
    pattern: /^\s*\/\/@version\s*=/,
    feature: 'Pine Script //@version header',
    suggestion: "Replace with '# indie:lang_version = 5' at the top of the script.",
  },
  {
    pattern: /\bbox\.new\s*\(/,
    feature: 'Pine box.new()',
    suggestion: 'Indie v5 uses @plot.line, @plot.histogram, or @plot.hline decorators with numeric bar outputs.',
  },
  {
    pattern: /\blabel\.new\s*\(/,
    feature: 'Pine label.new()',
    suggestion: 'Use @plot decorators and plot titles in Indie v5 instead of label.new().',
  },
  {
    pattern: /\balertcondition\s*\(/,
    feature: 'Pine alertcondition()',
    suggestion: 'Remove alertcondition(); AH TRADING alerts are managed from chart price/signal rules.',
  },
  {
    pattern: /\balert\s*\(/,
    feature: 'Pine alert()',
    suggestion: 'Remove alert(); Indie v5 scripts return indicator series values cleanly.',
  },
  {
    pattern: /\brequest\.security\s*\(/,
    feature: 'Pine request.security()',
    suggestion: 'Multi-symbol request.security() is not supported in single-timeframe Indie v5 execution.',
  },
  {
    pattern: /\bstrategy\.(entry|exit|close|order)\s*\(/,
    feature: 'Pine strategy.*',
    suggestion: 'Strategy order calls are unsupported inside indicator scripts; compute indicator lines instead.',
  },
  {
    pattern: /^\s*(?:indicator|study)\s*\(/,
    feature: 'Pine indicator()/study()',
    suggestion: 'Use the Indie v5 @indicator("Title", overlay_main_pane=True) decorator above def Main(self).',
  },
  {
    pattern: /\bta\.(sma|ema|rsi|atr|wma|vwma|hma|stdev|highest|lowest|crossover|crossunder|macd|bb)\s*\(/,
    feature: 'Pine ta.* namespace',
    suggestion: 'Use Indie v5 algorithms: Sma.new(self.close, n), Ema.new(...), Rsi.new(...), Atr.new(...), CrossOver(...).',
  },
];

const KNOWN_CALLABLES = new Set([
  'Sma.new',
  'Ema.new',
  'Wma.new',
  'Vwma.new',
  'Hma.new',
  'Rsi.new',
  'Atr.new',
  'Stdev.new',
  'StdDev.new',
  'Highest.new',
  'Lowest.new',
  'Sum.new',
  'Roc.new',
  'Change.new',
  'Bb.new',
  'BollingerBands.new',
  'Macd.new',
  'MutSeriesF.new',
  'MutSeries.new',
  'SeriesF.new',
  'CrossOver',
  'CrossUnder',
  'crossover',
  'crossunder',
  'Nz',
  'nz',
  'NanToZero',
  'FixNan',
  'Na',
  'na',
  'Shift',
  'math.abs',
  'math.fabs',
  'math.max',
  'math.min',
  'math.round',
  'math.floor',
  'math.ceil',
  'math.sqrt',
  'math.pow',
  'math.log',
  'math.exp',
  'math.sin',
  'math.cos',
  'math.atan2',
  'abs',
  'min',
  'max',
  'round',
  'floor',
  'ceil',
  'sqrt',
  'pow',
  'int',
  'float',
  'bool',
  'str',
  'len',
  'range',
  'plot.Line',
  'plot.Histogram',
  'plot.Marker',
]);

const BUILTIN_ENV_IDENTS = new Set([
  'self',
  'ctx',
  'True',
  'False',
  'None',
  'nan',
  'NaN',
  'math',
  'color',
  'plot',
  'source',
  'param',
  'indicator',
  'Sma',
  'Ema',
  'Wma',
  'Vwma',
  'Hma',
  'Rsi',
  'Atr',
  'Stdev',
  'StdDev',
  'Highest',
  'Lowest',
  'Sum',
  'Roc',
  'Change',
  'Bb',
  'BollingerBands',
  'Macd',
  'MutSeriesF',
  'MutSeries',
  'SeriesF',
  'CrossOver',
  'CrossUnder',
  'crossover',
  'crossunder',
  'Nz',
  'nz',
  'NanToZero',
  'FixNan',
  'Na',
  'na',
  'Shift',
  'abs',
  'min',
  'max',
  'round',
  'floor',
  'ceil',
  'sqrt',
  'pow',
  'int',
  'float',
  'bool',
  'str',
  'len',
  'range',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'time',
  'hl2',
  'hlc3',
  'ohlc4',
  'bar_index',
  'and',
  'or',
  'not',
  'in',
  'if',
  'elif',
  'else',
  'for',
  'return',
  'def',
  'class',
  'pass',
]);

export function looksLikeIndieScript(source: string): boolean {
  const s = (source || '').trimStart();
  return /^#\s*indie\s*:\s*lang_version/im.test(s) || /@indicator\s*\(/m.test(s) || /def\s+Main\s*\(/m.test(s);
}

function stripCommentPreservingStrings(line: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (!quote) quote = ch;
      else if (quote === ch) quote = null;
      continue;
    }
    if (ch === '#' && !quote) {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitTopLevelArgs(raw: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote) {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (!quote) quote = ch;
      else if (quote === ch) quote = null;
      cur += ch;
      continue;
    }
    if (!quote) {
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '[') depthBracket++;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      else if (ch === '{') depthBrace++;
      else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
      else if (ch === ',' && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function splitKeyValue(arg: string): { key?: string; value: string } {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < arg.length; i++) {
    const ch = arg[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (!quote) quote = ch;
      else if (quote === ch) quote = null;
      continue;
    }
    if (!quote) {
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
      else if (ch === '=' && depth === 0 && arg[i + 1] !== '=' && arg[i - 1] !== '!' && arg[i - 1] !== '<' && arg[i - 1] !== '>') {
        return {
          key: arg.slice(0, i).trim(),
          value: arg.slice(i + 1).trim(),
        };
      }
    }
  }
  return { value: arg.trim() };
}

function unquoteString(raw: string): string | null {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\(['"\\])/g, '$1');
  }
  return null;
}

function resolveIndieColor(raw: string, fallback = '#D4AF37'): string {
  const s = raw.trim();
  const unq = unquoteString(s);
  if (unq) {
    if (/^#[0-9a-fA-F]{3,8}$/.test(unq)) return unq;
    const mapped = INDIE_NAMED_COLORS[`color.${unq.toUpperCase()}`];
    if (mapped) return mapped;
  }
  if (INDIE_NAMED_COLORS[s]) return INDIE_NAMED_COLORS[s];
  const colorCallMatch = s.match(/^color\.rgba?\(\s*([^)]+)\)$/i);
  if (colorCallMatch) {
    const parts = colorCallMatch[1].split(',').map((x) => Number(x.trim()));
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
      const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
      return `#${toHex(parts[0])}${toHex(parts[1])}${toHex(parts[2])}`.toUpperCase();
    }
  }
  return fallback;
}

function parseBoolLiteral(raw: string): boolean | null {
  const s = raw.trim().toLowerCase();
  if (s === 'true') return true;
  if (s === 'false') return false;
  return null;
}

function parseNumberLiteral(raw: string): number | null {
  const s = raw.trim();
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function makeDefaultStyle(primaryColor: string, secondaryColor?: string): IndicatorStyleConfig {
  return {
    color: primaryColor || '#D4AF37',
    secondaryColor: secondaryColor || '#F5D76E',
    lineThickness: 2,
    lineStyle: 'solid',
    opacity: 1,
    backgroundColor: primaryColor || '#D4AF37',
    backgroundOpacity: 0.14,
    showLabels: true,
    labelText: '',
    visible: true,
  };
}

function makeDiagnostic(
  severity: 'error' | 'warning',
  category: IndieDiagnosticCategory,
  line: number,
  column: number,
  message: string,
  suggestion?: string
): IndieDiagnostic {
  return {
    source: 'indie',
    file: 'custom_indicator.indie',
    severity,
    category,
    line,
    column,
    message: `[Indie v5 · ${category}] ${message}`,
    code: `INDIE_${category}`,
    suggestion,
  };
}

function checkDelimitersAndStrings(lines: string[]): IndieDiagnostic[] {
  const diags: IndieDiagnostic[] = [];
  const stack: Array<{ ch: string; line: number; col: number }> = [];
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closeToOpen: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const raw = lines[idx];
    let quote: '"' | "'" | null = null;
    let escaped = false;

    for (let c = 0; c < raw.length; c++) {
      const ch = raw[c];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && quote) {
        escaped = true;
        continue;
      }
      if (ch === '"' || ch === "'") {
        if (!quote) quote = ch;
        else if (quote === ch) quote = null;
        continue;
      }
      if (ch === '#' && !quote) break;
      if (quote) continue;

      if (pairs[ch]) {
        stack.push({ ch, line: lineNo, col: c + 1 });
      } else if (closeToOpen[ch]) {
        const expectedOpen = closeToOpen[ch];
        const top = stack.pop();
        if (!top || top.ch !== expectedOpen) {
          diags.push(
            makeDiagnostic(
              'error',
              'SYNTAX',
              lineNo,
              c + 1,
              `Unexpected closing '${ch}'${top ? ` (expected matching '${pairs[top.ch]}' from line ${top.line})` : ''}.`,
              'Check parentheses and bracket balance.'
            )
          );
          return diags;
        }
      }
    }

    if (quote) {
      diags.push(
        makeDiagnostic(
          'error',
          'SYNTAX',
          lineNo,
          raw.indexOf(quote) + 1 || 1,
          `Unterminated string literal (${quote}).`,
          'Close the string literal before the end of the line.'
        )
      );
      return diags;
    }
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    diags.push(
      makeDiagnostic(
        'error',
        'SYNTAX',
        unclosed.line,
        unclosed.col,
        `Unclosed '${unclosed.ch}' delimiter (possible truncated script).`,
        `Add matching '${pairs[unclosed.ch]}' before compilation.`
      )
    );
  }
  return diags;
}

interface ParsedStmtBlock {
  indent: number;
  line: number;
  text: string;
}

function collectLogicalStatements(lines: string[]): ParsedStmtBlock[] {
  const out: ParsedStmtBlock[] = [];
  let idx = 0;
  while (idx < lines.length) {
    const raw = stripCommentPreservingStrings(lines[idx]);
    const trimmed = raw.trim();
    if (!trimmed) {
      idx++;
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    let combined = trimmed;
    const startLine = idx + 1;
    let paren = 0;
    let bracket = 0;
    let brace = 0;

    const countBalance = (chunk: string) => {
      let quote: '"' | "'" | null = null;
      let escaped = false;
      for (let i = 0; i < chunk.length; i++) {
        const ch = chunk[i];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\' && quote) {
          escaped = true;
          continue;
        }
        if (ch === '"' || ch === "'") {
          if (!quote) quote = ch;
          else if (quote === ch) quote = null;
          continue;
        }
        if (!quote) {
          if (ch === '(') paren++;
          else if (ch === ')') paren--;
          else if (ch === '[') bracket++;
          else if (ch === ']') bracket--;
          else if (ch === '{') brace++;
          else if (ch === '}') brace--;
        }
      }
    };

    countBalance(combined);
    while ((paren > 0 || bracket > 0 || brace > 0) && idx + 1 < lines.length) {
      idx++;
      const nextRaw = stripCommentPreservingStrings(lines[idx]).trim();
      if (nextRaw) {
        combined += ' ' + nextRaw;
        countBalance(nextRaw);
      }
    }

    out.push({ indent, line: startLine, text: combined });
    idx++;
  }
  return out;
}

function splitOuterTupleOrArgs(expr: string): string[] {
  const trimmed = expr.trim();
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    // Check if outer parens match each other cleanly
    let depth = 0;
    let quote: '"' | "'" | null = null;
    let escaped = false;
    let outerWrapsAll = true;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && quote) {
        escaped = true;
        continue;
      }
      if (ch === '"' || ch === "'") {
        if (!quote) quote = ch;
        else if (quote === ch) quote = null;
        continue;
      }
      if (!quote) {
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0 && i < trimmed.length - 1) {
            outerWrapsAll = false;
            break;
          }
        }
      }
    }
    if (outerWrapsAll) {
      return splitTopLevelArgs(trimmed.slice(1, -1));
    }
  }
  return splitTopLevelArgs(trimmed);
}

function rewritePostfixSubscripts(input: string): string {
  let s = input;
  let guard = 0;
  while (guard++ < 40) {
    let replaced = false;
    let quote: '"' | "'" | null = null;
    let escaped = false;

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && quote) {
        escaped = true;
        continue;
      }
      if (ch === '"' || ch === "'") {
        if (!quote) quote = ch;
        else if (quote === ch) quote = null;
        continue;
      }
      if (quote || ch !== '[') continue;

      // Check if `[` is a postfix subscript (preceded by identifier char, `)`, or `]`, not keyword like `return` / `if`)
      let prevIdx = i - 1;
      while (prevIdx >= 0 && /\s/.test(s[prevIdx])) prevIdx--;
      if (prevIdx < 0) continue;
      const prevCh = s[prevIdx];
      if (!/[A-Za-z0-9_$)\]]/.test(prevCh)) continue;

      // Walk backwards to find the start of the target primary/call/member expression
      let start = prevIdx;
      while (start >= 0) {
        const c = s[start];
        if (c === ')' || c === ']') {
          const openTarget = c === ')' ? '(' : '[';
          let depth = 0;
          let q2: '"' | "'" | null = null;
          let esc2 = false;
          // Scan backwards balancing brackets safely by matching from start=0 up to `start` or scanning pairs
          // Even safer: find matching opener by scanning backwards assuming strings match cleanly
          let matchedOpen = -1;
          for (let j = start; j >= 0; j--) {
            const cj = s[j];
            if (cj === '"' || cj === "'") {
              // Skip backwards over string literal
              if (j === 0 || s[j - 1] !== '\\') {
                if (!q2) q2 = cj;
                else if (q2 === cj) q2 = null;
              }
              continue;
            }
            if (q2) continue;
            if (cj === c) depth++;
            else if (cj === openTarget) {
              depth--;
              if (depth === 0) {
                matchedOpen = j;
                break;
              }
            }
          }
          if (matchedOpen === -1) break;
          start = matchedOpen - 1;
          while (start >= 0 && /\s/.test(s[start])) start--;
          // Continue backwards if this was a call like `foo(...)` or `.bar(...)`
          if (start >= 0 && /[A-Za-z0-9_$.]/.test(s[start])) {
            continue;
          }
          start += 1;
          break;
        }
        if (/[A-Za-z0-9_$.]/.test(c)) {
          start--;
          continue;
        }
        start += 1;
        break;
      }
      if (start < 0) start = 0;
      while (start < prevIdx && /\s/.test(s[start])) start++;

      const targetExpr = s.slice(start, prevIdx + 1).trim();
      if (!targetExpr || /^(return|if|else|for|in|and|or|not|typeof|new)$/.test(targetExpr)) {
        continue;
      }

      // Find matching `]` for this `[`
      let bDepth = 0;
      let bQuote: '"' | "'" | null = null;
      let bEsc = false;
      let closeIdx = -1;
      for (let k = i; k < s.length; k++) {
        const ck = s[k];
        if (bEsc) {
          bEsc = false;
          continue;
        }
        if (ck === '\\' && bQuote) {
          bEsc = true;
          continue;
        }
        if (ck === '"' || ck === "'") {
          if (!bQuote) bQuote = ck;
          else if (bQuote === ck) bQuote = null;
          continue;
        }
        if (bQuote) continue;
        if (ck === '[') bDepth++;
        else if (ck === ']') {
          bDepth--;
          if (bDepth === 0) {
            closeIdx = k;
            break;
          }
        }
      }
      if (closeIdx === -1) break;

      const rawIndex = s.slice(i + 1, closeIdx).trim();
      if (!rawIndex) continue;
      // Rewrite any inner subscripts inside rawIndex first
      const innerIndex = rewritePostfixSubscripts(rawIndex);
      s = s.slice(0, start) + `__at(${targetExpr}, __i, (${innerIndex}))` + s.slice(closeIdx + 1);
      replaced = true;
      break;
    }

    if (!replaced) break;
  }
  return s;
}

function transformIndieExprToJs(
  rawExpr: string,
  opts: {
    line: number;
    declaredVars: Set<string>;
    paramKeys: Set<string>;
    diagnostics: IndieDiagnostic[];
    algoDeclarations: Map<string, string>;
  }
): string {
  const expr = rawExpr.trim();
  if (!expr) return 'null';

  // Protect strings and scan/rewrite tokens safely
  const tokens: Array<{ type: 'str' | 'code'; text: string }> = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote) {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (!quote) {
        if (cur) tokens.push({ type: 'code', text: cur });
        cur = ch;
        quote = ch;
      } else if (quote === ch) {
        cur += ch;
        tokens.push({ type: 'str', text: cur });
        cur = '';
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push({ type: quote ? 'str' : 'code', text: cur });

  // Validate unknown identifiers in code segments before transpilation
  for (const seg of tokens) {
    if (seg.type !== 'code') continue;
    const identRegex = /\b([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\b/g;
    let m: RegExpExecArray | null;
    while ((m = identRegex.exec(seg.text)) !== null) {
      const fullIdent = m[1];
      const baseIdent = fullIdent.split('.')[0];
      const idxAfter = m.index + fullIdent.length;
      const beforeChar = seg.text.slice(0, m.index).trimEnd().slice(-1);
      const afterSlice = seg.text.slice(idxAfter).trimStart();

      // Skip keyword argument labels like `period=14` or object keys
      if (afterSlice.startsWith('=') && !afterSlice.startsWith('==')) continue;
      if (beforeChar === '.') continue;

      if (FORBIDDEN_INDIE_IDENTIFIERS.has(baseIdent)) {
        opts.diagnostics.push(
          makeDiagnostic(
            'error',
            'SECURITY',
            opts.line,
            m.index + 1,
            `Use of restricted identifier '${baseIdent}' is blocked in Indie v5 sandbox.`,
            'Use Indie v5 market series and math helpers only.'
          )
        );
        continue;
      }

      if (
        opts.declaredVars.has(baseIdent) ||
        opts.paramKeys.has(baseIdent) ||
        BUILTIN_ENV_IDENTS.has(baseIdent) ||
        KNOWN_CALLABLES.has(fullIdent) ||
        /^(?:self\.)?(open|high|low|close|volume|time|hl2|hlc3|ohlc4|bar_index)$/.test(fullIdent) ||
        /^color\.[A-Za-z0-9_]+$/i.test(fullIdent) ||
        /^source\.[A-Za-z0-9_]+$/i.test(fullIdent) ||
        /^plot\.[A-Za-z0-9_.]+$/i.test(fullIdent)
      ) {
        continue;
      }

      // Function call not in KNOWN_CALLABLES or declared vars
      if (afterSlice.startsWith('(')) {
        opts.diagnostics.push(
          makeDiagnostic(
            'error',
            'SYMBOL',
            opts.line,
            m.index + 1,
            `Unsupported or undefined Indie v5 function '${fullIdent}()'.`,
            'Use built-in Indie v5 algorithms (Sma.new, Ema.new, Wma.new, Rsi.new, Atr.new, Bb.new, Macd.new, Highest.new, Lowest.new, CrossOver, CrossUnder, Nz) or math.* functions.'
          )
        );
      } else {
        opts.diagnostics.push(
          makeDiagnostic(
            'error',
            'SYMBOL',
            opts.line,
            m.index + 1,
            `Undefined variable or symbol '${fullIdent}'.`,
            'Declare the variable or add it as a @param before referencing it in Main.'
          )
        );
      }
    }
  }

  // Rewrite Python operators, Ternary expressions (`a if cond else b`), and series indexing cleanly
  let rebuilt = tokens
    .map((seg) => {
      if (seg.type === 'str') return seg.text;
      let s = seg.text;

      // Python ternary `val_true if cond else val_false` at single-line level (handles simple & parenthesized forms)
      const ternaryMatch = s.match(/^(.+?)\s+\bif\b\s+(.+?)\s+\belse\b\s+(.+)$/);
      if (ternaryMatch) {
        s = `((${ternaryMatch[2]}) ? (${ternaryMatch[1]}) : (${ternaryMatch[3]}))`;
      }

      s = s.replace(/\bTrue\b/g, 'true');
      s = s.replace(/\bFalse\b/g, 'false');
      s = s.replace(/\bNone\b/g, 'null');
      s = s.replace(/\bnan\b/g, 'null');
      s = s.replace(/\bNa\s*\(/g, '__isNull(');
      s = s.replace(/\bna\s*\(/g, '__isNull(');
      s = s.replace(/\bNz\s*\(/g, '__nz(');
      s = s.replace(/\bnz\s*\(/g, '__nz(');
      s = s.replace(/\bNanToZero\s*\(/g, '__nz(');
      s = s.replace(/\bFixNan\s*\(/g, '__nz(');
      s = s.replace(/\bCrossOver\s*\(/g, '__crossOver(__i, ');
      s = s.replace(/\bcrossover\s*\(/g, '__crossOver(__i, ');
      s = s.replace(/\bCrossUnder\s*\(/g, '__crossUnder(__i, ');
      s = s.replace(/\bcrossunder\s*\(/g, '__crossUnder(__i, ');
      s = s.replace(/\bShift\s*\(/g, '__shift(__i, ');

      // Indie series sources
      s = s.replace(/\bself\.(close|open|high|low|volume|time|hl2|hlc3|ohlc4)\b/g, '__src.$1');
      s = s.replace(/\bself\.bar_index\b/g, '__i');
      s = s.replace(/\bsource\.(CLOSE|OPEN|HIGH|LOW|VOLUME|HL2|HLC3|OHLC4)\b/g, (_, k: string) => `"${k}"`);
      s = s.replace(/\bcolor\.([A-Z0-9_]+)\b/g, (full) => JSON.stringify(INDIE_NAMED_COLORS[full] || '#D4AF37'));

      // Algorithm `.new(...)` constructors — handle common named keywords by rewriting into positional form cleanly
      s = s.replace(/\bSma\.new\s*\(/g, '__algo("sma", ');
      s = s.replace(/\bEma\.new\s*\(/g, '__algo("ema", ');
      s = s.replace(/\bWma\.new\s*\(/g, '__algo("wma", ');
      s = s.replace(/\bVwma\.new\s*\(/g, '__algo("vwma", ');
      s = s.replace(/\bHma\.new\s*\(/g, '__algo("hma", ');
      s = s.replace(/\bRsi\.new\s*\(/g, '__algo("rsi", ');
      s = s.replace(/\bAtr\.new\s*\(/g, '__algo("atr", ');
      s = s.replace(/\b(?:StdDev|Stdev)\.new\s*\(/g, '__algo("stdev", ');
      s = s.replace(/\bHighest\.new\s*\(/g, '__algo("highest", ');
      s = s.replace(/\bLowest\.new\s*\(/g, '__algo("lowest", ');
      s = s.replace(/\bSum\.new\s*\(/g, '__algo("sum", ');
      s = s.replace(/\bRoc\.new\s*\(/g, '__algo("roc", ');
      s = s.replace(/\bChange\.new\s*\(/g, '__algo("change", ');
      s = s.replace(/\b(?:Bb|BollingerBands)\.new\s*\(/g, '__algo("bb", ');
      s = s.replace(/\bMacd\.new\s*\(/g, '__algo("macd", ');
      s = s.replace(/\b(?:MutSeriesF|MutSeries|SeriesF)\.new\s*\(/g, '__mutSeries(__i, ');

      // bare OHLCV references when not preceded by `.` and not param key
      s = s.replace(/(^|[^A-Za-z0-9_.])(close|open|high|low|volume|time|hl2|hlc3|ohlc4)(?![A-Za-z0-9_:])/g, (_, pre: string, name: string) => {
        if (opts.paramKeys.has(name) || opts.declaredVars.has(name)) return `${pre}${name}`;
        return `${pre}__src.${name}`;
      });
      s = s.replace(/(^|[^A-Za-z0-9_.])bar_index(?![A-Za-z0-9_])/g, '$1__i');

      // Python math / logical operators
      s = s.replace(/\bmath\.fabs\(/g, 'Math.abs(');
      s = s.replace(/\bmath\.(abs|max|min|round|floor|ceil|sqrt|pow|log|exp|sin|cos|atan2)\(/g, 'Math.$1(');
      s = s.replace(/(^|[^.])\b(abs|min|max|round|floor|ceil|sqrt|pow)\(/g, '$1Math.$2(');
      s = s.replace(/\b(float|int)\s*\(/g, 'Number(');
      s = s.replace(/\bbool\s*\(/g, 'Boolean(');
      s = s.replace(/\bstr\s*\(/g, 'String(');
      s = s.replace(/\blen\s*\(/g, '__len(');
      s = s.replace(/\band\b/g, '&&');
      s = s.replace(/\bor\b/g, '||');
      s = s.replace(/\bnot\s+/g, '!');
      s = s.replace(/==/g, '===');
      s = s.replace(/!=/g, '!==');
      // Python floor division `//`
      s = s.replace(/\/\//g, '/');

      // Strip simple keyword arg names in algorithm/helper calls like `length=14` -> `14`
      s = s.replace(/([,(]\s*)[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)\s*/g, '$1');

      return s;
    })
    .join('');

  // Balanced subscript indexing `expr[offset]` -> `__at(expr, __i, (offset))` across call/member/group expressions
  rebuilt = rewritePostfixSubscripts(rebuilt);

  // Ensure Atr.new(period) or Atr.new(self.high, self.low, self.close, period) works — handled dynamically inside __algo("atr", ...)
  rebuilt = rebuilt.trim();
  return rebuilt;
}

export function validateAndCompileIndieV5(sourceRaw: string): IndieCompileResult {
  const source = (sourceRaw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = source.split('\n');
  const diagnostics: IndieDiagnostic[] = [];

  const metadata: IndieIndicatorMetadata = {
    name: 'Custom Indie Indicator',
    description: 'Indie v5 custom technical indicator',
    placement: 'OVERLAY',
    overlayMainPane: true,
    paramsSchema: [],
    defaultParams: {},
    defaultStyle: makeDefaultStyle('#D4AF37', '#F5D76E'),
    plots: [],
    hlines: [],
    paramOrder: [],
  };

  if (!source.trim()) {
    diagnostics.push(
      makeDiagnostic('error', 'SYNTAX', 1, 1, 'Indicator script cannot be empty.', "Start with '# indie:lang_version = 5'.")
    );
    return { ok: false, language: 'INDIE_V5', metadata, compiledJs: '', compiledUiJs: '', diagnostics, securityIssues: [] };
  }

  // 1. Check unsupported Pine Script patterns & forbidden Python/JS patterns line-by-line
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const rawLine = lines[i];

    for (const rule of PINE_UNSUPPORTED_RULES) {
      const m = rawLine.match(rule.pattern);
      if (m) {
        diagnostics.push(
          makeDiagnostic(
            'error',
            'UNSUPPORTED_PINE',
            lineNo,
            (m.index ?? 0) + 1,
            `Unsupported Pine Script construct: ${rule.feature}.`,
            rule.suggestion
          )
        );
      }
    }
  }

  // 2. Verify Indie v5 version header (`# indie:lang_version = 5`) on first non-empty line
  let versionLineIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const tr = lines[i].trim();
    if (!tr) continue;
    versionLineIdx = i;
    const verMatch = tr.match(/^#\s*indie\s*:\s*lang_version\s*=\s*([0-9.]+)/i);
    if (!verMatch) {
      // Check if header appears elsewhere
      const elsewhere = lines.findIndex((l) => /^#\s*indie\s*:\s*lang_version\s*=/i.test(l.trim()));
      if (elsewhere === -1) {
        diagnostics.push(
          makeDiagnostic(
            'error',
            'VERSION',
            i + 1,
            1,
            "Missing required Indie v5 header '# indie:lang_version = 5'.",
            "Add '# indie:lang_version = 5' as the first line of your script."
          )
        );
      }
    } else if (verMatch[1] !== '5') {
      diagnostics.push(
        makeDiagnostic(
          'error',
          'VERSION',
          i + 1,
          1,
          `Unsupported Indie language version '${verMatch[1]}'. Only Indie v5 (# indie:lang_version = 5) is supported.`,
          "Change the header to '# indie:lang_version = 5'."
        )
      );
    }
    break;
  }

  // 3. Delimiter & string termination validation
  diagnostics.push(...checkDelimitersAndStrings(lines));

  // 4. Parse imports, decorators (@indicator, @param.*, @plot.*), and Main entry
  const stmts = collectLogicalStatements(lines);
  let mainStmtIdx = -1;
  let mainParamList: string[] = [];
  let classMainBaseIndent = -1;
  let sawIndicatorDecorator = false;

  for (let sIdx = 0; sIdx < stmts.length; sIdx++) {
    const st = stmts[sIdx];
    const txt = st.text;

    if (txt.startsWith('import ') || txt.startsWith('from ')) {
      const modMatch = txt.match(/^(?:from|import)\s+([A-Za-z0-9_.]+)/);
      const rootMod = modMatch ? modMatch[1].split('.')[0] : '';
      if (FORBIDDEN_INDIE_IMPORTS.has(rootMod)) {
        diagnostics.push(
          makeDiagnostic(
            'error',
            'SECURITY',
            st.line,
            1,
            `Import of restricted system/network module '${modMatch?.[1]}' is blocked in sandbox.`,
            'Use only standard Indie imports (from indie import ..., from indie.algorithms import ...).'
          )
        );
      } else if (rootMod !== 'indie' && rootMod !== 'math' && rootMod !== 'typing') {
        diagnostics.push(
          makeDiagnostic(
            'error',
            'SYMBOL',
            st.line,
            1,
            `External module '${modMatch?.[1]}' is not available inside the Indie v5 runtime.`,
            'Only built-in indie, indie.algorithms, indie.plot, math, and typing modules are available.'
          )
        );
      }
      continue;
    }

    if (txt.startsWith('@indicator')) {
      const callMatch = txt.match(/^@indicator\s*\(([\s\S]*)\)$/);
      if (!callMatch) {
        diagnostics.push(
          makeDiagnostic(
            'error',
            'METADATA',
            st.line,
            1,
            'Invalid @indicator(...) decorator syntax.',
            'Example: @indicator("Golden SMA", overlay_main_pane=True)'
          )
        );
        continue;
      }
      sawIndicatorDecorator = true;
      const args = splitTopLevelArgs(callMatch[1]);
      args.forEach((arg, idx) => {
        const kv = splitKeyValue(arg);
        const key = (kv.key || '').toLowerCase();
        if (!kv.key && idx === 0) {
          const nm = unquoteString(kv.value);
          if (nm) metadata.name = nm.slice(0, 80);
          else {
            diagnostics.push(
              makeDiagnostic('error', 'TYPE', st.line, 1, '@indicator first argument (name) must be a string literal.')
            );
          }
          return;
        }
        if (key === 'title' || key === 'name' || key === 'short_title') {
          const nm = unquoteString(kv.value);
          if (nm) metadata.name = nm.slice(0, 80);
        } else if (key === 'description') {
          const desc = unquoteString(kv.value);
          if (desc) metadata.description = desc.slice(0, 240);
        } else if (key === 'overlay_main_pane' || key === 'overlay') {
          const b = parseBoolLiteral(kv.value);
          if (b === null) {
            diagnostics.push(
              makeDiagnostic(
                'error',
                'TYPE',
                st.line,
                1,
                `@indicator parameter '${kv.key}' must be True or False (got '${kv.value}').`
              )
            );
          } else {
            metadata.overlayMainPane = b;
            metadata.placement = b ? 'OVERLAY' : 'PANE';
          }
        }
      });
      continue;
    }

    if (txt.startsWith('@param.')) {
      const m = txt.match(/^@param\.([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/);
      if (!m) {
        diagnostics.push(
          makeDiagnostic(
            'error',
            'METADATA',
            st.line,
            1,
            `Invalid @param decorator syntax on line ${st.line}.`,
            'Example: @param.int("period", default=14, min=1, max=500, title="Period")'
          )
        );
        continue;
      }
      const pKind = m[1].toLowerCase();
      const args = splitTopLevelArgs(m[2]);
      let id = '';
      let title = '';
      let defValRaw: string | undefined;
      let minNum: number | undefined;
      let maxNum: number | undefined;
      let stepNum: number | undefined;
      let options: string[] | undefined;

      args.forEach((arg, idx) => {
        const kv = splitKeyValue(arg);
        const key = (kv.key || '').toLowerCase();
        if (!kv.key) {
          if (idx === 0) {
            const unq = unquoteString(kv.value);
            if (unq) id = unq;
          } else if (idx === 1 && defValRaw === undefined) {
            defValRaw = kv.value;
          }
          return;
        }
        if (key === 'id' || key === 'name') {
          id = unquoteString(kv.value) || id;
        } else if (key === 'title' || key === 'label') {
          title = unquoteString(kv.value) || title;
        } else if (key === 'default') {
          defValRaw = kv.value;
        } else if (key === 'min' || key === 'min_val') {
          const n = parseNumberLiteral(kv.value);
          if (n === null) {
            diagnostics.push(makeDiagnostic('error', 'TYPE', st.line, 1, `@param.${pKind} '${key}' must be numeric.`));
          } else {
            minNum = n;
          }
        } else if (key === 'max' || key === 'max_val') {
          const n = parseNumberLiteral(kv.value);
          if (n === null) {
            diagnostics.push(makeDiagnostic('error', 'TYPE', st.line, 1, `@param.${pKind} '${key}' must be numeric.`));
          } else {
            maxNum = n;
          }
        } else if (key === 'step') {
          const n = parseNumberLiteral(kv.value);
          if (n !== null) stepNum = n;
        } else if (key === 'options') {
          const arrMatch = kv.value.match(/^\[([\s\S]*)\]$/);
          if (arrMatch) {
            options = splitTopLevelArgs(arrMatch[1])
              .map((x) => unquoteString(x) || x.trim())
              .filter(Boolean);
          }
        }
      });

      if (!id || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(id)) {
        diagnostics.push(
          makeDiagnostic('error', 'METADATA', st.line, 1, `@param.${pKind} requires a valid identifier name string (e.g. "period").`)
        );
        continue;
      }

      const label = title || id.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

      if (pKind === 'int' || pKind === 'float') {
        const fallback = pKind === 'int' ? 14 : 2.0;
        let defVal = defValRaw !== undefined ? parseNumberLiteral(defValRaw) : fallback;
        if (defVal === null) {
          diagnostics.push(
            makeDiagnostic(
              'error',
              'TYPE',
              st.line,
              1,
              `Parameter '${id}' (@param.${pKind}) default value '${defValRaw}' is not a valid number.`
            )
          );
          defVal = fallback;
        } else if (pKind === 'int' && !Number.isInteger(defVal)) {
          diagnostics.push(
            makeDiagnostic(
              'error',
              'TYPE',
              st.line,
              1,
              `Parameter '${id}' (@param.int) default value '${defVal}' must be an integer.`
            )
          );
        }
        if (minNum !== undefined && defVal < minNum) {
          diagnostics.push(
            makeDiagnostic('error', 'TYPE', st.line, 1, `Parameter '${id}' default (${defVal}) is below min (${minNum}).`)
          );
        }
        if (maxNum !== undefined && defVal > maxNum) {
          diagnostics.push(
            makeDiagnostic('error', 'TYPE', st.line, 1, `Parameter '${id}' default (${defVal}) exceeds max (${maxNum}).`)
          );
        }
        metadata.defaultParams[id] = defVal;
        metadata.paramsSchema.push({
          key: id,
          label,
          type: 'number',
          defaultValue: defVal,
          min: minNum,
          max: maxNum,
          step: stepNum ?? (pKind === 'int' ? 1 : 0.1),
        });
        metadata.paramOrder.push(id);
      } else if (pKind === 'bool') {
        let defBool = defValRaw !== undefined ? parseBoolLiteral(defValRaw) : true;
        if (defBool === null) {
          diagnostics.push(
            makeDiagnostic('error', 'TYPE', st.line, 1, `Parameter '${id}' (@param.bool) default must be True or False.`)
          );
          defBool = true;
        }
        metadata.defaultParams[id] = defBool;
        metadata.paramsSchema.push({ key: id, label, type: 'boolean', defaultValue: defBool });
        metadata.paramOrder.push(id);
      } else if (pKind === 'str' || pKind === 'string' || pKind === 'source' || pKind === 'time_frame') {
        let defStr = defValRaw ? unquoteString(defValRaw) : null;
        if (!defStr && pKind === 'source') {
          const srcMatch = (defValRaw || 'source.CLOSE').match(/source\.([A-Za-z0-9_]+)/i);
          defStr = (srcMatch ? srcMatch[1] : 'CLOSE').toUpperCase();
        }
        if (defStr === null) defStr = '';
        const optsList =
          pKind === 'source'
            ? options || ['CLOSE', 'OPEN', 'HIGH', 'LOW', 'HL2', 'HLC3', 'OHLC4']
            : options;
        metadata.defaultParams[id] = defStr;
        metadata.paramsSchema.push({
          key: id,
          label,
          type: optsList && optsList.length > 0 ? 'select' : 'string',
          defaultValue: defStr,
          ...(optsList ? { options: optsList } : {}),
        });
        metadata.paramOrder.push(id);
      } else if (pKind === 'color') {
        const col = defValRaw ? resolveIndieColor(defValRaw, '#D4AF37') : '#D4AF37';
        metadata.defaultParams[id] = col;
        metadata.paramsSchema.push({ key: id, label, type: 'string', defaultValue: col });
        metadata.paramOrder.push(id);
      } else {
        diagnostics.push(
          makeDiagnostic(
            'error',
            'METADATA',
            st.line,
            1,
            `Unsupported parameter type '@param.${pKind}'. Supported: int, float, bool, str, source, color.`
          )
        );
      }
      continue;
    }

    if (txt.startsWith('@plot.')) {
      const m = txt.match(/^@plot\.([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/);
      if (!m) {
        diagnostics.push(
          makeDiagnostic('error', 'METADATA', st.line, 1, `Invalid @plot decorator syntax on line ${st.line}.`)
        );
        continue;
      }
      const plotKind = m[1].toLowerCase();
      const args = splitTopLevelArgs(m[2]);

      if (plotKind === 'hline' || plotKind === 'price_line' || plotKind === 'level') {
        let priceVal: number | null = null;
        let title = '';
        let color = '#6B7280';
        let lineStyle: 'solid' | 'dashed' | 'dotted' = 'dashed';
        args.forEach((arg, idx) => {
          const kv = splitKeyValue(arg);
          const key = (kv.key || '').toLowerCase();
          if (!kv.key && idx === 0) {
            priceVal = parseNumberLiteral(kv.value);
          } else if (key === 'price' || key === 'value' || key === 'level') {
            priceVal = parseNumberLiteral(kv.value);
          } else if (key === 'title' || key === 'label') {
            title = unquoteString(kv.value) || title;
          } else if (key === 'color') {
            color = resolveIndieColor(kv.value, color);
          } else if (key === 'line_style' || key === 'style') {
            const rawLs = (unquoteString(kv.value) || kv.value).toLowerCase();
            if (rawLs.includes('solid')) lineStyle = 'solid';
            else if (rawLs.includes('dot')) lineStyle = 'dotted';
            else lineStyle = 'dashed';
          }
        });
        if (priceVal === null) {
          diagnostics.push(
            makeDiagnostic('error', 'TYPE', st.line, 1, `@plot.${plotKind} requires a numeric price/level value.`)
          );
        } else {
          metadata.hlines.push({
            price: priceVal,
            title: title || String(priceVal),
            color,
            lineStyle,
          });
        }
        continue;
      }

      if (plotKind === 'line' || plotKind === 'histogram' || plotKind === 'columns' || plotKind === 'area' || plotKind === 'steps' || plotKind === 'marker') {
        const plotIdx = metadata.plots.length;
        let id = `plot_${plotIdx}`;
        let title = `Series ${plotIdx + 1}`;
        let color = DEFAULT_PLOT_PALETTE[plotIdx % DEFAULT_PLOT_PALETTE.length];
        let lineWidth: 1 | 2 | 3 = 2;
        let lineStyle: 'solid' | 'dashed' | 'dotted' = 'solid';
        let visible = true;

        args.forEach((arg, idx) => {
          const kv = splitKeyValue(arg);
          const key = (kv.key || '').toLowerCase();
          if (!kv.key && idx === 0) {
            const unq = unquoteString(kv.value);
            if (unq) title = unq;
          } else if (key === 'id') {
            id = unquoteString(kv.value) || id;
          } else if (key === 'title' || key === 'label' || key === 'name') {
            title = unquoteString(kv.value) || title;
          } else if (key === 'color') {
            color = resolveIndieColor(kv.value, color);
          } else if (key === 'line_width' || key === 'linewidth' || key === 'width') {
            const n = parseNumberLiteral(kv.value);
            if (n !== null) {
              lineWidth = Math.max(1, Math.min(3, Math.round(n))) as 1 | 2 | 3;
            }
          } else if (key === 'style' || key === 'line_style' || key === 'linestyle') {
            const rawLs = (unquoteString(kv.value) || kv.value).toLowerCase();
            if (rawLs.includes('dash')) lineStyle = 'dashed';
            else if (rawLs.includes('dot')) lineStyle = 'dotted';
            else lineStyle = 'solid';
          } else if (key === 'visible') {
            const b = parseBoolLiteral(kv.value);
            if (b !== null) visible = b;
          }
        });

        metadata.plots.push({
          id,
          title,
          seriesType: plotKind === 'histogram' || plotKind === 'columns' ? 'histogram' : 'line',
          color,
          lineWidth,
          lineStyle,
          opacity: 1,
          visible,
        });
        continue;
      }

      if (plotKind !== 'fill') {
        diagnostics.push(
          makeDiagnostic(
            'error',
            'METADATA',
            st.line,
            1,
            `Unsupported plot decorator '@plot.${plotKind}'. Supported: line, histogram, columns, hline, marker.`
          )
        );
      }
      continue;
    }

    // Class entry (`class Main(MainContext):`)
    const clsMatch = txt.match(/^class\s+Main\s*(?:\([^)]*\))?\s*:/);
    if (clsMatch) {
      classMainBaseIndent = st.indent;
      continue;
    }

    // Main entrypoint (`def Main(self, ...):` or `def calc(self, ...):` inside class Main)
    const defMatch = txt.match(/^def\s+(Main|calc)\s*\(([^)]*)\)\s*(?:->\s*[^:]+)?\s*:/);
    if (defMatch) {
      if (defMatch[1] === 'calc' && classMainBaseIndent === -1) continue;
      mainStmtIdx = sIdx;
      const rawParams = splitTopLevelArgs(defMatch[2]);
      mainParamList = rawParams
        .map((p) => p.split(':')[0].split('=')[0].trim())
        .filter((p) => p && p !== 'self');
      break;
    }
  }

  if (mainStmtIdx === -1) {
    diagnostics.push(
      makeDiagnostic(
        'error',
        'SYNTAX',
        versionLineIdx >= 0 ? versionLineIdx + 1 : 1,
        1,
        "Missing required Indie v5 entrypoint 'def Main(self, ...):' (or 'class Main(MainContext): def calc(self, ...):').",
        'Define def Main(self, ...): returning the series value or tuple of series values.'
      )
    );
  }

  // Ensure default plot exists if user didn't add @plot.* explicitly
  if (metadata.plots.length === 0) {
    metadata.plots.push({
      id: 'plot_0',
      title: metadata.name,
      seriesType: 'line',
      color: '#D4AF37',
      lineWidth: 2,
      lineStyle: 'solid',
      opacity: 1,
      visible: true,
    });
  }

  metadata.defaultStyle = makeDefaultStyle(
    metadata.plots[0]?.color || '#D4AF37',
    metadata.plots[1]?.color || '#F5D76E'
  );
  if (!sawIndicatorDecorator) {
    diagnostics.push(
      makeDiagnostic(
        'warning',
        'METADATA',
        1,
        1,
        'No @indicator(...) decorator found — defaulting to Overlay Main Pane.',
        'Add @indicator("My Indicator", overlay_main_pane=True) above def Main(self).'
      )
    );
  }

  // Collect function body statements when Main was found
  const bodyLinesJs: string[] = [];
  let hasReturnStmt = false;

  if (mainStmtIdx !== -1) {
    const mainIndent = stmts[mainStmtIdx].indent;
    const bodyStmts: ParsedStmtBlock[] = [];
    for (let i = mainStmtIdx + 1; i < stmts.length; i++) {
      if (stmts[i].indent <= mainIndent) break;
      bodyStmts.push(stmts[i]);
    }

    if (bodyStmts.length === 0) {
      diagnostics.push(
        makeDiagnostic('error', 'SYNTAX', stmts[mainStmtIdx].line, 1, 'Function Main body is empty.', 'Compute values and add a return statement.')
      );
    } else {
      const paramKeys = new Set<string>([...metadata.paramOrder, ...mainParamList]);
      const declaredVars = new Set<string>([...paramKeys, ...mainParamList]);
      const indentStack: number[] = [bodyStmts[0].indent];
      const algoDeclarations = new Map<string, string>();

      const emitBlockCloses = (nextIndent: number) => {
        while (indentStack.length > 1 && nextIndent < indentStack[indentStack.length - 1]) {
          indentStack.pop();
          bodyLinesJs.push('}');
        }
      };

      for (const st of bodyStmts) {
        emitBlockCloses(st.indent);
        const t = st.text;

        if (t === 'pass') continue;

        if (t.startsWith('if ') && t.endsWith(':')) {
          const cond = transformIndieExprToJs(t.slice(3, -1), {
            line: st.line,
            declaredVars,
            paramKeys,
            diagnostics,
            algoDeclarations,
          });
          bodyLinesJs.push(`if (${cond}) {`);
          indentStack.push(st.indent + 2);
          continue;
        }

        if (t.startsWith('elif ') && t.endsWith(':')) {
          const cond = transformIndieExprToJs(t.slice(5, -1), {
            line: st.line,
            declaredVars,
            paramKeys,
            diagnostics,
            algoDeclarations,
          });
          bodyLinesJs.push(`else if (${cond}) {`);
          indentStack.push(st.indent + 2);
          continue;
        }

        if (/^else\s*:$/.test(t)) {
          bodyLinesJs.push('else {');
          indentStack.push(st.indent + 2);
          continue;
        }

        const forMatch = t.match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+range\s*\(([^)]+)\)\s*:$/);
        if (forMatch) {
          const loopVar = forMatch[1];
          declaredVars.add(loopVar);
          const rArgs = splitTopLevelArgs(forMatch[2]).map((a) =>
            transformIndieExprToJs(a, { line: st.line, declaredVars, paramKeys, diagnostics, algoDeclarations })
          );
          const startExpr = rArgs.length >= 2 ? rArgs[0] : '0';
          const endExpr = rArgs.length >= 2 ? rArgs[1] : rArgs[0] || '0';
          const stepExpr = rArgs.length >= 3 ? rArgs[2] : '1';
          bodyLinesJs.push(
            `for (var ${loopVar} = Number(${startExpr}) || 0; (__ops++, __checkOps(), (${stepExpr}) >= 0 ? ${loopVar} < (Number(${endExpr}) || 0) : ${loopVar} > (Number(${endExpr}) || 0)); ${loopVar} += (Number(${stepExpr}) || 1)) {`
          );
          indentStack.push(st.indent + 2);
          continue;
        }

        if (t.startsWith('return')) {
          hasReturnStmt = true;
          const retBody = t.slice(6).trim();
          if (!retBody) {
            bodyLinesJs.push('__pushOutputs(__i, []);');
            continue;
          }
          const parts = splitOuterTupleOrArgs(retBody);
          const compiledParts = parts.map((p) => {
            const cleanedPart = p.trim();
            const kv = splitKeyValue(cleanedPart);
            const rawVal = kv.key ? kv.value : cleanedPart;
            return transformIndieExprToJs(rawVal, {
              line: st.line,
              declaredVars,
              paramKeys,
              diagnostics,
              algoDeclarations,
            });
          });
          bodyLinesJs.push(`__pushOutputs(__i, [${compiledParts.map((cp) => `__scalar(${cp}, __i)`).join(', ')}]);`);
          continue;
        }

        // Assignment statement (`a, b, c = expr` or `x: type = expr` or `x = expr` or `x[0] = expr`)
        const eqIdx = (() => {
          let quote: '"' | "'" | null = null;
          let depth = 0;
          for (let k = 0; k < t.length; k++) {
            const ch = t[k];
            if (ch === '"' || ch === "'") {
              if (!quote) quote = ch;
              else if (quote === ch) quote = null;
              continue;
            }
            if (!quote) {
              if (ch === '(' || ch === '[' || ch === '{') depth++;
              else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
              else if (ch === '=' && depth === 0 && t[k + 1] !== '=' && t[k - 1] !== '!' && t[k - 1] !== '<' && t[k - 1] !== '>') {
                return k;
              }
            }
          }
          return -1;
        })();

        if (eqIdx > 0) {
          let lhs = t.slice(0, eqIdx).trim();
          const augOpMatch = lhs.match(/^(.+?)\s*([+\-*/])$/);
          if (augOpMatch) {
            lhs = augOpMatch[1].trim();
          }
          const rhsRaw = t.slice(eqIdx + 1).trim();
          const rhsJs = transformIndieExprToJs(rhsRaw, {
            line: st.line,
            declaredVars,
            paramKeys,
            diagnostics,
            algoDeclarations,
          });

          // Handle `mutVar[0] = val`
          const idxAssignMatch = lhs.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*0\s*\]$/);
          if (idxAssignMatch) {
            const vName = idxAssignMatch[1];
            declaredVars.add(vName);
            bodyLinesJs.push(`if (Array.isArray(${vName})) ${vName}[__i] = (${rhsJs});`);
            continue;
          }

          // Strip type annotation `x: float`
          lhs = lhs.replace(/:[^=,]+/g, '').trim();
          // Tuple destructuring `u, m, l = Bb.new(...)` or `m, s, h = Macd.new(...)`
          const lhsNames = lhs
            .replace(/^\(|\)$/g, '')
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean);

          if (lhsNames.length > 1) {
            const tmpVar = `__tup_${st.line}`;
            lhsNames.forEach((n) => declaredVars.add(n));
            bodyLinesJs.push(`var ${tmpVar} = (${rhsJs}) || [];`);
            lhsNames.forEach((n, idx) => {
              bodyLinesJs.push(`var ${n} = Array.isArray(${tmpVar}) ? ${tmpVar}[${idx}] : (${tmpVar} && ${tmpVar}['s${idx}']) || null;`);
            });
          } else if (lhsNames.length === 1) {
            const vName = lhsNames[0];
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(vName)) {
              diagnostics.push(makeDiagnostic('error', 'SYNTAX', st.line, 1, `Invalid variable name '${vName}'.`));
            } else {
              const already = declaredVars.has(vName);
              declaredVars.add(vName);
              if (augOpMatch) {
                bodyLinesJs.push(`${vName} = (${vName}) ${augOpMatch[2]} (${rhsJs});`);
              } else {
                bodyLinesJs.push(`${already ? '' : 'var '}${vName} = (${rhsJs});`);
              }
            }
          }
          continue;
        }

        // Bare expression (e.g. plot.Line(...) or HLine(...))
        const exprJs = transformIndieExprToJs(t, {
          line: st.line,
          declaredVars,
          paramKeys,
          diagnostics,
          algoDeclarations,
        });
        bodyLinesJs.push(`${exprJs};`);
      }

      emitBlockCloses(0);
      while (indentStack.length > 1) {
        indentStack.pop();
        bodyLinesJs.push('}');
      }
    }
  }

  if (mainStmtIdx !== -1 && !hasReturnStmt) {
    diagnostics.push(
      makeDiagnostic(
        'error',
        'SYNTAX',
        stmts[mainStmtIdx].line,
        1,
        "Function Main must include a 'return' statement returning plotted series value(s).",
        'Add e.g. return ma[0]'
      )
    );
  }

  const securityIssues = diagnostics.filter((d) => d.category === 'SECURITY').map((d) => d.message);
  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  if (hasErrors) {
    return {
      ok: false,
      language: 'INDIE_V5',
      metadata,
      compiledJs: '',
      compiledUiJs: '',
      diagnostics,
      securityIssues,
    };
  }

  // Emit deterministic CommonJS `exports.calculate` JS + auto-generated React settings panel `compiledUiJs`
  const paramBindings = Array.from(new Set([...metadata.paramOrder, ...mainParamList])).map((pKey) => {
    const defVal = metadata.defaultParams[pKey];
    if (typeof defVal === 'number') {
      return `var ${pKey} = (ctx.params && ctx.params[${JSON.stringify(pKey)}] !== undefined) ? Number(ctx.params[${JSON.stringify(pKey)}]) : ${JSON.stringify(defVal)};`;
    }
    if (typeof defVal === 'boolean') {
      return `var ${pKey} = (ctx.params && ctx.params[${JSON.stringify(pKey)}] !== undefined) ? Boolean(ctx.params[${JSON.stringify(pKey)}]) : ${JSON.stringify(defVal)};`;
    }
    return `var ${pKey} = (ctx.params && ctx.params[${JSON.stringify(pKey)}] !== undefined) ? ctx.params[${JSON.stringify(pKey)}] : ${JSON.stringify(defVal ?? 'CLOSE')};`;
  });

  const compiledJs = `"use strict";
var __INDIE_META = ${JSON.stringify({
    name: metadata.name,
    placement: metadata.placement,
    plots: metadata.plots,
    hlines: metadata.hlines,
  })};

exports.calculate = function calculate(ctx) {
  var candles = (ctx && Array.isArray(ctx.candles)) ? ctx.candles : [];
  if (candles.length === 0) {
    return { lines: [], priceLines: __INDIE_META.hlines || [] };
  }
  var n = candles.length;
  var helpers = (ctx && ctx.helpers) || {};
  var style = (ctx && ctx.style) || {};

  var __src = {
    open: new Array(n),
    high: new Array(n),
    low: new Array(n),
    close: new Array(n),
    volume: new Array(n),
    time: new Array(n),
    hl2: new Array(n),
    hlc3: new Array(n),
    ohlc4: new Array(n),
  };
  for (var __k = 0; __k < n; __k++) {
    var __c = candles[__k];
    var __o = Number(__c.open);
    var __h = Number(__c.high);
    var __l = Number(__c.low);
    var __cl = Number(__c.close);
    var __v = Number(__c.volume || 0);
    __src.open[__k] = __o;
    __src.high[__k] = __h;
    __src.low[__k] = __l;
    __src.close[__k] = __cl;
    __src.volume[__k] = __v;
    __src.time[__k] = Number(__c.time);
    __src.hl2[__k] = (__h + __l) / 2;
    __src.hlc3[__k] = (__h + __l + __cl) / 3;
    __src.ohlc4[__k] = (__o + __h + __l + __cl) / 4;
  }

  function __resolveSrc(val) {
    if (Array.isArray(val)) return val;
    if (typeof val === 'string') {
      var up = val.toUpperCase();
      if (up === 'OPEN') return __src.open;
      if (up === 'HIGH') return __src.high;
      if (up === 'LOW') return __src.low;
      if (up === 'HL2') return __src.hl2;
      if (up === 'HLC3') return __src.hlc3;
      if (up === 'OHLC4') return __src.ohlc4;
      if (up === 'VOLUME') return __src.volume;
    }
    return __src.close;
  }

  function __at(seriesOrScalar, i, offset) {
    var off = Math.floor(Number(offset) || 0);
    if (off < 0) return null;
    if (Array.isArray(seriesOrScalar)) {
      if (seriesOrScalar.length > 0 && Array.isArray(seriesOrScalar[0])) {
        return off < seriesOrScalar.length ? seriesOrScalar[off] : null;
      }
      var idx = i - off;
      if (idx < 0 || idx >= seriesOrScalar.length) return null;
      var val = seriesOrScalar[idx];
      return (val === null || val === undefined || (typeof val === 'number' && !Number.isFinite(val))) ? null : val;
    }
    if (off === 0) {
      return (seriesOrScalar === undefined || (typeof seriesOrScalar === 'number' && !Number.isFinite(seriesOrScalar))) ? null : seriesOrScalar;
    }
    return null;
  }

  function __scalar(val, i) {
    if (Array.isArray(val)) return __at(val, i, 0);
    if (val === undefined || val === null) return null;
    if (typeof val === 'number') return Number.isFinite(val) ? val : null;
    if (typeof val === 'boolean') return val ? 1 : 0;
    return null;
  }

  function __isNull(val) {
    return val === null || val === undefined || (typeof val === 'number' && !Number.isFinite(val));
  }

  function __nz(val, rep) {
    return __isNull(val) ? (rep === undefined ? 0 : rep) : val;
  }

  function __len(val) {
    return Array.isArray(val) ? val.length : n;
  }

  function __shift(i, arr, off) {
    return __at(arr, i, off);
  }

  function __crossOver(i, a, b) {
    var a0 = Array.isArray(a) ? __at(a, i, 0) : a;
    var a1 = Array.isArray(a) ? __at(a, i, 1) : a;
    var b0 = Array.isArray(b) ? __at(b, i, 0) : b;
    var b1 = Array.isArray(b) ? __at(b, i, 1) : b;
    if (__isNull(a0) || __isNull(a1) || __isNull(b0) || __isNull(b1)) return false;
    return a1 <= b1 && a0 > b0;
  }

  function __crossUnder(i, a, b) {
    var a0 = Array.isArray(a) ? __at(a, i, 0) : a;
    var a1 = Array.isArray(a) ? __at(a, i, 1) : a;
    var b0 = Array.isArray(b) ? __at(b, i, 0) : b;
    var b1 = Array.isArray(b) ? __at(b, i, 1) : b;
    if (__isNull(a0) || __isNull(a1) || __isNull(b0) || __isNull(b1)) return false;
    return a1 >= b1 && a0 < b0;
  }

  var __algoCache = {};
  function __algo(kind) {
    var args = Array.prototype.slice.call(arguments, 1);
    var key = kind + ':' + args.map(function(a) {
      if (Array.isArray(a)) {
        if (a === __src.close) return 'C';
        if (a === __src.open) return 'O';
        if (a === __src.high) return 'H';
        if (a === __src.low) return 'L';
        if (a === __src.hl2) return 'HL2';
        if (a === __src.hlc3) return 'HLC3';
        if (a === __src.ohlc4) return 'OHLC4';
        if (a === __src.volume) return 'V';
        return 'A' + a.length + '_' + String(a[a.length - 1]);
      }
      return String(a);
    }).join(':');
    if (__algoCache[key]) return __algoCache[key];

    var res = null;
    var srcArr = __resolveSrc(args[0]);
    if (kind === 'sma') {
      res = helpers.sma ? helpers.sma(srcArr, Math.max(1, Number(args[1]) || 14)) : new Array(n).fill(null);
    } else if (kind === 'ema') {
      res = helpers.ema ? helpers.ema(srcArr, Math.max(1, Number(args[1]) || 14)) : new Array(n).fill(null);
    } else if (kind === 'wma') {
      res = helpers.wma ? helpers.wma(srcArr, Math.max(1, Number(args[1]) || 14)) : new Array(n).fill(null);
    } else if (kind === 'vwma') {
      res = helpers.vwma ? helpers.vwma(candles, Math.max(1, Number(args[1]) || 14)) : new Array(n).fill(null);
    } else if (kind === 'hma') {
      res = helpers.hma ? helpers.hma(srcArr, Math.max(2, Number(args[1]) || 14)) : new Array(n).fill(null);
    } else if (kind === 'rsi') {
      res = helpers.rsi ? helpers.rsi(srcArr, Math.max(2, Number(args[1]) || 14)) : new Array(n).fill(null);
    } else if (kind === 'atr') {
      var atrLen = Number(args.length === 1 ? args[0] : (args[args.length - 1] || 14));
      res = helpers.atr ? helpers.atr(candles, Math.max(2, atrLen || 14)) : new Array(n).fill(null);
    } else if (kind === 'stdev') {
      res = helpers.stdev ? helpers.stdev(srcArr, Math.max(2, Number(args[1]) || 20)) : new Array(n).fill(null);
    } else if (kind === 'highest') {
      res = helpers.highest ? helpers.highest(srcArr, Math.max(1, Number(args[1]) || 14)) : new Array(n).fill(null);
    } else if (kind === 'lowest') {
      res = helpers.lowest ? helpers.lowest(srcArr, Math.max(1, Number(args[1]) || 14)) : new Array(n).fill(null);
    } else if (kind === 'sum') {
      var sp = Math.max(1, Math.floor(Number(args[1]) || 14));
      res = new Array(n).fill(null);
      var rSum = 0;
      for (var si = 0; si < n; si++) {
        rSum += Number(srcArr[si]) || 0;
        if (si >= sp) rSum -= Number(srcArr[si - sp]) || 0;
        if (si >= sp - 1) res[si] = rSum;
      }
    } else if (kind === 'change') {
      var cp = Math.max(1, Math.floor(Number(args[1]) || 1));
      res = new Array(n).fill(null);
      for (var ci = cp; ci < n; ci++) {
        if (!__isNull(srcArr[ci]) && !__isNull(srcArr[ci - cp])) {
          res[ci] = srcArr[ci] - srcArr[ci - cp];
        }
      }
    } else if (kind === 'roc') {
      var rp = Math.max(1, Math.floor(Number(args[1]) || 9));
      res = new Array(n).fill(null);
      for (var ri = rp; ri < n; ri++) {
        if (!__isNull(srcArr[ri]) && !__isNull(srcArr[ri - rp]) && srcArr[ri - rp] !== 0) {
          res[ri] = ((srcArr[ri] - srcArr[ri - rp]) / srcArr[ri - rp]) * 100;
        }
      }
    } else if (kind === 'bb') {
      var bp = Math.max(2, Math.floor(Number(args[1]) || 20));
      var bMult = Number(args[2] !== undefined ? args[2] : 2);
      var bMid = helpers.sma ? helpers.sma(srcArr, bp) : new Array(n).fill(null);
      var bStd = helpers.stdev ? helpers.stdev(srcArr, bp) : new Array(n).fill(null);
      var bUp = new Array(n).fill(null);
      var bLo = new Array(n).fill(null);
      for (var bi = 0; bi < n; bi++) {
        if (!__isNull(bMid[bi]) && !__isNull(bStd[bi])) {
          bUp[bi] = bMid[bi] + bStd[bi] * bMult;
          bLo[bi] = bMid[bi] - bStd[bi] * bMult;
        }
      }
      res = [bUp, bMid, bLo];
    } else if (kind === 'macd') {
      var mf = Math.max(1, Math.floor(Number(args[1]) || 12));
      var ms = Math.max(2, Math.floor(Number(args[2]) || 26));
      var msig = Math.max(1, Math.floor(Number(args[3]) || 9));
      var mOut = helpers.macd ? helpers.macd(srcArr, mf, ms, msig) : { macd: [], signal: [], histogram: [] };
      res = [mOut.macd, mOut.signal, mOut.histogram];
    }
    __algoCache[key] = res;
    return res;
  }

  var __mutPool = {};
  function __mutSeries(i, initVal, idKey) {
    var k = String(idKey || 'default');
    if (!__mutPool[k]) __mutPool[k] = new Array(n).fill(initVal !== undefined ? initVal : null);
    return __mutPool[k];
  }

  var __ops = 0;
  function __checkOps() {
    if (__ops > 2500000) throw new Error('Indie v5 execution limit exceeded (loop guard triggered).');
  }

  var __plotCount = Math.max(1, __INDIE_META.plots.length);
  var __plotBuffers = [];
  for (var __p = 0; __p < __plotCount; __p++) __plotBuffers.push([]);

  function __pushOutputs(barIdx, vals) {
    var t = __src.time[barIdx];
    for (var p = 0; p < __plotCount; p++) {
      var v = vals[p];
      if (v !== null && v !== undefined && Number.isFinite(v)) {
        __plotBuffers[p].push({ time: t, value: v });
      }
    }
  }

  ${paramBindings.join('\n  ')}

  for (var __i = 0; __i < n; __i++) {
    __ops++;
    __checkOps();
    ${bodyLinesJs.join('\n    ')}
  }

  var __linesOut = [];
  for (var __idx = 0; __idx < __plotCount; __idx++) {
    var metaPlot = __INDIE_META.plots[__idx] || { id: 'plot_' + __idx, title: __INDIE_META.name, seriesType: 'line', color: '#D4AF37', lineWidth: 2, lineStyle: 'solid', opacity: 1 };
    var useCol = (__idx === 0 && style && style.color) ? style.color : ((__idx === 1 && style && style.secondaryColor) ? style.secondaryColor : metaPlot.color);
    __linesOut.push({
      id: metaPlot.id || ('plot_' + __idx),
      title: (__idx === 0 && style && style.labelText) ? style.labelText : metaPlot.title,
      seriesType: metaPlot.seriesType === 'histogram' ? 'histogram' : 'line',
      color: useCol,
      lineWidth: (__idx === 0 && style && style.lineThickness) ? style.lineThickness : metaPlot.lineWidth,
      lineStyle: (__idx === 0 && style && style.lineStyle) ? style.lineStyle : metaPlot.lineStyle,
      opacity: (style && typeof style.opacity === 'number') ? style.opacity : (metaPlot.opacity || 1),
      data: __plotBuffers[__idx] || [],
    });
  }

  return {
    lines: __linesOut,
    priceLines: __INDIE_META.hlines || [],
  };
};`;

  const compiledUiJs = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
function IndieGeneratedSettingsPanel(props) {
  var name = (props && props.name) || ${JSON.stringify(metadata.name)};
  var params = (props && props.params) || {};
  var style = (props && props.style) || {};
  var info = ${JSON.stringify({ placement: metadata.placement, plots: metadata.plots.map((p) => p.title), paramCount: metadata.paramsSchema.length })};
  return React.createElement(
    'div',
    { className: 'rounded-lg border border-[#302719] bg-[#050505] p-3 space-y-2 text-[11px] font-mono' },
    React.createElement('div', { className: 'flex items-center justify-between text-[#F5D76E] font-semibold' },
      React.createElement('span', null, name + ' · Indie v5'),
      React.createElement('span', { className: 'text-[10px] text-[#00D68F]' }, info.placement)
    ),
    React.createElement('div', { className: 'text-[#A6A6A6]' }, 'Plots: ' + (info.plots.join(', ') || 'Primary') + ' · Params: ' + info.paramCount)
  );
}
exports.default = IndieGeneratedSettingsPanel;`;

  return {
    ok: true,
    language: 'INDIE_V5',
    metadata,
    compiledJs,
    compiledUiJs,
    diagnostics,
    securityIssues: [],
  };
}

export const INDIE_V5_OVERLAY_TEMPLATE = `# indie:lang_version = 5
from indie import indicator, param, plot, color
from indie.algorithms import Sma, Ema

@indicator("AH Golden Ribbon", overlay_main_pane=True)
@param.int("fast_len", default=14, min=2, max=200, title="Fast EMA Length")
@param.int("slow_len", default=34, min=3, max=500, title="Slow SMA Length")
@plot.line(id="fast", color=color.GOLD, line_width=2, title="Fast EMA")
@plot.line(id="slow", color=color.AQUA, line_width=2, style=plot.style.DASHED, title="Slow SMA")
def Main(self, fast_len, slow_len):
    fast = Ema.new(self.close, fast_len)
    slow = Sma.new(self.close, slow_len)
    return fast[0], slow[0]
`;

export const INDIE_V5_PANE_RSI_TEMPLATE = `# indie:lang_version = 5
from indie import indicator, param, plot, color
from indie.algorithms import Rsi

@indicator("AH Indie RSI", overlay_main_pane=False)
@param.int("length", default=14, min=2, max=200, title="RSI Length")
@plot.line(id="rsi", color=color.GOLD, line_width=2, title="RSI (14)")
@plot.hline(70, color=color.RED, line_style=plot.style.DASHED, title="Overbought 70")
@plot.hline(30, color=color.GREEN, line_style=plot.style.DASHED, title="Oversold 30")
def Main(self, length):
    val = Rsi.new(self.close, length)
    return val[0]
`;
