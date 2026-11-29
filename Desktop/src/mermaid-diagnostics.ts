export const mermaidFailures = {
  syntax: { zh: '\u8bf7\u68c0\u67e5 Mermaid \u8bed\u6cd5', en: 'Check the Mermaid syntax' },
  configuration: { zh: '\u4e0d\u652f\u6301\u56fe\u8868\u5185\u914d\u7f6e', en: 'In-diagram configuration is not supported' },
  limit: { zh: '\u56fe\u8868\u8fc7\u5927\uff0c\u8bf7\u62c6\u6210\u5c0f\u56fe', en: 'Diagram is too large. Split it into smaller diagrams.' },
  type: { zh: '\u65e0\u6cd5\u8bc6\u522b\u56fe\u8868\u7c7b\u578b', en: 'Unrecognized diagram type' },
  render: { zh: '\u65e0\u6cd5\u6e32\u67d3\u56fe\u8868', en: 'Could not render diagram' },
};

export type MermaidFailure = keyof typeof mermaidFailures;

export function isMermaidFailure(value: unknown): value is MermaidFailure {
  return typeof value === 'string' && Object.hasOwn(mermaidFailures, value);
}

export const mermaidSyntaxHints = {
  'quote-node-label': {
    en: 'Wrap node labels containing parentheses in double quotes, e.g. A["submit(text)"].',
    zh: '\u542b\u62ec\u53f7\u7684\u8282\u70b9\u6807\u7b7e\u7528\u53cc\u5f15\u53f7\u62ec\u8d77\uff0c\u4f8b\u5982 A["submit(text)"]\u3002',
  },
} as const;

export type MermaidSyntaxDetail = { line: number; hint?: keyof typeof mermaidSyntaxHints };

export function parseMermaidSyntaxDetail(value: unknown, source: string): MermaidSyntaxDetail | undefined {
  if (!value || typeof value !== 'object') return;
  const { line, hint } = value as Partial<MermaidSyntaxDetail>;
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1 || line > source.split(/\r\n?|\n/u).length
    || hint !== undefined && (typeof hint !== 'string' || !Object.hasOwn(mermaidSyntaxHints, hint))) return;
  return { line, ...(hint !== undefined ? { hint } : {}) };
}

export function mermaidSyntaxDetailFromError(error: unknown, source: string, diagramType: string): MermaidSyntaxDetail | undefined {
  if (!(error instanceof Error) || /[\u2028\u2029]/u.test(source)) return;
  const reportedLine = Number(/^Parse error on line (\d+):/u.exec(error.message)?.[1]);
  if (!Number.isSafeInteger(reportedLine) || reportedLine < 1) return;
  const hash = (error as Error & { hash?: {
    token?: string; text?: string; loc?: { last_line?: number; last_column?: number };
  } }).hash;
  if (!hash || typeof hash.token !== 'string') return;

  const flowchart = diagramType === 'flowchart-v2' || diagramType === 'flowchart';
  const lines = source.split(/\r\n?|\n/u);
  const retained: number[] = [];
  for (const [index, line] of lines.entries()) {
    if (/^\s*%%(?!\{)[^\n]+/u.test(line)) {
      if (!flowchart) return; // Some other Mermaid parsers preserve comments.
      while (retained.length && !lines[retained[retained.length - 1]].trim()) retained.pop();
    } else if (retained.length || line.trim()) retained.push(index);
  }
  if (!flowchart && source.trimStart() !== source) return;
  const index = retained[reportedLine - 1];
  if (index === undefined || !lines[index].trim()) return; // May be Mermaid's appended EOF line.

  const column = hash.loc?.last_column;
  if (flowchart && hash.token === 'PS' && hash.text === '(' && hash.loc?.last_line === reportedLine && typeof column === 'number') {
    const line = reportedLine === 1 ? lines[index].trimStart() : lines[index];
    if (line[column] === '(' && Array.from(line.matchAll(/[\p{L}\p{N}_-]+\[[^[\]"`<>]+\]/gu))
      .some(label => column > label.index + label[0].indexOf('[') && column < label.index + label[0].length - 1)) {
      return { line: index + 1, hint: 'quote-node-label' };
    }
  }
  return { line: index + 1 };
}

export function mermaidDiagnosticText(reason: MermaidFailure, detail: MermaidSyntaxDetail | undefined, language: 'zh' | 'en') {
  if (reason !== 'syntax' || !detail) return { summary: mermaidFailures[reason][language] };
  return {
    summary: language === 'zh' ? `\u7b2c ${detail.line} \u884c\u8bed\u6cd5\u9519\u8bef` : `Syntax error on line ${detail.line}`,
    hint: detail.hint && mermaidSyntaxHints[detail.hint][language],
  };
}
