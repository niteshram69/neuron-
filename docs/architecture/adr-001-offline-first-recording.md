# ADR 001: Device-native, offline-first workout recording

**Status:** Accepted for proof of concept  
**Date:** 2026-10-09

## Context

Neuron needs to ingest workouts from phones, Wear OS watches, and supported Zepp/Amazfit watches. Network access, phone proximity, background execution, and sensor access differ considerably by platform. A phone-only tracker would make a Wear OS workout dependent on a relay device and would not meet the platform goal.

## Decision

Each recording-capable device owns its workout while it is being recorded:

- Mobile: React Native with a native location bridge and local SQLite
  persistence. Health Connect has a separately isolated, preview-only bridge in
  the optional `healthImport` flavor; it is excluded from the standalone
  recorder (see ADR-002).
- Wear OS: Kotlin with Health Services `ExerciseClient`, Room, a foreground service, and direct-cloud or phone-relayed upload.
- Zepp OS: JavaScript Mini Program plus a Zepp Side Service where supported; actual capability is verified per device.

Every recorder creates the same canonical workout object. It preserves a stable workout UUID, source, device UUID, timestamped samples, and batch sequence number. The backend ingests batches idempotently and never asks a device to delete local data until a successful acknowledgment is persisted.

## Consequences

- Wear OS can work without phone proximity and synchronize later.
- Zepp functionality is deliberately capability-driven; feature parity is not promised before hardware validation.
- Duplicates from phone, watch, and provider import require a later source-lineage and deduplication stage.
- A shared schema avoids forcing Kotlin and Zepp code into the React Native runtime.
