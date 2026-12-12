// Supabase emits SIGNED_IN on refocus and TOKEN_REFRESHED for the same user.
// Neither event represents an account change. Subscribe before restoring so a
// late getSession result cannot overwrite a newer auth event.
export function observeAuthSession(auth, onSession) {
  let disposed = false;
  let revision = 0;
  let userId;
  function accept(session) {
    if (disposed) return;
    const nextUserId = session?.user?.id ?? null;
    const previousUserId = userId;
    const accountChanged = nextUserId !== userId;
    userId = nextUserId;
    onSession(session, accountChanged, previousUserId);
  }
  const { data: { subscription } } = auth.onAuthStateChange((_event, session) => {
    revision++;
    accept(session);
  });
  const initialRevision = revision;
  Promise.resolve().then(() => auth.getSession()).then(({ data, error }) => {
    if (revision === initialRevision) accept(error ? null : data.session);
  }).catch(() => {
    if (revision === initialRevision) accept(null);
  });
  return () => { disposed = true; subscription.unsubscribe(); };
}
