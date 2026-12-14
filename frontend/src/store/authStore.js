import { supabase } from '../lib/supabaseClient';
import { createAuthStore } from './createAuthStore.mjs';

export const useAuthStore = createAuthStore({ supabase });
