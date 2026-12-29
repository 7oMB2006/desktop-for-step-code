import type { ExtensionAPI } from '@step-harness/coding-agent';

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
}
