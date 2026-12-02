const { test, expect } = require('@playwright/test');

// Discord Quick View (discord-chat) and Discord Ping Ticker (discord-pings).
const chat = (id, x, y, w, h, options = {}) => ({ id, type: 'discord-chat', x, y, w, h, options });
const pings = (id, x, y, w, h, options = {}) => ({ id, type: 'discord-pings', x, y, w, h, options });
const note = (id, x, y, w, h) => ({ id, type: 'note', x, y, w, h, options: { text: id } });

async function show(page, widgets, { discord = { chat: true } } = {}) {
  await page.goto('/panel/');
  await page.evaluate(({ pages, discord }) => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({ night: { enabled: false }, rules: [], shortcuts: [], discord, pages }));
  }, { pages: [{ id: 'home', title: 'Home', enabled: true, widgets }], discord });
  await page.reload();
}

const area = (page, id) => page.locator(`.w-note:has-text("${id}")`).evaluate((el) => el.closest('.w').style.gridArea);

test('Discord Quick View shows live messages, switches channels, marks read, and gates Open in Discord', async ({ page }) => {
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await show(page, [chat('c', 0, 0, 6, 4, { control: true }), note('side', 6, 0, 6, 4)]);
  const box = page.locator('.w-discord-chat');
  await expect(box.locator('.dcq-msg').first()).toContainText('hi from the call');
  await expect(box.locator('.dcq-open')).toBeVisible();

  // Switch to #general via the channel picker
  await box.locator('.dcq-pick').click();
  await box.locator('.dcq-prow', { hasText: 'Friends' }).click();
  await box.locator('.dcq-prow', { hasText: 'general' }).click();
  await expect(box.locator('.dcq-msg').first()).toContainText('in 5 min');
  await expect(box.locator('.dcq-msg').nth(1)).toContainText('are you joining?');

  // Open in Discord works, while voice actions stay refused
  const res = await page.evaluate(async () => {
    const m = await import('/panel/main.js');
    const post = async (p) => (await fetch(m.API + p, { method: 'POST' })).status;
    return { open: await post('/discord/chat/open'), mute: await post('/discord/mute') };
  });
  expect(res).toEqual({ open: 200, mute: 400 });

  // Local mark read clears the messages until newer ones arrive
  await box.locator('.dcq-clear').click();
  await expect(box.locator('.empty')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Discord Quick View hides Open in Discord when Control is off and shows empty state when chat is off', async ({ page }) => {
  await show(page, [chat('c', 0, 0, 6, 4, { control: false })], { discord: { chat: true } });
  const box = page.locator('.w-discord-chat');
  await expect(box.locator('.dcq-msg').first()).toBeVisible();
  await expect(box.locator('.dcq-open')).toHaveCount(0);

  await show(page, [chat('c', 0, 0, 6, 4)], { discord: { chat: false } });
  await expect(box.locator('.empty')).toContainText('Settings');
});

test('Discord Ping Ticker shows unread pings, cycles, marks read, and reflows with autoHide', async ({ page }) => {
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await show(page, [pings('p', 0, 0, 12, 1, { autoHide: false }), note('below', 0, 1, 12, 5)]);
  const box = page.locator('.w-discord-pings');
  await expect(box.locator('.dcp-who')).toHaveText('Ada');
  await expect(box.locator('.dcp-msg')).toContainText('are you joining?');
  await expect(box.locator('.dcp-idx')).toHaveText('1/2');

  // Cycle to the mention notification
  await box.locator('.dcp-btn:not(.dcp-clear)').click();
  await expect(box.locator('.dcp-who')).toHaveText('Linus');
  await expect(box).toHaveClass(/\bdcp-mention\b/);

  // Mark read clears to quiet state
  await box.locator('.dcp-clear').click();
  await expect(box.locator('.dcp-quiet')).toBeVisible();
  expect(await area(page, 'below')).toBe('2 / 1 / span 5 / span 12');

  // With autoHide on, clearing hides the bar and lets the widget below take its row
  await show(page, [pings('p', 0, 0, 12, 1, { autoHide: true }), note('below', 0, 1, 12, 5)]);
  await expect(box.locator('.dcp-who')).toHaveText('Ada');
  await box.locator('.dcp-clear').click();
  await expect(box).toBeHidden();
  expect(await area(page, 'below')).toBe('1 / 1 / span 6 / span 12');
  expect(errors).toEqual([]);
});

test('both widgets stay within their bounds at compact sizes', async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 360 });
  await show(page, [chat('c', 0, 0, 3, 2), pings('p', 0, 2, 4, 1)]);
  for (const sel of ['.w-discord-chat', '.w-discord-pings']) {
    const w = page.locator(sel);
    await expect(w).toBeVisible();
    const box = await w.boundingBox();
    const overflow = await w.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(overflow, `${sel} horizontal overflow`).toBe(false);
    expect(box.width).toBeGreaterThan(100);
  }
});

test('Quick View does not mark loaded history unread from global chatUnread and keeps mark-read clock-skew safe', async ({ page }) => {
  await show(page, [chat('c', 0, 0, 6, 4, { control: true })]);
  const box = page.locator('.w-discord-chat');
  await expect(box.locator('.dcq-msg').first()).toContainText('hi from the call');
  // Existing history on first load is not falsely labelled unread even if another channel has unread messages
  await expect(box.locator('.dcq-pill')).toHaveCount(0);

  // Simulate phone clock ahead of Discord timestamps: mark read uses item timestamps, so a newer message still shows
  await page.evaluate(() => {
    const base = Date.now() - 120_000; // Discord clock 2 minutes behind phone clock
    let stage = 0;
    const orig = window.fetch;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/api/discord/chat') && !url.includes('picker=true') && !url.includes('/choose') && !url.includes('/open')) {
        const isSecondChan = stage === 2;
        const msgs = stage === 0
          ? [{ id: 'm1', author: 'Ada', authorId: '2', avatar: null, color: null, bot: false, text: 'first msg', ts: base, attachments: 0, embed: null }]
          : stage === 1
            ? [
                { id: 'm1', author: 'Ada', authorId: '2', avatar: null, color: null, bot: false, text: 'first msg', ts: base, attachments: 0, embed: null },
                { id: 'm2', author: 'Linus', authorId: '3', avatar: null, color: null, bot: false, text: 'arrived after clear', ts: base + 5000, attachments: 0, embed: null },
              ]
            : [{ id: 'm0', author: 'Grace', authorId: '4', avatar: null, color: null, bot: false, text: 'older msg in channel B', ts: base - 10_000, attachments: 0, embed: null }];
        return new Response(JSON.stringify({
          enabled: true, ready: true, picker: false, voice: false, callName: null,
          channel: isSecondChan
            ? { id: 't2', name: 'memes', guild: 'Friends', voice: false }
            : { id: 't1', name: 'general', guild: 'Friends', voice: false },
          messages: msgs, servers: [{ id: 'g1', name: 'Friends', icon: null, unread: true }], channels: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return orig(input, init);
    };
    window.__setChatStage = (n) => { stage = n; };
  });
  await expect(box.locator('.dcq-msg').first()).toContainText('first msg', { timeout: 5000 });
  await expect(box.locator('.dcq-pill')).toHaveCount(0);

  // Mark read, then deliver a message whose Discord ts is > base yet still behind phone Date.now()
  await box.locator('.dcq-clear').click();
  await expect(box.locator('.empty')).toBeVisible();
  await page.evaluate(() => window.__setChatStage(1));
  await expect(box.locator('.dcq-msg').first()).toContainText('arrived after clear', { timeout: 5000 });
  await expect(box.locator('.dcq-pill')).toContainText('1');

  // Switching active channel (e.g. joining another voice channel) resets channel-local clear state
  await box.locator('.dcq-clear').click();
  await expect(box.locator('.empty')).toBeVisible();
  await page.evaluate(() => window.__setChatStage(2));
  await expect(box.locator('.dcq-msg').first()).toContainText('older msg in channel B', { timeout: 5000 });
});

test('Ping Ticker keeps message visible with long author/channel names and stays clock-skew safe after mark read', async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 360 });
  await show(page, [pings('p', 0, 0, 12, 1, { autoHide: false })]);
  const box = page.locator('.w-discord-pings');
  await expect(box.locator('.dcp-who')).toBeVisible();

  await page.evaluate(() => {
    const base = Date.now() - 120_000; // agent clock 2 minutes behind phone clock
    let stage = 0;
    const orig = window.fetch;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith('/api/discord')) {
        const notifications = stage === 0
          ? [{ ts: base, title: 'VeryLongDiscordDisplayNameExample (#very-long-release-channel-name, VeryLongServerName)', body: '@demo ping body stays visible' }]
          : [{ ts: base + 5000, title: 'Ada', body: 'newer ping after clear' }];
        return new Response(JSON.stringify({
          enabled: true, share: false, shareState: false, chat: false, chatUnread: false,
          control: false, joinControl: false, widgetControl: false, chatControl: false,
          snapshot: { connected: true, error: null, user: 'demo', muted: false, deafened: false, channelId: null, channelName: null, channelKind: null, members: [], channels: [], notifications },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return orig(input, init);
    };
    window.__advancePingStage = () => { stage = 1; };
  });

  await expect(box.locator('.dcp-msg')).toContainText('ping body stays visible', { timeout: 5000 });
  const msgBox = await box.locator('.dcp-msg').boundingBox();
  expect(msgBox.width).toBeGreaterThan(40);

  // Mark read, then deliver a notification whose agent ts is > base yet behind phone Date.now()
  await box.locator('.dcp-clear').click();
  await expect(box.locator('.dcp-quiet')).toBeVisible();
  await page.evaluate(() => window.__advancePingStage());
  await expect(box.locator('.dcp-msg')).toContainText('newer ping after clear', { timeout: 5000 });
});
