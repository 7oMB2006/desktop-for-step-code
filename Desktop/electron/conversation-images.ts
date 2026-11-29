import { artifactFile } from './artifact-files';
import { readPreview } from './file-previews';
import { conversationImageReference } from '../src/conversation-media';
import { sensitiveDiffPath } from '../src/review-source';
import { localReference } from '../src/turn-artifacts';

export async function readConversationImage(cwd: string, reference: unknown): Promise<string | null> {
  if (typeof reference !== 'string' || !conversationImageReference(reference)
    || sensitiveDiffPath(localReference(reference)!)) return null;
  try {
    const file = await artifactFile(cwd, reference);
    if (!file.exists || !conversationImageReference(file.path) || sensitiveDiffPath(file.path)) return null;
    const preview = await readPreview(file.path);
    return preview.mode === 'image' ? preview.image : null;
  } catch {
    return null;
  }
}
