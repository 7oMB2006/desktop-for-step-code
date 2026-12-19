import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WebRemoteNetwork } from '../src/web-remote';
import { webRemoteWindowsSource } from './web-remote-network-windows';

function ipv4(value: string) {
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) return undefined;
  const parts = value.split('.').map(Number);
  if (parts.some((part, index) => part > 255 || String(part) !== value.split('.')[index])) return undefined;
  return parts.reduce((result, part) => (result * 256 + part) >>> 0, 0);
}
export function privateIPv4(value: string) {
  const address = ipv4(value);
  return address !== undefined && (value.startsWith('10.') || value.startsWith('192.168.')
    || (address >>> 20) === 0xac1);
}
export function sameWebSubnet(source: string, network: Pick<WebRemoteNetwork, 'address' | 'prefixLength'>) {
  const remote = ipv4(source), local = ipv4(network.address);
  if (remote === undefined || local === undefined || !Number.isInteger(network.prefixLength)
    || network.prefixLength < 8 || network.prefixLength > 30) return false;
  const mask = (0xffffffff << (32 - network.prefixLength)) >>> 0;
  return ((remote & mask) >>> 0) === ((local & mask) >>> 0);
}
export function parseWebRemoteNetworks(value: unknown): WebRemoteNetwork[] {
  const records = Array.isArray(value) ? value : value ? [value] : [];
  const result: WebRemoteNetwork[] = [];
  for (const item of records) {
    if (!item || typeof item !== 'object' || !['Private', 'Public'].includes(item.category)
      || typeof item.address !== 'string' || !privateIPv4(item.address)
      || !Number.isInteger(item.prefixLength) || item.prefixLength < 8 || item.prefixLength > 30
      || !Number.isSafeInteger(item.index) || item.index <= 0 || typeof item.name !== 'string' || !item.name
      || typeof item.profileName !== 'string' || !item.profileName
      || typeof item.profile !== 'string' || !item.profile || item.profile.length > 256) continue;
    const id = `${item.index}:${item.address}`;
    const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '').slice(0, 120);
    const name = clean(item.name), profileName = clean(item.profileName);
    if (!name || !profileName) continue;
    if (!result.some(network => network.id === id)) result.push({
      id, address: item.address, prefixLength: item.prefixLength, name, profileName, category: item.category,
      signature: JSON.stringify([item.index, item.address, item.prefixLength, item.category, item.profile, profileName]),
    });
  }
  return result;
}

const query = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$source = @'
${webRemoteWindowsSource}
'@
Add-Type -TypeDefinition $source
$rows = @([DesktopWebRemoteNetwork]::Read())
ConvertTo-Json -InputObject $rows -Compress
exit 0
`;
export async function webRemoteNetworks(): Promise<WebRemoteNetwork[]> {
  if (process.platform !== 'win32') return [];
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (/^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP)$/i.test(key)) env[key] = value;
  const { stdout } = await promisify(execFile)('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', query],
    { windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024, encoding: 'utf8', env });
  return parseWebRemoteNetworks(JSON.parse(stdout.replace(/^\uFEFF/, '').trim()));
}
