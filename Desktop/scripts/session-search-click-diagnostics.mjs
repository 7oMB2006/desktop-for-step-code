const sessionSearchTarget = '.workspace-tree [data-reorder-id="search-alpha"] > button';

function computedState(selector) {
  const target = document.querySelector(selector);
  const describe = element => ({
    tag: element.localName,
    role: ['app', 'sidebar', 'workspace-tree', 'pinned-projects', 'workspace-group',
      'workspace-disclosure', 'workspace-sessions', 'session-row', 'sidebar-backdrop']
      .find(name => element.classList.contains(name)),
    target: element === target,
  });
  const state = { viewport: [innerWidth, innerHeight], documentVisibility: document.visibilityState,
    compact: Boolean(document.querySelector('.app.sidebar-compact')),
    sidebarHidden: Boolean(document.querySelector('.app.sidebar-hidden')),
    sidebarExpanded: document.querySelector('.window-sidebar-toggle')?.getAttribute('aria-expanded') === 'true',
    searchExpanded: document.querySelector('.sidebar-search-toggle')?.getAttribute('aria-expanded') === 'true',
    ancestors: [], hits: [] };
  if (!target) return state;
  const { x, y, width, height } = target.getBoundingClientRect();
  state.rect = [x, y, width, height].map(Math.round);
  state.hits = document.elementsFromPoint(x + width / 2, y + height / 2).slice(0, 6).map(describe);
  for (let node = target; node && state.ancestors.length < 12; node = node.parentElement) {
    const { visibility, display, pointerEvents, transitionProperty, transitionDuration, transitionDelay } = getComputedStyle(node);
    state.ancestors.push({ ...describe(node), visibility, display, pointerEvents,
      inert: node.hasAttribute('inert'), hidden: node.getAttribute('aria-hidden') === 'true',
      transition: [transitionProperty, transitionDuration, transitionDelay].map(value => value.slice(0, 80)),
      motion: node.getAnimations().slice(0, 4).map(animation => ({
        property: animation.transitionProperty?.slice(0, 40), state: animation.playState,
        progress: animation.effect?.getComputedTiming().progress,
      })),
    });
  }
  return state;
}

const cssKeywords = new Set(['visible', 'hidden', 'collapse', 'initial', 'inherit', 'unset', 'revert', 'revert-layer']);

function matchedVisibility(entry) {
  const matches = [];
  const append = (style, origin, selectorIndexes = []) => {
    for (const property of style?.cssProperties ?? []) {
      if (!['visibility', 'all'].includes(property.name) || property.disabled || property.parsedOk === false) continue;
      const range = property.range ?? style.range;
      matches.push({ property: property.name, value: cssKeywords.has(property.value) ? property.value : 'other',
        important: Boolean(property.important), origin, selectorIndexes: selectorIndexes.slice(0, 4),
        sheet: style.styleSheetId, line: range?.startLine, column: range?.startColumn });
    }
  };
  // CDP lists matched rules in cascade order; inline styles are separate.
  for (const { rule, matchingSelectors } of entry.matchedCSSRules ?? [])
    append(rule.style, rule.origin, matchingSelectors);
  append(entry.inlineStyle, 'inline');
  return matches.slice(-6);
}

// Only run renderer reads after the original click has failed. A stalled
// renderer or CDP session must not replace that failure or block shutdown.
export async function clickWithSessionSearchDiagnostics(page, click, timeline, {
  timeoutMs = 2000, log = console.error,
} = {}) {
  const started = performance.now();
  try { await click(); } catch (error) {
    const sample = { timeline, clickElapsedMs: Math.round(performance.now() - started), status: 'timeout' };
    let timer;
    let session;
    let expired = false;
    try {
      const collect = async () => {
        sample.computed = await page.evaluate(computedState, sessionSearchTarget);
        if (expired) return;
        try {
          session = await page.context().newCDPSession(page);
          if (expired) return;
          await session.send('DOM.enable');
          if (expired) return;
          await session.send('CSS.enable');
          if (expired) return;
          const { root } = await session.send('DOM.getDocument', { depth: 0 });
          if (expired) return;
          const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: sessionSearchTarget });
          if (expired) return;
          if (!nodeId) { sample.status = 'target-missing'; return; }
          const matched = await session.send('CSS.getMatchedStylesForNode', { nodeId });
          if (expired) return;
          sample.matched = [matched, ...(matched.inherited ?? []).slice(0, 11)].map(matchedVisibility);
          sample.status = 'complete';
        } finally {
          const activeSession = session;
          session = undefined;
          if (activeSession) void activeSession.detach().catch(() => {});
        }
      };
      await Promise.race([
        collect().catch(() => { if (!expired) sample.status = 'unavailable'; }),
        new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); }),
      ]);
    } finally {
      expired = true;
      clearTimeout(timer);
      const activeSession = session;
      session = undefined;
      if (activeSession) void Promise.resolve().then(() => activeSession.detach()).catch(() => {});
      try { log(`Session search narrow right-click diagnostics: ${JSON.stringify(sample)}`); } catch {}
    }
    throw error;
  }
}
