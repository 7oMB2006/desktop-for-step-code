const strings = {
  en: {
    workbench: 'Rover workbench', companion: 'Desktop rover', preview: 'Preview',
    paused: 'Paused', roaming: 'Patrolling', pace: 'Preview pace',
    slow: 'Slow', standard: 'Standard', fast: 'Fast',
    greet: 'Greet the rover', dock: 'Park at screen edge', close: 'Close rover',
    controls: 'Desktop rover controls',
    pausePreview: 'Pause preview', resumePreview: 'Resume preview',
    pauseRoaming: 'Pause roaming', resumeRoaming: 'Resume roaming',
    reduced: 'Reduced motion', unavailable: 'Window controls unavailable',
  },
  zh: {
    workbench: '巡游工作台', companion: '桌面巡游员', preview: '预演',
    paused: '已暂停', roaming: '巡游中', pace: '预演速度',
    slow: '慢速', standard: '标准', fast: '快速',
    greet: '向巡游员打招呼', dock: '贴边停靠', close: '关闭巡游员',
    controls: '桌面巡游员控件',
    pausePreview: '暂停预演', resumePreview: '继续预演',
    pauseRoaming: '暂停巡游', resumeRoaming: '继续巡游',
    reduced: '已减少动态效果', unavailable: '窗口控件不可用',
  },
};

const language = /^zh\b/i.test(navigator.language) ? 'zh' : 'en';
export const text = key => strings[language][key];

export function label(element, key) {
  element.setAttribute('aria-label', text(key));
  if (element instanceof HTMLButtonElement) element.title = text(key);
}

export function localize(title) {
  document.documentElement.lang = language;
  document.title = text(title);
  document.querySelectorAll('[data-text]').forEach(element => { element.textContent = text(element.dataset.text); });
  document.querySelectorAll('[data-label]').forEach(element => label(element, element.dataset.label));
}

export function greeting(rover) {
  let reset;
  rover.addEventListener('click', () => {
    clearTimeout(reset);
    rover.dataset.greet = 'true';
    reset = setTimeout(() => { delete rover.dataset.greet; }, 430);
  });
}
