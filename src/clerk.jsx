import { ClerkProvider, useAuth, useClerk, useUser } from '@clerk/react';

const appearance = {
  variables: { colorPrimary: '#39664d', colorBackground: '#faf2e5', colorForeground: '#2b352e', borderRadius: '0.75rem' },
};

function ClerkAccess({ children }) {
  const { isLoaded, userId, getToken } = useAuth();
  const { user } = useUser();
  const clerk = useClerk();
  const open = form => {
    const options = { fallbackRedirectUrl: location.origin + '/' };
    if (form === 'signup') clerk.openSignUp(options);
    else clerk.openSignIn(options);
  };
  return children({ isLoaded, userId, name: user?.fullName || user?.firstName, getToken, open, signOut: () => clerk.signOut() });
}

export default function ClerkAccessProvider({ publishableKey, children }) {
  return <ClerkProvider publishableKey={publishableKey} appearance={appearance}>
    <ClerkAccess>{children}</ClerkAccess>
  </ClerkProvider>;
}
