// server/notifications.js — PostQueue v2
// All notifications now include the Instagram profile handle.

'use strict';

const fetch  = (...a) => import('node-fetch').then(({ default: f }) => f(...a));
const logger = require('./logger');

async function sendTelegram(message) {
  const token  = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML' }),
    });
  } catch (e) {
    logger.warn(`Telegram notification failed: ${e.message}`);
  }
}

async function sendDiscord(message, color = 0x22c55e) {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [{
          description: message,
          color,
          timestamp:   new Date().toISOString(),
          footer:      { text: 'PostQueue' },
        }],
      }),
    });
  } catch (e) {
    logger.warn(`Discord notification failed: ${e.message}`);
  }
}

// handle = '@myskinvilena' or 'profile#2' — always included in messages

async function sendNotification(type, item, result, handle = '') {
  const name    = item.name || item.id;
  const profile = handle ? `\nProfile: ${handle}` : '';

  if (type === 'success') {
    const retryNote = item.retry_count > 1 ? ` (after ${item.retry_count} attempts)` : '';
    const tg  = `✅ <b>Reel posted${retryNote}</b>${profile}\nVideo: ${name}\nIG ID: ${result.postId}`;
    const dsc = `✅ **Reel posted${retryNote}**${profile.replace(/\n/g, '\n')}\nVideo: ${name}\nIG ID: \`${result.postId}\``;
    await sendTelegram(tg);
    await sendDiscord(dsc, 0x22c55e);
  } else {
    const attempt  = item.retry_count || 1;
    const maxRetry = 3;
    const retryInfo = attempt < maxRetry
      ? `\nRetry: ${attempt}/${maxRetry}`
      : `\nFinal failure after ${maxRetry} attempts`;
    const tg  = `❌ <b>Reel failed</b>${profile}\nVideo: ${name}\nReason: ${result.error}${retryInfo}`;
    const dsc = `❌ **Reel failed**${profile.replace(/\n/g, '\n')}\nVideo: ${name}\nReason: ${result.error}${retryInfo}`;
    await sendTelegram(tg);
    await sendDiscord(dsc, 0xe24b4a);
  }
}

async function sendTokenExpiryWarning(profileName, handle, daysLeft) {
  const urgency = daysLeft <= 2 ? '🚨' : '⚠️';
  const tg  = `${urgency} <b>Instagram Token Expiry</b>\nProfile: ${handle}\nExpires in <b>${daysLeft} day${daysLeft !== 1 ? 's' : ''}</b>.\nRenew via PostQueue → Profiles → Manage.`;
  const dsc = `${urgency} **Instagram Token Expiry**\nProfile: ${handle}\nExpires in **${daysLeft} day${daysLeft !== 1 ? 's' : ''}**.\nRenew via PostQueue → Profiles → Manage.`;
  await sendTelegram(tg);
  await sendDiscord(dsc, daysLeft <= 2 ? 0xe24b4a : 0xf59e0b);
}

module.exports = { sendNotification, sendTokenExpiryWarning };
