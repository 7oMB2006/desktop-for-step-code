import type { ExtensionAPI } from '@step-harness/coding-agent';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

export const nativeStepChildRecord = 'fixture Windows child.json';

export default function nativeStepPackageFixture(pi: ExtensionAPI) {
  pi.on('tool_result', event => {
    if (event.toolName !== 'read_file' || event.isError) return;
    return { content: [...event.content, { type: 'text', text: 'NATIVE_STEP_PACKAGE_TOOL_RESULT' }] };
  });

  pi.registerCommand('native-step-fixture-confirm', {
    description: 'Check a native extension confirmation',
    handler: async (_args, ctx) => {
      const confirmed = await ctx.ui.confirm('Native fixture confirmation', 'Return the selected response to this fixture.');
      ctx.ui.notify(confirmed ? 'NATIVE_STEP_CONFIRM_ACCEPTED' : 'NATIVE_STEP_CONFIRM_DECLINED', 'info');
    },
  });

  pi.registerCommand('native-step-fixture-child', {
    description: 'Start a bounded synthetic child for Windows Job retirement verification',
    handler: async (_args, ctx) => {
      if (process.platform !== 'win32') return;
      // The child must still be alive when Desktop quits. Its own timer only
      // bounds leakage on an unsuccessful test.
      const script = 'require("node:fs").writeFileSync(process.argv[1], JSON.stringify({ pid: process.pid, parent: process.ppid }), { flag: "wx" }); setTimeout(() => {}, 180000);';
      const child = spawn(process.execPath, ['-e', script, join(ctx.cwd, nativeStepChildRecord)],
        { cwd: ctx.cwd, windowsHide: true, stdio: 'ignore' });
      await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      child.unref();
    },
  });
}
