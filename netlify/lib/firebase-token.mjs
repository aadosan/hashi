/**
 * Firebase ID token verification for Netlify Functions, with jose against
 * Google's securetoken JWKS: signature, aud = project id, iss, exp. No Admin SDK.
 */
import { createRemoteJWKSet, jwtVerify } from 'jose';

// https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library
const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const jwks = createRemoteJWKSet(new URL(JWKS_URL));

/**
 * @param {string} token
 * @param {string} projectId
 * @returns {Promise<string>} uid
 */
export async function verifyFirebaseToken(token, projectId) {
  const { payload } = await jwtVerify(token, jwks, {
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
    algorithms: ['RS256'],
  });
  if (typeof payload.sub !== 'string' || payload.sub === '') throw new Error('no subject');
  return payload.sub;
}
