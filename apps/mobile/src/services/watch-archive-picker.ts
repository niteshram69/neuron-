import { NativeModules, Platform } from "react-native";
import { parseWatchArchive } from "../domain/watch-archive";
import type { WatchArchive } from "../domain/watch-archive";

export async function pickWatchArchive(): Promise<WatchArchive | null> {
  const picker = NativeModules.NeuronWatchArchiveImport as { pick(): Promise<string | null> } | undefined;
  if (Platform.OS !== "android" || !picker) throw new Error("Watch file import needs the latest Android Neuron APK.");
  const text = await picker.pick();
  return text === null ? null : parseWatchArchive(text);
}
