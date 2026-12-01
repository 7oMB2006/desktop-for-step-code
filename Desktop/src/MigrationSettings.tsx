import type { DesktopBridge } from './contracts';
import { SessionImportSettings } from './SessionImportSettings';

export function MigrationSettings({ bridge, language, onOpen }: { bridge: DesktopBridge; language: string; onOpen(id: string): Promise<void> }) {
  return <section className="migration-settings">
    <SessionImportSettings bridge={bridge} skillBridge={bridge} language={language} onOpen={onOpen}/>
  </section>;
}
