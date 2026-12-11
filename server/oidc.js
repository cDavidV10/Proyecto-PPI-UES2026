import { randomBytes, createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { getRedisClient } from './redis.js';
const random = () => randomBytes(32).toString('base64url');
export const oidcEnabled = () => Boolean(process.env.OIDC_ISSUER);
function config() {
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: client, OIDC_CLIENT_SECRET: envSecret, OIDC_REDIRECT_URI: redirect, IDP_CA_CERT_PATH: ca } = process.env;
  const secret = process.env.OIDC_CLIENT_SECRET_FILE ? readFileSync(process.env.OIDC_CLIENT_SECRET_FILE, 'utf8').trim() : envSecret;
  if (!issuer || !client || !secret || !redirect || !ca) throw Error('OIDC incompleto');
  return { issuer, client, secret, redirect, ca: readFileSync(ca) };
}
function request(url, c, body, headers = {}) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.origin !== new URL(c.issuer).origin) throw Error('Endpoint OIDC no autorizado');
  return new Promise((resolve, reject) => {
    const req = https.request(target, { ca: c.ca, method: body ? 'POST' : 'GET', headers: { Accept: 'application/json', ...headers, ...(body ? {'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(body)} : {}) } }, res => {
      let data = ''; res.setEncoding('utf8'); res.on('data', chunk => { data += chunk; if(data.length > 1000000) req.destroy(Error('Respuesta excesiva')); });
      res.on('error', reject); res.on('end', () => { try { if(res.statusCode !== 200) throw Error('Respuesta IdP '+res.statusCode+' en '+target.pathname); resolve(JSON.parse(data)); } catch(e) { reject(e); } });
    }); req.setTimeout(10000, () => req.destroy(Error('Timeout IdP'))); req.on('error', reject); req.end(body);
  });
}
async function discovery(c) {
  const d = await request(c.issuer.replace(/\/$/, '')+'/.well-known/openid-configuration', c);
  if(d.issuer !== c.issuer) throw Error('Issuer incorrecto');
  return d;
}
export async function beginOidc(res) {
  const c = config(), d = await discovery(c), redis = getRedisClient();
  if(!redis) throw Error('Redis no disponible');
  // El state aleatorio se conserva en Redis y se consume una sola vez.
  // PKCE vincula el código al inicio de sesión; no dependemos de una cookie
  // adicional que puede perderse si el usuario inicia con una URL y vuelve
  // por el host canónico registrado en Campus.
  const state = random(), nonce = random(), verifier = random();
  await redis.set('oidc:'+state, JSON.stringify({nonce, verifier}), {EX:600});
  const url = new URL(d.authorization_endpoint);
  if(url.protocol !== 'https:' || url.origin !== new URL(c.issuer).origin) throw Error('Endpoint inválido');
  for(const [k,v] of Object.entries({response_type:'code',client_id:c.client,redirect_uri:c.redirect,scope:'openid profile email',state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'})) url.searchParams.set(k,v);
  // Solicitar una nueva autenticacion para permitir cambiar de cuenta.
  url.searchParams.set('prompt', 'login');
  res.redirect(303,url.href);
}
export async function finishOidc(req,res) {
  const c = config(), redis = getRedisClient(), {state,code} = req.query;
  if (req.query.error) throw Error('Campus rechazó la autorización');
  if(!redis || typeof state !== 'string' || !/^[\w-]{43}$/.test(state) || typeof code !== 'string') throw Error('Callback inválido');
  const raw = await redis.getDel('oidc:'+state);
  if(!raw) throw Error('Estado expirado o ya utilizado');
  const tx = JSON.parse(raw);
  if(typeof tx.nonce !== 'string' || typeof tx.verifier !== 'string') throw Error('Transacción OIDC inválida');
  const d = await discovery(c);
  const params = new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:c.redirect,code_verifier:tx.verifier});
  const methods = d.token_endpoint_auth_methods_supported || ['client_secret_basic'];
  const method = process.env.OIDC_TOKEN_AUTH_METHOD || (methods.includes('client_secret_basic') ? 'client_secret_basic' : 'client_secret_post');
  const headers = {};
  if(method === 'client_secret_basic' && methods.includes(method)) { const enc = x=>new URLSearchParams({x}).toString().slice(2); headers.Authorization='Basic '+Buffer.from(enc(c.client)+':'+enc(c.secret)).toString('base64'); }
  else if(method === 'client_secret_post' && methods.includes(method)) {params.set('client_id',c.client);params.set('client_secret',c.secret);} else throw Error('Método de cliente no soportado');
  const tokens = await request(d.token_endpoint,c,params.toString(),headers);
  const parts = String(tokens.id_token || '').split('.'); if(parts.length !== 3) throw Error('ID token inválido');
  const [h,p,s] = parts, header = JSON.parse(Buffer.from(h,'base64url')), claims = JSON.parse(Buffer.from(p,'base64url'));
  if(header.alg !== 'RS256') throw Error('Algoritmo no soportado');
  const jwks = await request(d.jwks_uri,c); const key = jwks.keys.find(k=>k.kid===header.kid && k.kty==='RSA' && (!k.use || k.use==='sig'));
  if(!key || !verify('RSA-SHA256',Buffer.from(h+'.'+p),createPublicKey({key,format:'jwk'}),Buffer.from(s,'base64url'))) throw Error('Firma inválida');
  const now = Math.floor(Date.now()/1000), aud = Array.isArray(claims.aud)?claims.aud:[claims.aud];
  if(claims.iss!==c.issuer || !aud.includes(c.client) || ((aud.length>1 || claims.azp!==undefined) && claims.azp!==c.client) || claims.nonce!==tx.nonce || !Number.isFinite(claims.exp) || claims.exp<=now || !Number.isFinite(claims.iat) || claims.iat>now+60 || (claims.nbf!==undefined && claims.nbf>now) || !claims.sub) throw Error('Claims inválidos');
  let profile = claims;
  if(d.userinfo_endpoint && tokens.access_token) { const info = await request(d.userinfo_endpoint,c,null,{Authorization:'Bearer '+tokens.access_token}); if(info.sub!==claims.sub) throw Error('Subject inválido'); profile={...claims,...info}; }
  // Solo atributos del proveedor validado; userinfo debe tener el mismo sub.
  if(claims.email_verified === false || profile.email_verified === false) throw Error('Correo no verificado');
  if (profile.activo === false || String(profile.estado || 'ACTIVO').toUpperCase() !== 'ACTIVO') throw Error('Usuario inactivo');
  const admin = process.env.OIDC_ADMIN_ROLE || 'G07_ADMIN_MENSAJERIA';
  const roles = [claims.roles, infoRoles(profile), claims.rol, profile.rol, claims.role, profile.role].flat().filter(x=>typeof x==='string');
  return {
    issuer: claims.iss,
    sub: claims.sub,
    admin: roles.includes(admin),
    email: profile.email,
    emailVerified: profile.email_verified === true,
    emailVerificationDenied: profile.email_verified === false,
    name: profile.name || profile.nombre_completo,
    carnet: profile.carnet,
    roles,
    // Se conservan únicamente los claims solicitados para inspección; nunca el JWT original.
    oidcClaims: { sub: claims.sub, iss: claims.iss, exp: claims.exp, roles },
  };
}
function infoRoles(profile) { return profile.roles; }
