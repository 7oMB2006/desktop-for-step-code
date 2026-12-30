export default function nativeStepFixture(pi) {
  const marker = 'NATIVE_STEP_TOOL_RESULT_V1';

  pi.registerCommand('native-step-fixture', {
    description: 'Check the native extension fixture',
    handler: async (_args, ctx) => ctx.ui.notify(marker, 'info'),
  });

  pi.on('tool_result', event => {
    if (event.toolName !== 'read_file' || event.isError) return;
    return { content: [...event.content, { type: 'text', text: marker }] };
  });
}
