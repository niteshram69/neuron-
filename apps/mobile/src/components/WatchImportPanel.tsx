import { memo, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { deleteImportedWatchActivity, importWatchArchive, listImportedWatchActivities, readImportedWatchActivity } from "../data/watch-imports";
import type { ImportedWatchSummary, WatchImportCursor } from "../data/watch-imports";
import { sampleWatchStream, summarizeWatchStream } from "../domain/watch-archive";
import type { WatchArchive, WatchArchiveStream } from "../domain/watch-archive";
import { pickWatchArchive } from "../services/watch-archive-picker";

const titles: Record<string, string> = {
  heart_rate_bpm: "Heart rate", cadence_spm: "Step cadence", speed_mps: "Speed",
  stride_length_meters: "Stride length", ground_contact_millis: "Ground contact",
  vertical_oscillation_meters: "Vertical oscillation", vertical_ratio: "Vertical ratio",
};
function value(value: number | null, places = 0): string { return value === null ? "—" : value.toFixed(places); }
function duration(ms: number) { const seconds = Math.floor(ms / 1000); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; }
function activityLabel(activity: string) { return activity === "running" ? "Run" : activity === "walking" ? "Walk" : "Ride"; }

/** Dots are reported points; no connecting line crosses sensor gaps. */
const SensorPlot = memo(function SensorPlot({ stream }: { stream: WatchArchiveStream }) {
  const [width, setWidth] = useState(0);
  const summary = useMemo(() => summarizeWatchStream(stream), [stream]);
  const points = useMemo(() => sampleWatchStream(stream), [stream]);
  if (!summary) return <Text style={styles.copy}>No recorded {titles[stream.metric].toLowerCase()} samples.</Text>;
  const first = stream.samples[0].sourceTimeMs;
  const span = Math.max(1, stream.samples[stream.samples.length - 1].sourceTimeMs - first);
  const range = Math.max(1, summary.max - summary.min);
  return <View style={styles.sensor}>
    <Text style={styles.cardTitle}>{titles[stream.metric]} · {stream.unit}</Text>
    <Text style={styles.metric}>{value(summary.sampleMean, 1)} <Text style={styles.unit}>sample mean</Text></Text>
    <Text style={styles.copy}>Range {value(summary.min, 1)}–{value(summary.max, 1)} · {summary.count.toLocaleString()} {summary.count === 1 ? "sample" : "samples"}</Text>
    <View accessible accessibilityLabel={`Sampled ${titles[stream.metric]} plot. Minimum ${summary.min.toFixed(1)}, maximum ${summary.max.toFixed(1)} ${stream.unit}. Dots are individual recorded points; gaps are not interpolated.`} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={styles.plot}>
      {width > 0 && points.map((sample) => <View key={sample.sourceTimeMs} style={[styles.dot, {
        left: 6 + (width - 15) * ((sample.sourceTimeMs - first) / span),
        top: 12 + 62 * (1 - (sample.value - summary.min) / range),
      }]} />)}
    </View>
    <Text style={styles.note}>Sampled preview on the sensor clock; no interpolation. Largest sample gap: {(summary.largestGapMs / 1000).toFixed(1)} s. A sample mean is not a time-weighted workout average.</Text>
  </View>;
});

function ExecutionDetail({ archive }: { archive: WatchArchive }) {
  const execution = archive.version === 2 ? archive.execution : null;
  if (!execution) return <Text style={styles.note}>This archive has no lap or interval checkpoint.</Text>;
  return <View style={styles.sensor}>
    <Text style={styles.cardTitle}>Laps & intervals</Text>
    <Text style={styles.copy}>{execution.state === "ended" ? "Saved execution" : "Last durable checkpoint · may be incomplete"} · {duration(execution.activeMillis)} active</Text>
    {execution.plan && <>
      <Text style={styles.note}>{execution.stageIndex}/{execution.plan.stages.length} stages advanced · revision {execution.plan.revisionId}</Text>
      {execution.plan.stages.map((stage, index) => <Text key={index} style={styles.copy}>{index + 1}. {stage.label} · {stage.durationMillis === null ? `${value(stage.distanceMeters)} m` : duration(stage.durationMillis)}</Text>)}
    </>}
    <Text style={styles.note}>{execution.laps.length} recorded laps{execution.autoLapDistanceMeters === null ? "" : ` · auto-lap target ${value(execution.autoLapDistanceMeters)} m`}. Boundaries are observed updates; delayed sensor batches are not interpolated.</Text>
    {execution.laps.slice(-20).map((lap) => <Text key={lap.number} style={styles.copy}>Lap {lap.number} · {lap.source === "manual" ? "manual" : "automatic"} · {duration(lap.activeMillis)} · {value(lap.distanceMeters)} m</Text>)}
    {execution.laps.length > 20 && <Text style={styles.note}>Showing the most recent 20 laps; all laps are retained in the imported archive.</Text>}
  </View>;
}

export function WatchImportPanel() {
  const [rows, setRows] = useState<ImportedWatchSummary[]>([]);
  const [selected, setSelected] = useState<WatchArchive | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<WatchArchive | null>(null);
  const [before, setBefore] = useState<WatchImportCursor | null>(null);
  const refresh = async (cursor = before) => setRows(await listImportedWatchActivities(cursor));
  useEffect(() => {
    let current = true;
    setBusy(true);
    void listImportedWatchActivities(before).then((next) => { if (current) setRows(next); })
      .catch(() => { if (current) setMessage("Imported watch history could not be opened. Try reopening this screen."); })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [before]);
  const report = (error: unknown) => setMessage(error instanceof Error ? error.message : "This operation could not complete. Your existing records were retained.");

  const chooseFile = async () => {
    setBusy(true); setMessage(null);
    try {
      const archive = await pickWatchArchive();
      // Keep consent on-screen across the document picker's Activity transition.
      // Choosing a file only authorizes reading; no data is saved until Import.
      setCandidate(archive);
    } catch (error) { report(error); } finally { setBusy(false); }
  };
  const confirmImport = async () => {
    if (!candidate || busy) return;
    setBusy(true); setMessage(null);
    try {
      const outcome = await importWatchArchive(candidate);
      await refresh(null); setBefore(null); setCandidate(null);
      setSelected(null); setSelectedKey(null);
      setMessage(outcome === "new" ? "Watch archive saved on this phone. Phone GPS history and goals were not changed." : outcome === "enriched" ? "Matching activity enriched with its lap and interval checkpoint. No duplicate was created." : "This activity is already imported. No duplicate was created.");
    } catch (error) { report(error); } finally { setBusy(false); }
  };
  const open = async (row: ImportedWatchSummary) => {
    if (selectedKey === row.key) { setSelected(null); setSelectedKey(null); return; }
    setBusy(true);
    try {
      const archive = await readImportedWatchActivity(row.key);
      if (!archive) throw new Error("This imported workout is no longer available.");
      setSelected(archive); setSelectedKey(row.key);
    } catch (error) { report(error); } finally { setBusy(false); }
  };
  const remove = (row: ImportedWatchSummary) => Alert.alert("Delete imported workout?", "Delete this phone's imported copy and sensor samples. The watch and original file are unchanged. An ID-only deletion marker remains to prevent this archive from restoring the deleted record.", [
    { text: "Keep", style: "cancel" },
    { text: "Delete", style: "destructive", onPress: () => void (async () => {
      setBusy(true);
      try {
        await deleteImportedWatchActivity(row.key);
        if (selectedKey === row.key) { setSelected(null); setSelectedKey(null); }
        await refresh(); setMessage("Imported copy deleted. Its ID is blocked from re-import on this installation.");
      } catch (error) { report(error); } finally { setBusy(false); }
    })() },
  ]);

  return <View style={styles.section}>
    <Text style={styles.eyebrow}>YOUR WATCH, ON YOUR PHONE</Text>
    <Text style={styles.title}>Watch archives</Text>
    <Text style={styles.copy}>Open a Neuron watch JSON export you have copied to this phone. These imports stay separate from GPS history, goals and training scores. Automatic watch synchronization is not enabled.</Text>
    {!candidate && <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={() => void chooseFile()} style={[styles.primary, busy && styles.disabled]}><Text style={styles.primaryText}>Import watch workout</Text></Pressable>}
    {candidate && <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.cardTitle}>Import this watch workout?</Text>
      <Text style={styles.copy}>{activityLabel(candidate.session.activity)} · {duration(candidate.session.activeMillis)} active · {candidate.streams.reduce((n, stream) => n + stream.samples.length, 0).toLocaleString()} sensor samples</Text>
      <Text style={styles.note}>This file reports a Wear OS activity. It is not an authenticated connection to your watch. Save it separately from phone GPS workouts?</Text>
      {candidate.version === 2 && <Text style={styles.note}>Includes {candidate.execution?.laps.length ?? 0} laps and {candidate.execution?.plan?.stages.length ?? 0} outline stages. An identical older archive can gain these details; conflicting recordings are retained unchanged.</Text>}
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => void confirmImport()} style={[styles.primary, busy && styles.disabled]}><Text style={styles.primaryText}>Confirm import</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => { setCandidate(null); setMessage("Import cancelled. No workout was saved."); }} style={styles.delete}><Text style={styles.deleteText}>Cancel import</Text></Pressable>
    </View>}
    {busy && <ActivityIndicator color="#255D56" />}
    {message && <Text accessibilityLiveRegion="polite" style={styles.status}>{message}</Text>}
    {rows.length === 0 && <Text style={styles.note}>No imported watch workouts yet. Archives contain private sensor data; only choose files you trust. File providers you select may have their own network behavior.</Text>}
    {rows.slice(0, 20).map((row) => <View key={row.key} style={styles.card}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: selectedKey === row.key, disabled: busy }} disabled={busy} onPress={() => void open(row)} style={styles.rowButton}>
        <Text style={styles.cardTitle}>{activityLabel(row.session.activity)} · {value(row.session.distanceMeters === null ? null : row.session.distanceMeters / 1000, 2)} km</Text>
        <Text style={styles.copy}>{new Date(row.session.startedAtMs).toLocaleDateString()} · {duration(row.session.activeMillis)} active · {row.session.state}</Text>
        <Text style={styles.note}>{row.sampleCount.toLocaleString()} recorded samples · tap for detail</Text>
      </Pressable>
      {selectedKey === row.key && selected && <View>
        <Text style={styles.note}>Source {selected.source.appId} · device …{selected.source.deviceId.slice(-8)}. File-provided identity is not authentication. GPS enabled: {selected.session.gpsEnabled ? "yes" : "no"}; this archive contains no route.</Text>
        <View style={styles.totals}><Text style={styles.copy}>{value(selected.session.steps)} steps</Text><Text style={styles.copy}>{value(selected.session.caloriesKcal)} kcal (watch estimate)</Text></View>
        {selected.streams.length === 0 ? <Text style={styles.copy}>No individual sensor samples recorded.</Text> : selected.streams.map((stream) => <SensorPlot key={stream.metric} stream={stream} />)}
        <ExecutionDetail archive={selected} />
        <Text style={styles.note}>Quality is unclassified in this archive version. Pause intervals and sensor availability events were not exported, so coverage percentages, time in zones and physiological scores are not calculated.</Text>
      </View>}
      <Pressable accessibilityRole="button" accessibilityLabel={`Delete imported ${activityLabel(row.session.activity)} workout from ${new Date(row.session.startedAtMs).toLocaleDateString()}`} disabled={busy} onPress={() => remove(row)} style={styles.delete}><Text style={styles.deleteText}>Delete imported copy</Text></Pressable>
    </View>)}
    {rows.length > 20 && <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
      const last = rows[19]; setSelected(null); setSelectedKey(null);
      setBefore({ importedAtMs: last.importedAtMs, key: last.key });
    }} style={styles.primary}><Text style={styles.primaryText}>Older watch imports</Text></Pressable>}
    {before && <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
      setSelected(null); setSelectedKey(null); setBefore(null);
    }} style={styles.primary}><Text style={styles.primaryText}>Most recent watch imports</Text></Pressable>}
  </View>;
}

const styles = StyleSheet.create({
  section: { marginTop: 28 }, eyebrow: { color: "#255D56", fontSize: 12, fontWeight: "800", letterSpacing: 1 },
  title: { color: "#172A2D", fontSize: 25, fontWeight: "800", marginTop: 8, marginBottom: 12 },
  copy: { color: "#526D71", fontSize: 13, lineHeight: 20 }, note: { color: "#526D71", fontSize: 12, lineHeight: 18, marginTop: 10 },
  primary: { backgroundColor: "#D8FA63", borderRadius: 18, minHeight: 52, alignItems: "center", justifyContent: "center", marginVertical: 16, padding: 12 },
  primaryText: { color: "#172A2D", fontWeight: "800", fontSize: 15 }, disabled: { opacity: .5 }, status: { color: "#255D56", fontSize: 13, lineHeight: 20, paddingVertical: 12 },
  card: { backgroundColor: "#FFFFFF", borderColor: "#D7E2DE", borderWidth: 1, borderRadius: 20, padding: 16, marginTop: 12 },
  rowButton: { minHeight: 64, justifyContent: "center" }, cardTitle: { color: "#172A2D", fontWeight: "800", fontSize: 16, marginBottom: 5 },
  totals: { marginTop: 14, gap: 5 }, sensor: { marginTop: 18, paddingTop: 14, borderTopWidth: 1, borderTopColor: "#D7E2DE" },
  metric: { color: "#172A2D", fontSize: 26, fontWeight: "800", marginVertical: 5 }, unit: { color: "#526D71", fontSize: 12, fontWeight: "400" },
  plot: { height: 96, backgroundColor: "#EEF4EB", borderRadius: 12, marginTop: 12, overflow: "hidden" },
  dot: { position: "absolute", width: 4, height: 4, borderRadius: 2, backgroundColor: "#255D56" },
  delete: { alignSelf: "flex-start", minHeight: 48, justifyContent: "center", paddingHorizontal: 12, borderRadius: 14, backgroundColor: "#FFF1EB", marginTop: 14 },
  deleteText: { color: "#9C4731", fontSize: 13, fontWeight: "700" },
});
