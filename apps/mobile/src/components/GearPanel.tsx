import { memo, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, AppState, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import * as Crypto from "expo-crypto";
import { assignGear, deleteGear, listGear, listGearWorkouts, removeGearAssignment, saveGear, setGearRetired } from "../data/local-gear";
import type { GearCursor, GearWorkout, GearWorkoutCursor } from "../data/local-gear";
import { parsePriorDistanceKm } from "../domain/local-gear";
import type { GearKind, GearSummary } from "../domain/local-gear";
import { buildCalendarTrends } from "../domain/calendar-trends";
import type { CalendarTrendPeriod } from "../domain/calendar-trends";
import type { LocalWorkoutSummary, WorkoutActivityType } from "../types/workout";

const km = (metres: number) => (metres / 1_000).toLocaleString(undefined, { maximumFractionDigits: 2 });
const dateLabel = (value: string) => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString() : "Unknown date";
const sport = (value: string) => value === "running" ? "Run" : value === "walking" ? "Walk" : "Ride";
type Editor = { id: string | null; name: string; kind: GearKind; priorKm: string };

function Button({ title, onPress, disabled = false, destructive = false }: { title: string; onPress: () => void; disabled?: boolean; destructive?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={[styles.button, destructive && styles.destructive, disabled && styles.disabled]}>
    <Text style={[styles.buttonText, destructive && styles.destructiveText]}>{title}</Text>
  </Pressable>;
}

/** Mount only on Progress/Settings; refreshKey is the parent's canonical workout-summary revision/array. */
export const GearPanel = memo(function GearPanel({ refreshKey }: { refreshKey?: unknown }) {
  const [rows, setRows] = useState<GearSummary[]>([]);
  const [before, setBefore] = useState<GearCursor | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedKind, setSelectedKind] = useState<GearKind>("footwear");
  const [workoutBefore, setWorkoutBefore] = useState<GearWorkoutCursor | null>(null);
  const [workouts, setWorkouts] = useState<GearWorkout[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const busy = loading || saving;
  const selected = rows.find((row) => row.id === selectedId);

  useEffect(() => {
    let current = true;
    setLoading(true);
    void Promise.all([listGear(before), selectedId ? listGearWorkouts(selectedKind, workoutBefore) : Promise.resolve([])]).then(([gearRows, workoutRows]) => {
      if (current) { setRows(gearRows); setWorkouts(workoutRows); }
    }).catch((error) => { if (current) setMessage(error instanceof Error ? error.message : "Gear could not be loaded. Existing records are retained."); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [before, selectedId, selectedKind, workoutBefore, refreshKey, revision]);

  const perform = async (operation: () => Promise<void>, success: string) => {
    if (busy) return;
    setSaving(true); setMessage(null);
    try { await operation(); setMessage(success); setRevision((value) => value + 1); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not save this change. Try again."); }
    finally { setSaving(false); }
  };
  const remove = (gear: GearSummary) => Alert.alert("Remove gear?", `Remove ${gear.name}, its reported prior distance and its workout assignments. Your recorded workouts remain unchanged.`, [
    { text: "Keep", style: "cancel" },
    { text: "Remove", style: "destructive", onPress: () => void perform(async () => {
      await deleteGear(gear.id); if (selectedId === gear.id) setSelectedId(null);
    }, "Gear removed. Your recorded workouts were kept.") },
  ]);

  return <View style={styles.section}>
    <Text style={styles.eyebrow}>YOUR EQUIPMENT</Text>
    <Text style={styles.title}>Gear mileage</Text>
    <Text style={styles.copy}>Assign footwear to completed runs or walks, or a bicycle to rides. Totals use phone-recorded workouts only. Watch imports stay separate.</Text>
    {!editor && <Button title="Add gear" disabled={busy} onPress={() => setEditor({ id: null, name: "", kind: "footwear", priorKm: "" })} />}
    {editor && <View style={styles.card}>
      <Text style={styles.cardTitle}>{editor.id ? "Edit gear" : "Add your gear"}</Text>
      <TextInput accessibilityLabel="Gear name" placeholder="Gear name" placeholderTextColor="#667D7C" maxLength={60} value={editor.name} editable={!busy}
        onChangeText={(name) => setEditor({ ...editor, name })} style={styles.input} />
      {editor.id ? <Text style={styles.copy}>{editor.kind === "footwear" ? "Footwear" : "Bicycle"}</Text> : <View style={styles.row}>
        {(["footwear", "bicycle"] as const).map((kind) => <Pressable key={kind} accessibilityRole="radio" accessibilityState={{ checked: editor.kind === kind, disabled: busy }} disabled={busy}
          onPress={() => setEditor({ ...editor, kind })} style={[styles.choice, editor.kind === kind && styles.chosen]}><Text style={styles.buttonText}>{kind === "footwear" ? "Footwear" : "Bicycle"}</Text></Pressable>)}
      </View>}
      <Text style={styles.note}>Optional prior kilometres, reported by you. Include only use outside the Neuron workouts you assign below; overlapping values would count twice.</Text>
      <TextInput accessibilityLabel="Reported prior gear kilometres" placeholder="0 km prior use" placeholderTextColor="#667D7C" keyboardType="decimal-pad" maxLength={14} value={editor.priorKm} editable={!busy}
        onChangeText={(priorKm) => setEditor({ ...editor, priorKm })} style={styles.input} />
      <Button title="Save gear" disabled={busy} onPress={() => void perform(async () => {
        await saveGear({ id: editor.id ?? Crypto.randomUUID(), name: editor.name, kind: editor.kind, priorDistanceMeters: parsePriorDistanceKm(editor.priorKm) });
        if (!editor.id) { setBefore(null); setSelectedId(null); }
        setEditor(null);
      }, "Gear saved on this phone.")} />
      <Button title="Cancel editing" disabled={busy} onPress={() => setEditor(null)} />
    </View>}
    {busy && <ActivityIndicator color="#255D56" />}
    {message && <Text accessibilityLiveRegion="polite" style={styles.status}>{message}</Text>}
    {!loading && !rows.length && <Text style={styles.note}>{before ? "No older gear remains on this page." : "No gear yet. Add a pair of shoes or a bicycle to begin."}</Text>}
    {rows.slice(0, 20).map((gear) => <View key={gear.id} style={styles.card}>
      <Text style={styles.cardTitle}>{gear.name}{gear.retired ? " · retired" : ""}</Text>
      <Text style={styles.metric}>{km(gear.recordedDistanceMeters)} km <Text style={styles.unit}>recorded</Text></Text>
      <Text style={styles.copy}>{gear.assignedWorkoutCount} assigned phone workouts · {gear.kind === "footwear" ? "footwear" : "bicycle"}</Text>
      {gear.priorDistanceMeters > 0 && <Text style={styles.note}>+ {km(gear.priorDistanceMeters)} km reported prior use = {km(gear.recordedDistanceMeters + gear.priorDistanceMeters)} km combined. Prior use is not a measured workout.</Text>}
      {gear.unknownDistanceCount > 0 && <Text style={styles.note}>{gear.unknownDistanceCount} assigned records have unusable distance and are excluded from kilometres.</Text>}
      <Button title={selectedId === gear.id ? "Close assignments" : "Assign workouts"} disabled={busy} onPress={() => {
        setSelectedId(selectedId === gear.id ? null : gear.id); setSelectedKind(gear.kind); setWorkoutBefore(null);
      }} />
      <View style={styles.row}>
        <Button title="Edit gear" disabled={busy} onPress={() => setEditor({ id: gear.id, name: gear.name, kind: gear.kind, priorKm: String(gear.priorDistanceMeters / 1000) })} />
        <Button title={gear.retired ? "Use again" : "Retire"} disabled={busy} onPress={() => void perform(() => setGearRetired(gear.id, !gear.retired), gear.retired ? "Gear is available for assignments again." : "Gear retired. Existing assignments and totals remain.")} />
        <Button title="Remove gear" destructive disabled={busy} onPress={() => remove(gear)} />
      </View>
      {selectedId === gear.id && selected && <View style={styles.assignments}>
        <Text style={styles.cardTitle}>Choose completed workouts</Text>
        <Text style={styles.note}>One primary gear item per workout. Assignments can be changed or removed. Deleting a phone workout removes its assignment and recorded distance.</Text>
        {gear.retired && <Text style={styles.note}>Retired gear keeps past assignments. Select Use again before assigning more workouts.</Text>}
        {!loading && !workouts.length && <Text style={styles.note}>No eligible workouts on this page.</Text>}
        {workouts.slice(0, 20).map((workout) => <View key={workout.id} style={styles.workout}>
          <Text style={styles.cardTitle}>{sport(workout.activity)} · {workout.distanceMeters === null ? "—" : `${km(workout.distanceMeters)} km`}</Text>
          <Text style={styles.copy}>{dateLabel(workout.startedAt)} · {workout.gearName ? `Assigned to ${workout.gearName}` : "No gear assigned"}</Text>
          {workout.gearId === gear.id
            ? <Button title="Remove assignment" disabled={busy} onPress={() => void perform(() => removeGearAssignment(workout.id, gear.id), "Assignment removed. The workout was kept.")} />
            : <Button title={`${workout.gearId ? "Move" : "Assign"} to ${gear.name}`} disabled={busy || gear.retired} onPress={() => void perform(() => assignGear(workout.id, gear.id), "Workout assignment saved. Totals were recalculated.")} />}
        </View>)}
        {workouts.length > 20 && <Button title="Older workouts for gear" disabled={busy} onPress={() => { const last = workouts[19]; setWorkoutBefore({ startedAt: last.startedAt, id: last.id }); }} />}
        {workoutBefore && <Button title="Most recent workouts for gear" disabled={busy} onPress={() => setWorkoutBefore(null)} />}
      </View>}
    </View>)}
    {rows.length > 20 && <Button title="Older gear" disabled={busy} onPress={() => { const last = rows[19]; setBefore({ createdAt: last.createdAt, id: last.id }); setSelectedId(null); }} />}
    {before && <Button title="Most recent gear" disabled={busy} onPress={() => { setBefore(null); setSelectedId(null); }} />}
    <Text style={styles.note}>Mileage is a record of use, not a wear measurement, replacement recommendation or injury-risk score. GPS distance can be inaccurate.</Text>
  </View>;
});

export const TrainingTrendsPanel = memo(function TrainingTrendsPanel({ workouts }: { workouts: readonly LocalWorkoutSummary[] }) {
  const [period, setPeriod] = useState<CalendarTrendPeriod>("month");
  const [activity, setActivity] = useState<WorkoutActivityType>("running");
  const [dateKey, setDateKey] = useState(() => new Date().toDateString());
  useEffect(() => {
    const nextDay = new Date(); nextDay.setHours(24, 0, 0, 1);
    const refresh = () => setDateKey(new Date().toDateString());
    const timer = setTimeout(refresh, Math.max(1, nextDay.getTime() - Date.now()));
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") refresh(); });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [dateKey]);
  const trends = useMemo(() => buildCalendarTrends(workouts, period, activity), [workouts, period, activity, dateKey]);
  const maximum = Math.max(1, ...trends.buckets.map((bucket) => bucket.distanceMeters));
  return <View style={styles.section}>
    <Text style={styles.eyebrow}>YOUR CONSISTENCY</Text><Text style={styles.title}>Calendar trends</Text>
    <Text style={styles.copy}>Recorded distance and active time, grouped by this device's calendar. Current periods are partial. Weeks begin Monday; watch imports and reported prior gear use are excluded.</Text>
    <View style={styles.row}>{(["running", "walking", "cycling"] as const).map((type) => <Pressable key={type} accessibilityRole="radio" accessibilityState={{ checked: activity === type }} onPress={() => setActivity(type)}
      style={[styles.choice, activity === type && styles.chosen]}><Text style={styles.buttonText}>{sport(type)}</Text></Pressable>)}</View>
    <View style={styles.row}>{(["month", "week"] as const).map((value) => <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: period === value }} onPress={() => setPeriod(value)}
      style={[styles.choice, period === value && styles.chosen]}><Text style={styles.buttonText}>{value === "month" ? "6 months" : "12 weeks"}</Text></Pressable>)}</View>
    <View style={styles.card}>{trends.buckets.map((bucket) => <View key={bucket.key} style={styles.trend}>
      <Text style={styles.cardTitle}>{period === "week" ? "Week of " : ""}{bucket.key}</Text>
      <Text style={styles.copy}>{km(bucket.distanceMeters)} km · {Math.round(bucket.activeSeconds / 60)} active min · {bucket.workoutCount} sessions</Text>
      <View accessible accessibilityLabel={`${bucket.key}: ${km(bucket.distanceMeters)} kilometres recorded`} style={styles.track}><View style={[styles.bar, { width: `${bucket.distanceMeters / maximum * 100}%` }]} /></View>
    </View>)}</View>
    {trends.excludedRecordCount > 0 && <Text style={styles.note}>{trends.excludedRecordCount} incomplete, future, conflicting or malformed input records were excluded.</Text>}
  </View>;
});

const styles = StyleSheet.create({
  section: { marginTop: 30 }, eyebrow: { color: "#255D56", fontSize: 12, fontWeight: "800", letterSpacing: 1 },
  title: { color: "#172A2D", fontSize: 25, fontWeight: "800", marginVertical: 10 }, copy: { color: "#526D71", fontSize: 13, lineHeight: 20 },
  note: { color: "#526D71", fontSize: 12, lineHeight: 18, marginTop: 10 }, status: { color: "#255D56", fontSize: 13, lineHeight: 20, paddingVertical: 12 },
  card: { backgroundColor: "#FFFFFF", borderColor: "#D7E2DE", borderWidth: 1, borderRadius: 20, padding: 16, marginTop: 14 },
  cardTitle: { color: "#172A2D", fontWeight: "800", fontSize: 16, marginBottom: 5 }, metric: { color: "#172A2D", fontSize: 26, fontWeight: "800", marginVertical: 5 },
  unit: { color: "#526D71", fontSize: 12, fontWeight: "400" }, row: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  input: { backgroundColor: "#F4F7F2", borderColor: "#CCDAD3", borderWidth: 1, borderRadius: 12, padding: 12, color: "#172A2D", minHeight: 48, marginVertical: 10 },
  button: { backgroundColor: "#D8FA63", borderRadius: 14, minHeight: 48, alignItems: "center", justifyContent: "center", padding: 12, marginTop: 10 },
  buttonText: { color: "#172A2D", fontWeight: "800", fontSize: 13 }, destructive: { backgroundColor: "#FFF1EB" }, destructiveText: { color: "#9C4731" }, disabled: { opacity: .5 },
  choice: { minHeight: 48, justifyContent: "center", paddingHorizontal: 14, borderRadius: 14, backgroundColor: "#E7EEE7" }, chosen: { backgroundColor: "#D8FA63" },
  assignments: { marginTop: 18, borderTopWidth: 1, borderTopColor: "#D7E2DE", paddingTop: 16 }, workout: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "#D7E2DE" },
  trend: { marginBottom: 16 }, track: { height: 9, backgroundColor: "#E7EEE7", borderRadius: 5, marginTop: 8, overflow: "hidden" }, bar: { height: 9, backgroundColor: "#255D56", borderRadius: 5 },
});
