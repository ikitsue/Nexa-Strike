-- Add competitive and wingman maps if not present
INSERT INTO maps (name)
SELECT 'Boulder' WHERE NOT EXISTS (SELECT 1 FROM maps WHERE lower(name) = lower('Boulder'));
INSERT INTO maps (name)
SELECT 'Fachwerk' WHERE NOT EXISTS (SELECT 1 FROM maps WHERE lower(name) = lower('Fachwerk'));
INSERT INTO maps (name)
SELECT 'Shelter' WHERE NOT EXISTS (SELECT 1 FROM maps WHERE lower(name) = lower('Shelter'));
INSERT INTO maps (name)
SELECT 'El Dorado Wingman' WHERE NOT EXISTS (SELECT 1 FROM maps WHERE lower(name) = lower('El Dorado Wingman'));
INSERT INTO maps (name)
SELECT 'Debris Wingman' WHERE NOT EXISTS (SELECT 1 FROM maps WHERE lower(name) = lower('Debris Wingman'));
;
