export const webRemoteCsp = [
  "default-src 'none'",
  "script-src 'self'",
  // @number-flow/react 0.6.2 client shadow stylesheet; verified against the pinned package.
  "style-src 'self' 'sha256-HR6/MuuYfB8aijiNP5MPm3YOR8WqVmL7UkE3Q8OslTs='",
  "font-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');
