import {createHash} from 'node:crypto';
const digest=s=>"'sha256-"+createHash('sha256').update(s).digest('base64')+"'";
// Hash the exact static inline blocks, allowing the demo to run under a strict CSP.
export function securityHeaders(res,html='') {
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>digest(m[1]));
  const styles=[...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m=>digest(m[1]));
  res.setHeader('Content-Security-Policy',[
    "default-src 'none'","base-uri 'none'","frame-ancestors 'none'","form-action 'self'",
    "connect-src 'self'","img-src 'self'","script-src "+(scripts.join(' ')||"'none'"),
    "style-src "+(styles.join(' ')||"'none'")
  ].join('; '));
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Strict-Transport-Security','max-age=63072000; includeSubDomains');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Permissions-Policy','geolocation=(), camera=(), microphone=()');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
}
