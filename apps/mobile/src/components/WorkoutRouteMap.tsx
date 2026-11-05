import { memo, useMemo, useState } from "react";
import { NativeModules, Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from "react-native-maps";
import { calculateRouteMapGeometry } from "../domain/route-map";
import type { CoordinateSample } from "../types/workout";

type MapsConfig = { googleMapsAvailable?: boolean; googleMapsKeyConfigured?: boolean };

/**
 * Only the optional `maps` Android flavor registers NeuronMapsConfig. The
 * standalone (offline) build has no such module, so this component renders
 * nothing there and never touches the network.
 */
function readMapsConfig(): MapsConfig | null {
  const module = NativeModules.NeuronMapsConfig as ({ getConstants?: () => MapsConfig } & MapsConfig) | undefined;
  if (!module) return null;
  const constants = typeof module.getConstants === "function" ? module.getConstants() : module;
  return constants.googleMapsAvailable === true ? constants : null;
}

const MAPS_CONFIG = readMapsConfig();

const COLORS = { ink: "#172A2D", muted: "#668086", moss: "#255D56", orange: "#FF7952", lime: "#D8FA63" };

export const WorkoutRouteMap = memo(function WorkoutRouteMap({ samples }: { samples: readonly CoordinateSample[] }) {
  // Loading Google tiles reveals the viewed area to Google, so each route map
  // is shown only after an explicit tap and is not remembered between views.
  const [isShown, setIsShown] = useState(false);
  const geometry = useMemo(() => (isShown ? calculateRouteMapGeometry(samples) : null), [isShown, samples]);
  const hasRoute = useMemo(() => samples.filter((sample) => sample.latitude !== undefined && sample.longitude !== undefined).length >= 2, [samples]);

  if (!MAPS_CONFIG) return null;

  return (
    <View style={styles.panel}>
      <View style={styles.heading}>
        <View style={styles.headingCopy}>
          <Text style={styles.title}>GOOGLE MAP</Text>
          <Text style={styles.copy}>
            {!hasRoute
              ? "This workout has no recorded GPS route to draw."
              : !MAPS_CONFIG.googleMapsKeyConfigured
                ? "No Google Maps API key was set for this build, so map tiles will not load. Set GOOGLE_MAPS_API_KEY and rebuild."
                : "Draws this route on Google Maps. Map tiles load from Google for the area shown; your saved workout is not uploaded."}
          </Text>
        </View>
        {hasRoute && <Pressable
          accessibilityRole="button"
          accessibilityLabel={isShown ? "Hide Google map" : "Show route on Google Maps"}
          onPress={() => setIsShown((value) => !value)}
          style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        ><Text style={styles.buttonText}>{isShown ? "Hide map" : "Show map"}</Text></Pressable>}
      </View>

      {isShown && geometry && <View style={styles.mapFrame}>
        <MapView
          accessibilityLabel="Recorded route on Google Maps"
          initialRegion={geometry.region}
          provider={PROVIDER_GOOGLE}
          rotateEnabled={false}
          showsPointsOfInterests={false}
          style={StyleSheet.absoluteFill}
          toolbarEnabled={false}
        >
          {geometry.segments.map((segment, index) => (
            <Polyline key={index} coordinates={segment} strokeColor={COLORS.moss} strokeWidth={4} />
          ))}
          <Marker coordinate={geometry.start} pinColor="green" title="Start" />
          <Marker coordinate={geometry.end} pinColor="red" title="Finish" />
        </MapView>
      </View>}
    </View>
  );
});

const styles = StyleSheet.create({
  panel: { marginTop: 14, padding: 13, borderRadius: 12, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#D4E2DD" },
  heading: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10 },
  headingCopy: { flex: 1 },
  title: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .7 },
  copy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 5 },
  button: { minHeight: 48, paddingHorizontal: 12, alignItems: "center", justifyContent: "center", borderRadius: 14, backgroundColor: COLORS.ink },
  buttonText: { color: COLORS.lime, fontSize: 12, fontWeight: "800" },
  pressed: { opacity: .7 },
  mapFrame: { height: 260, marginTop: 12, borderRadius: 12, overflow: "hidden", backgroundColor: "#DFF0E5" },
});
