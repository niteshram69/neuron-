import { memo, useEffect, useRef, useState } from "react";
import { AppState, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { getNativeWorkoutExecution, nativeWorkoutPlayerAction, subscribeToNativeWorkoutState, isNativeWorkoutPlayerAvailable } from "../services/native-workout-engine";
import { phonePlayerDuration, phoneStageTarget } from "../domain/phone-workout-player";
import type { PhoneWorkoutExecution } from "../domain/phone-workout-player";

/** A visible observer only. The native foreground recorder owns all stage transitions and cues. */
export const PhoneWorkoutPlayerPanel = memo(function PhoneWorkoutPlayerPanel({ sessionId, live, controlsEnabled = true }: { sessionId: string; live: boolean; controlsEnabled?: boolean }) {
  const [execution, setExecution] = useState<PhoneWorkoutExecution | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const request = useRef(0);
  const pendingAction = useRef(false);
  useEffect(() => {
    if (!isNativeWorkoutPlayerAvailable()) return;
    mounted.current = true;
    pendingAction.current = false; setBusy(false);
    let reading = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const generation = ++request.current;
    const refresh = async () => {
      if (reading || AppState.currentState !== "active") return;
      reading = true;
      try {
        const next = await getNativeWorkoutExecution(sessionId);
        if (mounted.current && generation === request.current) { setExecution(next); setError(null); }
      } catch (e) {
        if (mounted.current && generation === request.current) setError(e instanceof Error ? e.message : "Native outline could not be read.");
      } finally { reading = false; }
    };
    const resume = () => {
      if (timer) clearInterval(timer);
      if (AppState.currentState === "active") {
        void refresh();
        if (live) timer = setInterval(() => void refresh(), 5_000);
      }
    };
    const appState = AppState.addEventListener("change", resume);
    const events = live ? subscribeToNativeWorkoutState(() => void refresh()) : null;
    setExecution(null); setError(null); resume();
    return () => { mounted.current = false; ++request.current; if (timer) clearInterval(timer); appState.remove(); events?.remove(); };
  }, [sessionId, live]);

  const act = async (action: "skip" | "lap") => {
    if (!execution || pendingAction.current || !controlsEnabled) return;
    pendingAction.current = true; setBusy(true); setError(null);
    const generation = request.current;
    try {
      await nativeWorkoutPlayerAction(execution, action);
      let acknowledged = false;
      for (let retry = 0; retry < 5; retry++) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (!mounted.current || request.current !== generation) return;
        const latest = await getNativeWorkoutExecution(sessionId);
        if (latest) {
          setExecution(latest);
          acknowledged = action === "lap" ? latest.laps.length > execution.laps.length : latest.stageIndex > execution.stageIndex;
          if (acknowledged || latest.paused || latest.ended) break;
        }
      }
      if (!acknowledged && mounted.current && request.current === generation) setError("No new boundary was saved. Wait for a fresh GPS update, check the current stage, and try again.");
    } catch (e) {
      if (mounted.current && request.current === generation) setError(e instanceof Error ? e.message : "The action could not be saved.");
    } finally {
      if (request.current === generation) {
        pendingAction.current = false;
        if (mounted.current) setBusy(false);
      }
    }
  };
  if (!execution && !error) return null;
  const stage = execution?.plan?.stages[execution.stageIndex];
  const stageDistance = execution && execution.stageDistanceContinuous && execution.lastFix
    ? Math.max(0, execution.measuredMeters - execution.stageStartMeasuredMeters) : null;
  const enabled = !!execution && live && controlsEnabled && !execution.paused && !execution.ended && !busy;
  return <View style={styles.card}>
    <Text style={styles.eyebrow}>{live ? "WORKOUT GUIDE" : "RECORDED OUTLINE & LAPS"}</Text>
    {execution && <>
      <Text style={styles.title}>{execution.plan?.title ?? "Manual laps"}</Text>
      {stage ? <>
        <Text style={styles.heading}>Stage {execution.stageIndex + 1}/{execution.plan!.stages.length} · {stage.title}</Text>
        <Text style={styles.metric}>{phonePlayerDuration(execution.lastActiveMs - execution.stageStartActiveMs)} · {stageDistance === null ? "— m" : `${Math.round(stageDistance)} m`}</Text>
        <Text style={styles.copy}>{phoneStageTarget(stage)}</Text>
      </> : execution.plan ? <Text style={styles.heading}>Outline complete{live ? " · recording continues" : ""}</Text> : null}
      <Text style={styles.copy}>{execution.laps.length} manual {execution.laps.length === 1 ? "lap" : "laps"} · {execution.events.length} observed stage transitions</Text>
      {live && <View style={styles.actions}>
        <Pressable accessibilityRole="button" disabled={!enabled} accessibilityState={{ disabled: !enabled, busy }} onPress={() => void act("lap")} style={[styles.button, !enabled && styles.disabled]}><Text style={styles.buttonText}>{busy ? "Saving…" : "Mark lap"}</Text></Pressable>
        {stage && <Pressable accessibilityRole="button" disabled={!enabled} accessibilityState={{ disabled: !enabled, busy }} onPress={() => Alert.alert("Skip this stage?", "Advance one stage at the latest native observation. Recording continues.", [{ text: "Keep stage", style: "cancel" }, { text: "Skip", onPress: () => void act("skip") }])} style={[styles.button, styles.secondary, !enabled && styles.disabled]}><Text style={styles.buttonText}>Next stage</Text></Pressable>}
      </View>}
      {execution.warning && <Text style={styles.warning}>{execution.warning}</Text>}
      {!live && !execution.ended && <Text style={styles.warning}>This is the last durable player checkpoint. A final execution boundary was not saved; the GPS workout is retained separately.</Text>}
      {!live && execution.laps.slice(-20).map((lap) => <Text style={styles.copy} key={lap.number}>Lap {lap.number} · {phonePlayerDuration(lap.activeMs)} · {lap.distanceMeters === null ? "distance unavailable" : `${Math.round(lap.distanceMeters)} m`}</Text>)}
      {!live && execution.laps.length > 20 && <Text style={styles.note}>Showing the last 20 laps; all saved laps remain on this phone.</Text>}
    </>}
    {error && <Text accessibilityLiveRegion="polite" style={styles.warning}>{error}</Text>}
    <Text style={styles.note}>Progress and haptics follow native GPS updates and may be delayed while stationary or with the screen off. After a pause or unreliable GPS, distance targets restart from a fresh GPS baseline; the affected lap distance stays unavailable. These are your targets, not a coaching prescription.</Text>
  </View>;
});
const styles = StyleSheet.create({
  card: { backgroundColor: "#FFFFFF", borderRadius: 24, borderWidth: 1, borderColor: "#D7E2DE", padding: 20, marginTop: 20 },
  eyebrow: { color: "#255D56", fontSize: 11, fontWeight: "800", letterSpacing: 1 }, title: { color: "#172A2D", fontSize: 23, fontWeight: "800", marginTop: 10 },
  heading: { color: "#255D56", fontSize: 16, fontWeight: "700", marginTop: 12 }, metric: { color: "#172A2D", fontSize: 28, fontWeight: "800", marginTop: 10 },
  copy: { color: "#526D71", fontSize: 13, lineHeight: 21, marginTop: 8 }, note: { color: "#526D71", fontSize: 12, lineHeight: 19, marginTop: 14 },
  warning: { color: "#9C4731", fontSize: 13, lineHeight: 21, marginTop: 12 }, actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 16 },
  button: { backgroundColor: "#D8FA63", minHeight: 48, paddingHorizontal: 18, justifyContent: "center", borderRadius: 16 }, secondary: { backgroundColor: "#EEF4EB" },
  buttonText: { color: "#172A2D", fontSize: 14, fontWeight: "800" }, disabled: { opacity: .45 },
});
