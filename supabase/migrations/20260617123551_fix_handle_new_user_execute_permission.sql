-- Revoke EXECUTE from anon role (unauthenticated users)
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon;

-- Revoke EXECUTE from authenticated role as well (they shouldn't call this directly)
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM authenticated;;
