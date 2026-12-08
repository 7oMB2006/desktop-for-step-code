export function androidLanOrigin(origin: string): boolean {
  const match = /^https:\/\/((?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}):([1-9]\d{0,4})$/.exec(origin);
  if (!match || match[0] !== origin || Number(match[2]) < 1024 || Number(match[2]) > 65535) return false;
  const parts = match[1].split('.').map(Number);
  return parts.every(part => part <= 255) && (parts[0] === 10 || parts[0] === 172
    && parts[1] >= 16 && parts[1] <= 31 || parts[0] === 192 && parts[1] === 168);
}

export function androidPairingQr(origin: string, fingerprint: string, code: string): string | undefined {
  if (!androidLanOrigin(origin) || fingerprint.length !== 95 || !/^(?:[\da-f]{2}:){31}[\da-f]{2}$/i.test(fingerprint)
    || code.length !== 6 || !/^[1-9]\d{5}$/.test(code)) return;
  return `DFSC-ANDROID/1\n${origin}\n${fingerprint.replaceAll(':', '').toUpperCase()}\n${code}`;
}
