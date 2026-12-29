import React, { useMemo, useRef } from 'react';
import type { CodeDiagnosticItem } from '../types/admin';

const KEYWORDS = new Set([
  'from',
  'import',
  'def',
  'class',
  'return',
  'if',
  'elif',
  'else',
  'for',
  'in',
  'while',
  'and',
  'or',
  'not',
  'is',
  'None',
  'True',
  'False',
  'pass',
  'break',
  'continue',
  'as',
  'try',
  'except',
  'raise',
  'lambda',
]);

const BUILTINS = new Set([
  'int',
  'float',
  'bool',
  'str',
  'len',
  'min',
  'max',
  'abs',
  'round',
  'range',
  'math',
  'color',
  'plot',
  'indicator',
  'param',
  'algorithm',
  'self',
  'ctx',
  'Series',
  'MutSeriesF',
  'MainContext',
]);

function renderHighlightedLine(line: string, lineKey: number): React.ReactNode {
  if (line.length === 0) return '\u200B';

  const trimmedStart = line.trimStart();
  if (trimmedStart.startsWith('#')) {
    return <span className="text-[#6E7A6E] italic">{line}</span>;
  }

  const tokens: React.ReactNode[] = [];
  let i = 0;
  let part = 0;

  while (i < line.length) {
    const ch = line[i];

    // Inline comment
    if (ch === '#') {
      tokens.push(
        <span key={`${lineKey}-${part++}`} className="text-[#6E7A6E] italic">
          {line.slice(i)}
        </span>
      );
      break;
    }

    // Decorators (@indicator, @param, etc.)
    if (ch === '@' && (i === 0 || /\s/.test(line[i - 1]))) {
      let end = i + 1;
      while (end < line.length && /[A-Za-z0-9_.]/.test(line[end])) end++;
      tokens.push(
        <span key={`${lineKey}-${part++}`} className="text-[#F5D76E]">
          {line.slice(i, end)}
        </span>
      );
      i = end;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let end = i + 1;
      while (end < line.length) {
        if (line[end] === '\\' && end + 1 < line.length) {
          end += 2;
          continue;
        }
        if (line[end] === quote) {
          end++;
          break;
        }
        end++;
      }
      tokens.push(
        <span key={`${lineKey}-${part++}`} className="text-[#7DD3FC]">
          {line.slice(i, end)}
        </span>
      );
      i = end;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(line[i - 1]))) {
      let end = i + 1;
      while (end < line.length && /[0-9._]/.test(line[end])) end++;
      tokens.push(
        <span key={`${lineKey}-${part++}`} className="text-[#FBBF24]">
          {line.slice(i, end)}
        </span>
      );
      i = end;
      continue;
    }

    // Identifiers / keywords / builtins
    if (/[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < line.length && /[A-Za-z0-9_]/.test(line[end])) end++;
      const word = line.slice(i, end);
      if (KEYWORDS.has(word)) {
        tokens.push(
          <span key={`${lineKey}-${part++}`} className="text-[#C084FC] font-medium">
            {word}
          </span>
        );
      } else if (BUILTINS.has(word)) {
        tokens.push(
          <span key={`${lineKey}-${part++}`} className="text-[#34D399]">
            {word}
          </span>
        );
      } else {
        tokens.push(<React.Fragment key={`${lineKey}-${part++}`}>{word}</React.Fragment>);
      }
      i = end;
      continue;
    }

    // Plain characters grouped for fast rendering
    let end = i + 1;
    while (
      end < line.length &&
      line[end] !== '#' &&
      line[end] !== '"' &&
      line[end] !== "'" &&
      line[end] !== '@' &&
      !/[A-Za-z0-9_]/.test(line[end])
    ) {
      end++;
    }
    tokens.push(<React.Fragment key={`${lineKey}-${part++}`}>{line.slice(i, end)}</React.Fragment>);
    i = end;
  }

  return tokens;
}

interface IndieCodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  diagnostics?: CodeDiagnosticItem[];
  placeholder?: string;
  minHeightClass?: string;
  maxHeightClass?: string;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  className?: string;
}

export const IndieCodeEditor: React.FC<IndieCodeEditorProps> = ({
  value,
  onChange,
  diagnostics = [],
  placeholder = 'Paste or write your single-file Indie v5 script here...',
  minHeightClass = 'min-h-[260px]',
  maxHeightClass = 'max-h-[420px]',
  textareaRef: externalRef,
  className = '',
}) => {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const inputRef = externalRef || internalRef;
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  const lines = useMemo(() => value.split(/\r?\n/), [value]);
  const lineCount = Math.max(12, lines.length);

  const errorLines = useMemo(() => {
    const map = new Map<number, string>();
    for (const d of diagnostics) {
      if (d.severity === 'error' && typeof d.line === 'number' && d.line > 0) {
        map.set(d.line, d.message);
      }
    }
    return map;
  }, [diagnostics]);

  const warningLines = useMemo(() => {
    const set = new Set<number>();
    for (const d of diagnostics) {
      if (d.severity === 'warning' && typeof d.line === 'number' && d.line > 0) {
        set.add(d.line);
      }
    }
    return set;
  }, [diagnostics]);

  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    const { scrollTop, scrollLeft } = e.currentTarget;
    if (gutterRef.current) gutterRef.current.scrollTop = scrollTop;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = scrollTop;
      highlightRef.current.scrollLeft = scrollLeft;
    }
  };

  return (
    <div
      className={`flex rounded-lg border border-[#302719] bg-[#040404] overflow-hidden ${minHeightClass} ${maxHeightClass} ${className}`}
    >
      {/* Line numbers & inline diagnostic indicators */}
      <div
        ref={gutterRef}
        className="w-11 shrink-0 py-3 px-1.5 bg-[#0A0A0A] border-r border-[#241E14] text-right font-mono text-[11px] leading-[1.45rem] text-[#666] select-none overflow-hidden"
      >
        {Array.from({ length: lineCount }, (_, idx) => {
          const ln = idx + 1;
          const errMsg = errorLines.get(ln);
          const hasWarn = !errMsg && warningLines.has(ln);
          return (
            <div
              key={ln}
              title={errMsg || undefined}
              className={
                errMsg
                  ? 'text-[#FF4D5A] font-bold bg-[#FF4D5A]/15 rounded px-0.5'
                  : hasWarn
                  ? 'text-[#F59E0B] font-semibold bg-[#F59E0B]/10 rounded px-0.5'
                  : 'px-0.5'
              }
            >
              {ln}
            </div>
          );
        })}
      </div>

      {/* Layered syntax highlight + transparent editing textarea */}
      <div className="relative flex-1 min-w-0 overflow-hidden">
        <pre
          ref={highlightRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-0 p-3 font-mono text-xs leading-[1.45rem] text-[#F5F5F5] whitespace-pre overflow-hidden"
        >
          {lines.map((line, idx) => {
            const ln = idx + 1;
            const hasErr = errorLines.has(ln);
            return (
              <div
                key={ln}
                className={hasErr ? 'bg-[#FF4D5A]/10 -mx-3 px-3' : ''}
              >
                {renderHighlightedLine(line, ln)}
              </div>
            );
          })}
        </pre>

        <textarea
          ref={inputRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onScroll={handleScroll}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder={placeholder}
          className="relative z-10 w-full h-full p-3 bg-transparent text-transparent caret-[#F5D76E] placeholder:text-[#5C5C5C] font-mono text-xs leading-[1.45rem] resize-none outline-none overflow-auto whitespace-pre selection:bg-[#D4AF37]/30"
        />
      </div>
    </div>
  );
};
