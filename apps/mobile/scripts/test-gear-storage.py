#!/usr/bin/env python3
"""Run the runtime gear SQL on real SQLite, including FK-disabled deletion connections."""
import re
import sqlite3
import time
import unittest
from pathlib import Path

SOURCE = (Path(__file__).resolve().parents[1] / "src/domain/local-gear-sql.ts").read_text()
SQL = dict(re.findall(r"export const (\w+) = `([\s\S]*?)`;", SOURCE))


class GearStorageTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
          PRAGMA foreign_keys = OFF;
          CREATE TABLE workouts(workout_id TEXT PRIMARY KEY, started_at TEXT, status TEXT, activity_type TEXT, distance_meters REAL);
          CREATE INDEX idx_workouts_status ON workouts(status, started_at DESC);
        """)
        self.db.executescript(SQL["GEAR_SCHEMA_SQL"])
        self.gear("shoes")
        self.workout("run", 5000)

    def tearDown(self):
        self.db.close()

    def gear(self, identity, kind="footwear", prior=0, created=1):
        self.db.execute("INSERT INTO local_gear(gear_id,name,kind,prior_distance_meters,created_at) VALUES (?,?,?,?,?)", (identity, identity, kind, prior, created))

    def workout(self, identity, distance, status="completed", activity="running", started="2026-11-01T00:00:00Z"):
        self.db.execute("INSERT INTO workouts VALUES (?,?,?,?,?)", (identity, started, status, activity, distance))

    def assign(self, workout, gear="shoes"):
        self.db.execute(SQL["GEAR_ASSIGN_SQL"], (workout, gear, 1))

    def summaries(self, before=None):
        values = (None, None, None, None) if before is None else (before[0], before[0], before[0], before[1])
        return [dict(row) for row in self.db.execute(SQL["GEAR_PAGE_SQL"], values)]

    def test_current_canonical_rows_supply_distance_not_an_assignment_cache(self):
        self.assign("run")
        self.assertEqual(self.summaries()[0]["recorded_meters"], 5000)
        self.db.execute("UPDATE workouts SET distance_meters = 5100 WHERE workout_id = 'run'")
        self.assertEqual(self.summaries()[0]["recorded_meters"], 5100)
        self.db.execute("DELETE FROM workouts WHERE workout_id = 'run'")
        self.assertEqual(self.summaries()[0]["recorded_meters"], 0)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM workout_gear_assignments").fetchone()[0], 0)

    def test_deleting_gear_keeps_workout_and_clears_only_its_assignments(self):
        self.gear("other"); self.workout("other-run", 2000)
        self.assign("run"); self.assign("other-run", "other")
        self.db.execute("DELETE FROM local_gear WHERE gear_id = 'shoes'")
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM workouts").fetchone()[0], 2)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM workout_gear_assignments").fetchone()[0], 1)
        self.assertEqual(self.summaries()[0]["recorded_meters"], 2000)

    def test_assignments_are_unique_and_a_move_does_not_double_count(self):
        self.gear("other"); self.assign("run"); self.assign("run"); self.assign("run", "other")
        totals = {r["gear_id"]: r["recorded_meters"] for r in self.summaries()}
        self.assertEqual(totals, {"shoes": 0, "other": 5000})

    def test_live_deleted_incompatible_and_retired_targets_are_rejected(self):
        self.workout("active", 100, "recording"); self.workout("paused", 100, "paused")
        self.workout("bike", 100, activity="cycling")
        for identity in ("active", "paused", "bike", "missing"):
            with self.assertRaises(sqlite3.IntegrityError): self.assign(identity)
        self.assign("run")
        self.db.execute("UPDATE local_gear SET retired = 1 WHERE gear_id = 'shoes'")
        self.assertEqual(self.summaries()[0]["recorded_meters"], 5000)
        with self.assertRaises(sqlite3.IntegrityError): self.assign("run")

    def test_deletion_failure_rolls_back_parent_and_assignment(self):
        self.assign("run"); self.db.commit()
        self.db.executescript("CREATE TRIGGER refuse_assignment_delete BEFORE DELETE ON workout_gear_assignments BEGIN SELECT RAISE(ABORT, 'injected failure'); END;")
        with self.assertRaises(sqlite3.IntegrityError):
            with self.db: self.db.execute("DELETE FROM workouts WHERE workout_id = 'run'")
        self.assertEqual(self.summaries()[0]["recorded_meters"], 5000)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM workouts").fetchone()[0], 1)

    def test_unknown_distance_is_visible_and_prior_use_is_separate(self):
        self.db.execute("UPDATE local_gear SET prior_distance_meters = 50000 WHERE gear_id = 'shoes'")
        self.assign("run"); self.workout("invalid", -10); self.assign("invalid")
        row = self.summaries()[0]
        self.assertEqual(row["prior_distance_meters"], 50000)
        self.assertEqual(row["recorded_meters"], 5000)
        self.assertEqual(row["assigned_count"], 2); self.assertEqual(row["unknown_count"], 1)

    def test_pages_cover_tied_dates_and_ignore_newer_arrivals(self):
        for index in range(50): self.gear(f"gear-{index:03}", created=index // 3 + 10)
        first = self.summaries()[:20]
        self.gear("new", created=1000)
        ids = [r["gear_id"] for r in first]
        before = (first[-1]["created_at"], first[-1]["gear_id"])
        while True:
            page = self.summaries(before)[:20]
            if not page: break
            ids.extend(r["gear_id"] for r in page)
            before = (page[-1]["created_at"], page[-1]["gear_id"])
        self.assertEqual(len(ids), 51); self.assertEqual(len(set(ids)), 51)
        self.assertNotIn("new", ids)

    def test_assignment_picker_and_query_planner_are_bounded(self):
        for index in range(35): self.workout(f"walk-{index:03}", 100, activity="walking")
        self.workout("ride", 100, activity="cycling"); self.workout("active", 100, "recording")
        rows = list(self.db.execute(SQL["GEAR_WORKOUT_PAGE_SQL"], ("footwear", "footwear", None, None, None, None)))
        self.assertEqual(len(rows), 21)
        self.assertTrue(all(r["activity_type"] in ("walking", "running") for r in rows))
        plan = " ".join(str(r[3]) for r in self.db.execute("EXPLAIN QUERY PLAN " + SQL["GEAR_PAGE_SQL"], (None, None, None, None)))
        self.assertIn("idx_workout_gear_gear", plan)
        self.assertNotIn("samples_json", SQL["GEAR_WORKOUT_PAGE_SQL"] + SQL["GEAR_PAGE_SQL"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
