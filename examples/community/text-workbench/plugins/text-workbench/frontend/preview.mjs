import { parseMarkdown } from './vendor/markdown-parser.mjs';

const elements = {
  paragraph: 'p', emphasis: 'em', strong: 'strong', delete: 'del',
  inlineCode: 'code', blockquote: 'blockquote', break: 'br', thematicBreak: 'hr',
  table: 'table', tableCell: 'td',
};

export function markdownPreview(source, document) {
  const text = value => document.createTextNode(value);
  const element = tag => document.createElement(tag);
  const children = (parent, node, depth) => {
    for (const child of node.children ?? []) parent.append(render(child, depth + 1));
    return parent;
  };

  function render(node, depth) {
    if (depth > 96) throw new RangeError('Markdown preview nesting limit');
    switch (node.type) {
      case 'root': return children(document.createDocumentFragment(), node, depth);
      case 'heading': return children(element(`h${node.depth}`), node, depth);
      // Untrusted input is never assigned as HTML, a URL, or a DOM attribute.
      case 'text':
      case 'html': return text(node.value);
      case 'image':
      case 'imageReference': return text(node.alt ?? '');
      case 'code': {
        const code = element('code');
        code.textContent = node.value;
        const pre = element('pre');
        pre.append(code);
        return pre;
      }
      case 'list': {
        const list = element(node.ordered ? 'ol' : 'ul');
        if (node.ordered && node.start != null) list.start = node.start;
        for (const item of node.children) list.append(render({ ...item, spread: node.spread || item.spread }, depth + 1));
        return list;
      }
      case 'listItem': {
        const item = element('li');
        if (typeof node.checked === 'boolean') {
          const check = element('input');
          check.type = 'checkbox';
          check.disabled = true;
          check.checked = node.checked;
          item.className = 'preview-task';
          item.append(check);
        }
        for (const child of node.children) {
          if (!node.spread && child.type === 'paragraph') children(item, child, depth);
          else item.append(render(child, depth + 1));
        }
        return item;
      }
      case 'tableRow': {
        const row = element('tr');
        for (const cell of node.children) row.append(children(element(node.header ? 'th' : 'td'), cell, depth + 1));
        return row;
      }
      case 'table': {
        const table = element('table');
        const head = table.createTHead();
        const body = table.createTBody();
        const [first, ...rows] = node.children;
        if (first) head.append(render({ ...first, header: true }, depth + 1));
        for (const row of rows) body.append(render(row, depth + 1));
        return table;
      }
      case 'footnoteReference': {
        const item = element('sup');
        item.textContent = `[${node.label ?? node.identifier}]`;
        return item;
      }
      case 'footnoteDefinition': {
        const item = element('aside');
        item.append(text(`[${node.label ?? node.identifier}] `));
        return children(item, node, depth);
      }
      default: {
        // Links retain their labels, and definitions without visible content disappear.
        const tag = elements[node.type];
        if (!tag) return children(document.createDocumentFragment(), node, depth);
        const item = element(tag);
        if (node.type === 'inlineCode') item.textContent = node.value;
        return children(item, node, depth);
      }
    }
  }

  return render(parseMarkdown(source), 0);
}
