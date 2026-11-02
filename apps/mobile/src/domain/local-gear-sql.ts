/** SQL shared by the runtime store and actual SQLite integration tests. No route blobs are selected. */
export const GEAR_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS local_gear (
  gear_id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
  kind TEXT NOT NULL CHECK(kind IN ('footwear', 'bicycle')),
  prior_distance_meters REAL NOT NULL CHECK(prior_distance_meters >= 0 AND prior_distance_meters <= 1000000000),
  retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0, 1)), created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_local_gear_created ON local_gear(created_at DESC, gear_id DESC);
CREATE TABLE IF NOT EXISTS workout_gear_assignments (
  workout_id TEXT PRIMARY KEY NOT NULL REFERENCES workouts(workout_id) ON DELETE CASCADE,
  gear_id TEXT NOT NULL REFERENCES local_gear(gear_id) ON DELETE CASCADE,
  assigned_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workout_gear_gear ON workout_gear_assignments(gear_id, workout_id);
CREATE TRIGGER IF NOT EXISTS gear_assignment_insert_guard BEFORE INSERT ON workout_gear_assignments BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM workouts w JOIN local_gear g ON g.gear_id = NEW.gear_id
    WHERE w.workout_id = NEW.workout_id AND w.status = 'completed' AND g.retired = 0
      AND ((g.kind = 'footwear' AND w.activity_type IN ('running', 'walking')) OR (g.kind = 'bicycle' AND w.activity_type = 'cycling'))
  ) THEN RAISE(ABORT, 'Gear assignment needs a completed compatible workout and active gear') END;
END;
CREATE TRIGGER IF NOT EXISTS gear_assignment_update_guard BEFORE UPDATE ON workout_gear_assignments BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM workouts w JOIN local_gear g ON g.gear_id = NEW.gear_id
    WHERE w.workout_id = NEW.workout_id AND w.status = 'completed' AND g.retired = 0
      AND ((g.kind = 'footwear' AND w.activity_type IN ('running', 'walking')) OR (g.kind = 'bicycle' AND w.activity_type = 'cycling'))
  ) THEN RAISE(ABORT, 'Gear assignment needs a completed compatible workout and active gear') END;
END;
-- Expo exclusive transactions use a fresh connection. These triggers also
-- guarantee erasure when a deleting connection has foreign_keys disabled.
CREATE TRIGGER IF NOT EXISTS workout_gear_parent_delete AFTER DELETE ON workouts BEGIN
  DELETE FROM workout_gear_assignments WHERE workout_id = OLD.workout_id;
END;
CREATE TRIGGER IF NOT EXISTS workout_gear_gear_delete AFTER DELETE ON local_gear BEGIN
  DELETE FROM workout_gear_assignments WHERE gear_id = OLD.gear_id;
END;
`;

export const GEAR_PAGE_SQL = `
WITH page AS (
  SELECT * FROM local_gear
  WHERE (? IS NULL OR created_at < ? OR (created_at = ? AND gear_id < ?))
  ORDER BY created_at DESC, gear_id DESC LIMIT 21
)
SELECT g.*, COUNT(w.workout_id) AS assigned_count,
  COALESCE(SUM(CASE WHEN w.distance_meters >= 0 AND w.distance_meters <= 1000000000 THEN w.distance_meters ELSE 0 END), 0) AS recorded_meters,
  COALESCE(SUM(CASE WHEN w.workout_id IS NOT NULL AND (w.distance_meters IS NULL OR w.distance_meters < 0 OR w.distance_meters > 1000000000) THEN 1 ELSE 0 END), 0) AS unknown_count
FROM page g
LEFT JOIN workout_gear_assignments a ON a.gear_id = g.gear_id
LEFT JOIN workouts w ON w.workout_id = a.workout_id AND w.status = 'completed'
  AND ((g.kind = 'footwear' AND w.activity_type IN ('running', 'walking')) OR (g.kind = 'bicycle' AND w.activity_type = 'cycling'))
GROUP BY g.gear_id ORDER BY g.created_at DESC, g.gear_id DESC
`;

export const GEAR_ASSIGN_SQL = `
INSERT INTO workout_gear_assignments(workout_id, gear_id, assigned_at)
VALUES (?, ?, ?)
ON CONFLICT(workout_id) DO UPDATE SET gear_id = excluded.gear_id, assigned_at = excluded.assigned_at
`;

export const GEAR_WORKOUT_PAGE_SQL = `
SELECT w.workout_id, w.started_at, w.activity_type, w.distance_meters,
  a.gear_id, g.name AS gear_name
FROM workouts w
LEFT JOIN workout_gear_assignments a ON a.workout_id = w.workout_id
LEFT JOIN local_gear g ON g.gear_id = a.gear_id
WHERE w.status = 'completed'
  AND ((? = 'footwear' AND w.activity_type IN ('running', 'walking')) OR (? = 'bicycle' AND w.activity_type = 'cycling'))
  AND (? IS NULL OR w.started_at < ? OR (w.started_at = ? AND w.workout_id < ?))
ORDER BY w.started_at DESC, w.workout_id DESC LIMIT 21
`;
