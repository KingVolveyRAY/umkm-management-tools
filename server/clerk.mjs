import { createClerkClient } from '@clerk/backend';

export function clerkAuthentication({ publishableKey, secretKey, jwtKey, authorizedParties }) {
  const encoded = publishableKey?.match(/^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/)?.[1];
  if (!encoded || !secretKey || !authorizedParties?.length) return null;
  const frontend = Buffer.from(encoded, 'base64').toString('utf8').match(/^([a-z0-9.-]+)\$$/i)?.[1];
  if (!frontend) return null;
  const issuer = 'https://' + frontend;
  const client = createClerkClient({ publishableKey, secretKey, telemetry: { disabled: true } });

  return {
    publishableKey,
    async authenticate(req) {
      const authorization = req.get('authorization');
      if (!/^Bearer [\w.-]{1,8192}$/i.test(authorization ?? '')) return null;
      try {
        const request = new Request(authorizedParties[0] + '/api/session', { headers: { authorization } });
        const state = await client.authenticateRequest(request, { acceptsToken: 'session_token', authorizedParties, jwtKey });
        if (!state.isSignedIn) return null;
        const { sessionClaims: claims, sessionId, userId } = state.toAuth({ treatPendingAsSignedOut: true });
        if (claims?.iss !== issuer || !authorizedParties.includes(claims.azp) || !sessionId
          || !/^user_[a-z0-9_-]{1,120}$/i.test(userId ?? '')) return null;
        return { id: userId };
      } catch {
        return null;
      }
    },
  };
}
