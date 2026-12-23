export const quickIcons = ['book', 'review', 'plan', 'terminal', 'skill', 'code', 'test', 'message'] as const;
export type QuickIcon = typeof quickIcons[number];
export interface QuickItem {
  id: string; name: string; text: string; icon: QuickIcon; project: boolean;
  preset?: 'overview' | 'review' | 'plan';
}
export interface QuickList { revision: number; hidden: boolean; items: QuickItem[] }

export function initialQuickList(): QuickList {
  return { revision: 0, hidden: false, items: [
    { id: 'overview', preset: 'overview', icon: 'book', project: false, name: '', text: '' },
    { id: 'review', preset: 'review', icon: 'review', project: false, name: '', text: '' },
    { id: 'plan', preset: 'plan', icon: 'plan', project: false, name: '', text: '' },
  ] };
}

export function localQuickItem(item: QuickItem, zh: boolean): QuickItem {
  if (!item.preset) return item;
  const [name, text] = {
    overview: zh ? ['了解项目', '请梳理当前项目的目录结构、核心模块和运行方式，先不要修改文件。']
      : ['Explore project', 'Explain the project structure, key modules and how to run it. Do not change files.'],
    review: zh ? ['审查改动', '请审查当前未提交的改动，按严重程度列出问题、位置和缺失的测试，先不要改代码。']
      : ['Review changes', 'Review uncommitted changes. List issues by severity, locations and missing tests. Do not edit code.'],
    plan: zh ? ['制定计划', '请先分析需求，列出实施步骤、风险和验收标准，等我确认后再动手。需求：']
      : ['Make a plan', 'Outline implementation steps, risks and acceptance criteria. Wait for confirmation before making changes. Task: '],
  }[item.preset];
  return { ...item, name, text };
}

export function reorderQuickItems(items: QuickItem[], id: string, target: number) {
  const from = items.findIndex(item => item.id === id);
  if (from < 0 || target < 0 || target >= items.length || target === from) return items;
  const next = items.slice();
  next.splice(target, 0, ...next.splice(from, 1));
  return next;
}

export function insertQuickText(draft: string, text: string) {
  if (/^\/\S+$/u.test(text)) return `${text} ${draft}`;
  return draft + (draft && !draft.endsWith('\n') ? '\n' : '') + text;
}
