# Device compatibility matrix

No Zepp/Amazfit device is marked supported until it has passed the proof-of-concept tests on physical hardware.

| Platform | Candidate hardware | Local workout persistence | Heart rate | GPS route | Sync route | Status |
|---|---|---:|---:|---:|---|---|
| Wear OS 3+ | Galaxy Watch8 first target; other watches capability-gated | Watch SQLite | Health Services, permission gated | GPS-assisted metrics; route persistence pending | Future opt-in phone relay | Native app implemented; pending physical validation |
| Zepp OS | Exact Amazfit model to be selected | Test | Test | Test | Zepp Side Service | Pending hardware/API check |
| Android | Android 7+ phone (minimum SDK; physical validation required per OS/device) | On-device SQLite | Device dependent | On-device route sketch | Future opt-in companion sync | Standalone v1 |
| iOS | iOS 16+ iPhone | Planned | HealthKit import | Test | Future opt-in companion sync | Planned |

Record OS version, firmware, permissions, sampling interval, battery consumption, and sync result for every test. A device only becomes **supported** when its declared capabilities have repeatable test evidence.
