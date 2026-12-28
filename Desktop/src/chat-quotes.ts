import { isMermaidFailure, mermaidSyntaxHints, parseMermaidSyntaxDetail, type MermaidFailure, type MermaidSyntaxDetail } from './mermaid-diagnostics';

export type ChatQuote = {
  id: string;
  messageIndex: number;
  entryId?: string;
  origin?: 'btw';
  role: 'assistant' | 'user';
  text: string;
  markdown: string;
  startOffset: number;
  endOffset: number;
  annotation?: string;
  blockIndex?: number;
  sourceText?: string;
  diagramIndex?: number;
  diagramFailure?: MermaidFailure;
  diagramSyntax?: MermaidSyntaxDetail;
};

export const MAX_QUOTES = 8;
export const MAX_QUOTE_LENGTH = 20000;
export const MAX_PROMPT_LENGTH = 100000;
export const MAX_ANNOTATION_LENGTH = 4000;

export function quoteDiagramKind(quote: Pick<ChatQuote, 'markdown'>) {
  return /^`{3,}svg\n/u.test(quote.markdown) ? 'svg' : 'mermaid';
}

export function sameQuoteSelection(a: ChatQuote, b: ChatQuote) {
  return a.origin === b.origin && a.role === b.role
    && (a.entryId || b.entryId ? a.entryId === b.entryId : a.messageIndex === b.messageIndex) && a.text === b.text
    && a.diagramIndex === b.diagramIndex
    && (a.diagramIndex === undefined || (a.blockIndex ?? 0) === (b.blockIndex ?? 0) && quoteDiagramKind(a) === quoteDiagramKind(b))
    && (a.annotation !== undefined) === (b.annotation !== undefined)
    && (a.annotation === undefined || ((a.blockIndex ?? 0) === (b.blockIndex ?? 0)
      && a.startOffset === b.startOffset && a.endOffset === b.endOffset));
}

export function fencedSelection(text: string, language = '') {
  const runs = [...text.matchAll(/`+/g)].map(match => match[0].length);
  const fence = '`'.repeat(Math.max(3, ...runs.map(length => length + 1)));
  return `${fence}${language}\n${text}\n${fence}`;
}

function diagramFailurePrefix(language: 'zh' | 'en', markdown: string) {
  const label = quoteDiagramKind({ markdown }) === 'svg' ? 'SVG' : 'Mermaid';
  return language === 'zh' ? `${label} \u6e32\u67d3\u5931\u8d25\u7c7b\u578b\uff1a` : `${label} render failure: `;
}

const mermaidSyntaxPrefixes = {
  en: { line: 'Mermaid source line: ', hint: 'Mermaid repair hint: ' },
  zh: { line: 'Mermaid \u6e90\u7801\u884c\u53f7\uff1a', hint: 'Mermaid \u4fee\u590d\u63d0\u793a\uff1a' },
};

export function quotePrompt(draft: string, quotes: readonly ChatQuote[], language: 'zh' | 'en') {
  if (!quotes.length) return draft;
  const zh = language === 'zh';
  const context = quotes.map((quote, index) => {
    const role = quote.role === 'assistant' ? (zh ? '助手' : 'assistant') : (zh ? '用户' : 'user');
    const label = zh ? `引用 ${index + 1}，来自此前的${role}消息：` : `Quote ${index + 1}, from an earlier ${role} message:`;
    const annotation = quote.annotation
      ? `\n${zh ? '用户对该引用的批注：' : 'User annotation on this quote:'}\n${quote.annotation.split('\n').map(line => `| ${line}`).join('\n')}`
      : '';
    const prefix = mermaidSyntaxPrefixes[language];
    const detail = quote.diagramFailure === 'syntax' ? quote.diagramSyntax : undefined;
    const diagnostic = quote.diagramFailure ? `\n${diagramFailurePrefix(language, quote.markdown)}${quote.diagramFailure}`
      + (detail ? `\n${prefix.line}${detail.line}` : '')
      + (detail?.hint ? `\n${prefix.hint}${mermaidSyntaxHints[detail.hint][language]}` : '') : '';
    return `${label}\n${quote.markdown.split('\n').map(line => `> ${line}`).join('\n')}${diagnostic}${annotation}`;
  }).join('\n\n');
  const heading = zh ? '以下是用户选取的对话原文，作为本轮回复的参考资料：' : 'The following conversation excerpts were selected by the user as reference for this reply:';
  const reply = draft.trim() ? `${zh ? '用户本轮消息：' : 'Current user message:'}\n${draft}` : '';
  return [heading, context, reply].filter(Boolean).join('\n\n');
}

export function restoreQuotes(sent: readonly ChatQuote[], current: readonly ChatQuote[]) {
  const ids = new Set(current.map(quote => quote.id));
  return [...sent.filter(quote => !ids.has(quote.id)), ...current];
}

// Only unwrap our exact prompt format; ordinary Markdown stays untouched.
export function quotePresentation(text: string) {
  const headings = {
    zh: '以下是用户选取的对话原文，作为本轮回复的参考资料：',
    en: 'The following conversation excerpts were selected by the user as reference for this reply:',
  };
  const language = (Object.keys(headings) as ('zh' | 'en')[])
    .find(key => text.startsWith(`${headings[key]}\n\n`));
  if (!language) return null;
  const lines = text.slice(headings[language].length + 2).split('\n');
  const quotes: ChatQuote[] = [];
  let cursor = 0;
  let draft = '';
  while (cursor < lines.length) {
    const match = language === 'zh'
      ? /^引用 (\d+)，来自此前的(助手|用户)消息：$/.exec(lines[cursor])
      : /^Quote (\d+), from an earlier (assistant|user) message:$/.exec(lines[cursor]);
    if (!match || Number(match[1]) !== quotes.length + 1) return null;
    const role = match[2] === '助手' || match[2] === 'assistant' ? 'assistant' : 'user';
    cursor++;
    const excerpt: string[] = [];
    while (cursor < lines.length && lines[cursor].startsWith('> ')) {
      excerpt.push(lines[cursor++].slice(2));
    }
    if (!excerpt.length) return null;
    const markdown = excerpt.join('\n');
    let diagramFailure: MermaidFailure | undefined;
    let diagramSyntax: MermaidSyntaxDetail | undefined;
    const prefix = diagramFailurePrefix(language, markdown);
    if (lines[cursor]?.startsWith(prefix)) {
      const failure = lines[cursor++].slice(prefix.length);
      if (!isMermaidFailure(failure) || quoteDiagramKind({ markdown }) === 'svg' && failure !== 'render') return null;
      diagramFailure = failure;
    }
    const syntaxPrefix = mermaidSyntaxPrefixes[language];
    if (diagramFailure === 'syntax' && lines[cursor]?.startsWith(syntaxPrefix.line)) {
      const match = /^(`{3,})mermaid\n([\s\S]*)\n\1$/u.exec(markdown);
      if (!match || fencedSelection(match[2], 'mermaid') !== markdown) return null;
      const line = Number(lines[cursor++].slice(syntaxPrefix.line.length));
      let hint: MermaidSyntaxDetail['hint'];
      if (lines[cursor]?.startsWith(syntaxPrefix.hint)) {
        const message = lines[cursor++].slice(syntaxPrefix.hint.length);
        hint = (Object.keys(mermaidSyntaxHints) as NonNullable<MermaidSyntaxDetail['hint']>[])
          .find(key => mermaidSyntaxHints[key][language] === message);
        if (!hint) return null;
      }
      diagramSyntax = parseMermaidSyntaxDetail({ line, hint }, match[2]);
      if (!diagramSyntax) return null;
    }
    let annotation: string | undefined;
    if (lines[cursor] === (language === 'zh' ? '用户对该引用的批注：' : 'User annotation on this quote:')) {
      cursor++;
      const comments: string[] = [];
      while (cursor < lines.length && lines[cursor].startsWith('| ')) comments.push(lines[cursor++].slice(2));
      if (!comments.length) return null;
      annotation = comments.join('\n');
    }
    quotes.push({ id: String(quotes.length), messageIndex: 0, role, text: markdown,
      markdown, startOffset: 0, endOffset: markdown.length, ...(annotation ? { annotation } : {}),
      ...(diagramFailure ? { diagramFailure } : {}), ...(diagramSyntax ? { diagramSyntax } : {}) });
    if (cursor === lines.length) break;
    if (lines[cursor++] !== '') return null;
    if (lines[cursor] === (language === 'zh' ? '用户本轮消息：' : 'Current user message:')) {
      draft = lines.slice(cursor + 1).join('\n');
      break;
    }
  }
  if (!quotes.length || quotePrompt(draft, quotes, language) !== text) return null;
  return { quotes, draft };
}
