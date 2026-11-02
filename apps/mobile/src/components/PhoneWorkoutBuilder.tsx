import * as Crypto from "expo-crypto";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { StructuredWorkout } from "../domain/structured-workouts";
import { createPhoneWorkoutPlan, phoneStageTarget } from "../domain/phone-workout-player";
import type { PhoneWorkoutPlan, StageTargetDraft } from "../domain/phone-workout-player";

export function PhoneWorkoutBuilder({ outline, busy, onStart, onCancel }: {
  outline: StructuredWorkout; busy: boolean; onStart: (plan: PhoneWorkoutPlan) => Promise<void>; onCancel: () => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, StageTargetDraft>>({});
  const [review, setReview] = useState<PhoneWorkoutPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const update = (id: string, patch: Partial<StageTargetDraft>) => {
    setDrafts((current) => ({ ...current, [id]: { ...(current[id] ?? { rule: "manual", value: "" }), ...patch } }));
    setReview(null); setError(null);
  };
  return <View style={styles.card}>
    <Text style={styles.eyebrow}>YOUR TARGETS</Text><Text style={styles.title}>{outline.title}</Text>
    <Text style={styles.copy}>Choose how each stage ends. This makes a new execution copy; your saved outline stays unchanged. Duration and distance are your choices, not generated coaching.</Text>
    {outline.stages.map((stage, index) => {
      const draft = drafts[stage.id] ?? { rule: "manual", value: "" };
      return <View style={styles.stage} key={stage.id}>
        <Text style={styles.heading}>{index + 1}. {stage.title}</Text>
        <View style={styles.actions}>{(["manual", "duration", "distance"] as const).map((rule) => <Pressable key={rule} accessibilityRole="button" accessibilityLabel={`${stage.title}: ${rule === "duration" ? "time" : rule} target`} accessibilityState={{ selected: draft.rule === rule, disabled: busy }} disabled={busy} onPress={() => update(stage.id, { rule, value: "" })} style={[styles.chip, draft.rule === rule && styles.selected]}><Text style={styles.buttonText}>{rule === "manual" ? "Manual" : rule === "duration" ? "Time" : "Distance"}</Text></Pressable>)}</View>
        {draft.rule !== "manual" && <TextInput accessibilityLabel={`${stage.title} target ${draft.rule === "duration" ? "seconds" : "metres"}`} editable={!busy} keyboardType="number-pad" returnKeyType="done" value={draft.value} onChangeText={(value) => update(stage.id, { value })} placeholder={draft.rule === "duration" ? "Seconds (1–21600)" : "Metres (1–100000)"} placeholderTextColor="#668086" maxLength={6} style={styles.input} />}
      </View>;
    })}
    {error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    {!review ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
      try { setReview(createPhoneWorkoutPlan(outline, Crypto.randomUUID(), drafts)); setError(null); }
      catch (e) { setError(e instanceof Error ? e.message : "Check your targets."); }
    }} style={styles.primary}><Text style={styles.buttonText}>Review session</Text></Pressable> : <View style={styles.review}>
      <Text style={styles.heading}>Ready to start {outline.activityType}?</Text>
      {review.stages.map((s) => <Text style={styles.copy} key={s.id}>{s.title} · {phoneStageTarget(s)}</Text>)}
      <Text style={styles.copy}>GPS updates drive stage progress and haptic cues, so cues may be delayed. Completing the outline keeps recording running until you finish. Location permission is required.</Text>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={() => void onStart(review)} style={styles.primary}><Text style={styles.buttonText}>{busy ? "Starting…" : "Start this session"}</Text></Pressable>
    </View>}
    <Pressable accessibilityRole="button" disabled={busy} onPress={onCancel} style={styles.cancel}><Text style={styles.buttonText}>Close builder</Text></Pressable>
  </View>;
}
const styles = StyleSheet.create({
  card: { backgroundColor: "#FFFFFF", borderColor: "#D7E2DE", borderWidth: 1, borderRadius: 24, padding: 18, marginTop: 18 },
  eyebrow: { color: "#255D56", fontWeight: "800", fontSize: 11, letterSpacing: 1 }, title: { color: "#172A2D", fontWeight: "800", fontSize: 23, marginTop: 8 },
  copy: { color: "#526D71", fontSize: 13, lineHeight: 21, marginTop: 10 }, heading: { color: "#172A2D", fontSize: 15, fontWeight: "800" },
  stage: { marginTop: 18, borderTopColor: "#D7E2DE", borderTopWidth: 1, paddingTop: 16 }, actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  chip: { minHeight: 48, justifyContent: "center", paddingHorizontal: 14, borderRadius: 14, backgroundColor: "#EEF4EB" }, selected: { backgroundColor: "#D8FA63" },
  buttonText: { color: "#172A2D", fontWeight: "800", fontSize: 13 }, input: { color: "#172A2D", backgroundColor: "#F8F7F2", borderWidth: 1, borderColor: "#D7E2DE", borderRadius: 14, minHeight: 52, padding: 12, marginTop: 10 },
  primary: { minHeight: 52, backgroundColor: "#D8FA63", borderRadius: 16, padding: 14, justifyContent: "center", alignItems: "center", marginTop: 18 },
  cancel: { minHeight: 48, justifyContent: "center", alignItems: "center", marginTop: 10 }, review: { backgroundColor: "#EEF4EB", padding: 14, borderRadius: 18, marginTop: 18 }, error: { color: "#9C4731", fontSize: 13, marginTop: 14 },
});
