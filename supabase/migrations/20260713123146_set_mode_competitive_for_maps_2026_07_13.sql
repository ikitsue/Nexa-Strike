-- Set category to 'Mode Competitive' for specific maps
UPDATE maps
SET category = 'Mode Competitive'
WHERE lower(name) IN ('fachwerk','shelter','boulder');
;
