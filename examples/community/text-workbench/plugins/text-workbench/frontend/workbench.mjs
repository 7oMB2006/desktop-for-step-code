import { analyzeText, DEFAULTS, MAX_TEXT_LENGTH, prepareList, validateText } from './text.mjs';
import { markdownPreview } from './preview.mjs';

const copy = {
  zh: {
    title: '文本整理台', input: '原文', placeholder: '每行一条待整理文本', options: '整理参数',
    heading: '清单标题', style: '清单格式', bullet: '项目符号', numbered: '编号清单', checklist: '待办清单',
    order: '排列顺序', original: '保持原顺序', ascending: '字符升序', descending: '字符降序',
    limit: '最多条数', deduplicate: '合并重复行', tidy: '整理', clear: '清空',
    result: '结果', view: '结果视图', preview: '预览', source: '原文', markdown: 'Markdown 原文',
    empty: '暂无结果', selectSource: '选中原文', stale: '内容或参数已更改，结果待更新',
    tooLong: '原文超过 16,000 个 UTF-16 单元，未截断。', nul: '原文包含空字符（NUL）。',
    badLimit: '最多条数须为 1 到 200 的整数。', badOptions: '整理参数无效。',
    previewLimited: '无法呈现此结果，已显示 Markdown 原文。',
    summary: (rows, items, removed, omitted) => `${rows} 行原文 · ${items} 项输出 · ${removed} 项去重 · ${omitted} 项省略`,
  },
  en: {
    title: 'Text Workbench', input: 'Input', placeholder: 'One item per line', options: 'List options',
    heading: 'List heading', style: 'List style', bullet: 'Bulleted list', numbered: 'Numbered list', checklist: 'Checklist',
    order: 'Sort order', original: 'Original order', ascending: 'Ascending', descending: 'Descending',
    limit: 'Item limit', deduplicate: 'Merge duplicates', tidy: 'Tidy text', clear: 'Clear',
    result: 'Result', view: 'Result view', preview: 'Preview', source: 'Source', markdown: 'Markdown source',
    empty: 'No result yet', selectSource: 'Select source', stale: 'Input or options changed. Result is out of date.',
    tooLong: 'Input exceeds 16,000 UTF-16 code units. No text was truncated.', nul: 'Input contains a NUL character.',
    badLimit: 'Enter a whole number from 1 to 200.', badOptions: 'Invalid list options.',
    previewLimited: 'Preview unavailable. Showing Markdown source.',
    summary: (rows, items, removed, omitted) => `${rows} input · ${items} output · ${removed} duplicates · ${omitted} omitted`,
  },
};

const get = id => document.getElementById(id);
const editor = get('editor'), input = get('input'), inputCount = get('input-count');
const heading = get('heading'), style = get('style'), order = get('order');
const limit = get('max-items'), deduplicate = get('deduplicate');
const tidy = get('tidy'), clear = get('clear'), language = get('language');
const error = get('editor-error'), status = get('result-status');
const empty = get('result-empty'), preview = get('result-markdown'), source = get('result-source');
const selectSource = get('select-source'), viewButtons = [...document.querySelectorAll('[data-view]')];

heading.value = DEFAULTS.heading;
style.value = DEFAULTS.style;
order.value = DEFAULTS.order;
limit.value = DEFAULTS.max_items;
deduplicate.checked = DEFAULTS.deduplicate;
language.value = navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';

let last;
let view = 'preview';
let submitError;
const messages = () => copy[language.value];
const options = () => ({
  heading: heading.value, style: style.value, order: order.value,
  max_items: limit.valueAsNumber, deduplicate: deduplicate.checked,
});
const isStale = () => last && (input.value !== last.input || JSON.stringify(options()) !== last.options);
const inputProblem = () => input.value.length > MAX_TEXT_LENGTH ? 'tooLong' : input.value.includes('\0') ? 'nul' : '';

function updateStatus() {
  const strings = messages();
  const stale = isStale();
  status.toggleAttribute('data-stale', Boolean(stale));
  status.textContent = !last ? '' : stale ? strings.stale : last.limited ? strings.previewLimited
    : strings.summary(last.rows, last.result.items, last.result.removedDuplicates, last.result.omitted);
}

function updateEditor() {
  const problem = inputProblem();
  const strings = messages();
  input.setAttribute('aria-invalid', String(Boolean(problem)));
  inputCount.toggleAttribute('data-invalid', Boolean(problem));
  const format = new Intl.NumberFormat(document.documentElement.lang);
  inputCount.textContent = `${format.format(input.value.length)} / ${format.format(MAX_TEXT_LENGTH)}`;
  const message = strings[problem || submitError];
  error.hidden = !message;
  if (error.textContent !== (message ?? '')) error.textContent = message ?? '';
  tidy.disabled = !input.value || Boolean(problem);
  clear.disabled = !input.value && !last;
  updateStatus();
}

function show(next) {
  view = next;
  const canShow = Boolean(last);
  empty.hidden = canShow;
  preview.hidden = !canShow || view !== 'preview';
  source.hidden = !canShow || view !== 'source';
  selectSource.hidden = source.hidden;
  for (const button of viewButtons) {
    button.disabled = !canShow || (Boolean(last?.limited) && button.dataset.view === 'preview');
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
}

function localize() {
  const strings = messages();
  document.documentElement.lang = language.value === 'zh' ? 'zh-CN' : 'en';
  document.title = strings.title;
  for (const label of document.querySelectorAll('[data-text]')) label.textContent = strings[label.dataset.text];
  viewButtons[0].parentElement.setAttribute('aria-label', strings.view);
  source.setAttribute('aria-label', strings.markdown);
  input.placeholder = strings.placeholder;
  updateEditor();
}

editor.addEventListener('input', () => {
  submitError = undefined;
  limit.removeAttribute('aria-invalid');
  updateEditor();
});
editor.addEventListener('submit', event => {
  event.preventDefault();
  const values = options();
  let result, text;
  try {
    text = validateText({ text: input.value });
    result = prepareList(text, values);
  } catch {
    submitError = 'badOptions';
    updateEditor();
    return;
  }
  const rows = analyzeText(text).lines;
  let limited = false;
  try {
    preview.replaceChildren(markdownPreview(result.text, document));
  } catch {
    preview.replaceChildren();
    limited = true;
  }
  source.value = result.text;
  last = { input: text, options: JSON.stringify(values), result, rows, limited };
  show(limited ? 'source' : view);
  updateEditor();
});
limit.addEventListener('invalid', () => {
  submitError = 'badLimit';
  limit.setAttribute('aria-invalid', 'true');
  updateEditor();
});
clear.addEventListener('click', () => {
  input.value = '';
  preview.replaceChildren();
  source.value = '';
  last = submitError = undefined;
  limit.removeAttribute('aria-invalid');
  show('preview');
  updateEditor();
  input.focus();
});
for (const button of viewButtons) button.addEventListener('click', () => show(button.dataset.view));
selectSource.addEventListener('click', () => {
  source.focus();
  source.select();
});
language.addEventListener('change', localize);
localize();
show('preview');
