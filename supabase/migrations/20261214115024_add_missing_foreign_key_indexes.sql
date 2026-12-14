CREATE INDEX IF NOT EXISTS clips_map_id_idx ON public.clips (map_id);
CREATE INDEX IF NOT EXISTS clips_user_id_idx ON public.clips (user_id);
CREATE INDEX IF NOT EXISTS comments_clip_id_idx ON public.comments (clip_id);
CREATE INDEX IF NOT EXISTS comments_user_id_idx ON public.comments (user_id);
CREATE INDEX IF NOT EXISTS suggestions_map_id_idx ON public.suggestions (map_id);
CREATE INDEX IF NOT EXISTS suggestions_user_id_idx ON public.suggestions (user_id);
CREATE INDEX IF NOT EXISTS utility_points_map_id_idx ON public.utility_points (map_id);;
