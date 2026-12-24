function supabaseSources(supabaseUrl: string): string[] {
  const { protocol, host, origin } = new URL(supabaseUrl);
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error(`Supabase URL must use http or https, got ${protocol}`);
  }
  // Realtime connects over a websocket on the same host.
  return [origin, `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}`];
}

export function buildCsp(opts: { nonce: string; isDev: boolean; supabaseUrl?: string }): string {
  const { nonce, isDev, supabaseUrl } = opts;
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      // React uses eval in development only, for server error stacks.
      ...(isDev ? ["'unsafe-eval'"] : []),
    ],
    // A nonce would make browsers ignore 'unsafe-inline', so development has no nonce here.
    'style-src': ["'self'", isDev ? "'unsafe-inline'" : `'nonce-${nonce}'`],
    'img-src': ["'self'", 'blob:', 'data:'],
    'font-src': ["'self'"],
    'connect-src': ["'self'", ...(supabaseUrl === undefined ? [] : supabaseSources(supabaseUrl))],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };

  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}
