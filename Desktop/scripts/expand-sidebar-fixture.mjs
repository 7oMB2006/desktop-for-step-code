// Navigation and performance fixtures exercise the complete catalog, including offscreen rows.
export async function expandSidebarFixture(page, count) {
  await page.waitForFunction(() => document.querySelector('.session-row') && !document.querySelector('.new-chat')?.disabled,
    undefined, { timeout: 60000 });
  await page.evaluate(async () => {
    for (const group of document.querySelectorAll('.workspace-sessions')) {
      let previous = 0;
      while (group.querySelector('.session-page[data-more=true]')) {
        if (group.childElementCount <= previous) throw new Error('Show more did not reveal sessions');
        previous = group.childElementCount;
        group.querySelector('.session-page').click();
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    }
  });
  await page.waitForFunction(expected => document.querySelectorAll('.session-row').length === expected, count);
}
