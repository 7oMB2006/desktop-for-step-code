import { randomUUID } from 'node:crypto';

// Persist the original Goal turn without installing Desktop's local session bridge.
export default function registerGoalInput(pi) {
  if (process.env.STEPCODE_SUBAGENT_CHILD === '1') return;
  pi.registerCommand('_desktop_goal_input', {
    description: 'Desktop internal Goal input',
    handler: async (args, ctx) => {
      const { message, images = [] } = JSON.parse(args);
      if (!ctx.isIdle() || typeof message !== 'string' || !message.trim() || message.length > 16000
        || !Array.isArray(images) || images.length > 10 || images.some(image => image.type !== 'image'
          || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType)
          || typeof image.data !== 'string' || image.data.length > 14000000)) throw new Error('Invalid Goal input');
      pi.sendMessage({ customType: 'desktop-goal-input', display: true,
        details: { desktopGoalInputId: randomUUID() }, content: [{ type: 'text', text: message }, ...images] });
    },
  });
}
