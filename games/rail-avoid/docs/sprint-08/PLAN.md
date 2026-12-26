# Sprint 08: a reason to play the next run

Started 2026-12-26 on `feature/railavoid-sprint-08`, stacked on PR #67.

## Goal

RailAVOID should be readable on a phone, have a first miniboss worth remembering, have a fair
first boss, and make map events feel tied to where they happen. Work continues in rounds until
the gates below pass. Merging and publishing remain Shane's decision.

## Round 1

| Slice | Owner's files | Gate |
|---|---|---|
| Touch and route choice | `src/ui/**` except `expedition.ts` | Every route is selectable by touch even when lines share a town; touch players see touch hints |
| Spike Captain miniboss | `src/sim/expedition.ts`, `src/core/expeditionRules.ts`, `src/core/types.ts`, `src/core/trackEncounters.ts`, `src/ui/expedition.ts` | One visible tell, two proven counters, preview equals resolution |
| Iron Wagon fairness | `src/sim/bosses.ts`, `src/core/config.ts`, `verify/balance/**` | Causes of defeat measured before any tuning; confirmed on held-out seeds |
| Events with a sense of place | `src/core/events.ts`, `src/core/passengerEvents.ts`, `src/core/eventRequirements.ts`, `src/sim/simEvents.ts` | Shrine arrival is illustrated from existing art; three event families depend on weather or location |

## Round 1 results

- **Routes and touch:** stops that share a town slide back along their own rails, so each can be tapped. Touch players see touch wording; keys still work.
- **Spike Captain:** marks one person, then strikes the next round for 80. Guard, Swap and the surveyor's flare each counter it differently. He uses the Iron Sentinel art for now.
- **Iron Wagon:** hard but fair. The cannon does 89% of train damage. Players now get one early notice, and the misleading ram tip is corrected. No combat numbers changed. The notice did not measurably change scripted survival.
- **Events:** rain, ashfall, night and one per main line. The shrine is illustrated with the existing ruin scene.

## Later rounds, in order

1. Small fixes found in round 1: Stowaway and Birthday offer choices the player cannot afford; "One Lantern in the Rain" can appear in dry weather; relic descriptions clip at 390px; Menu clips at 1024x768 on touch; the Iron Wagon notice can be missed while a panel is open.
2. Purchase and reorder previews for power and heat before committing.
3. Spike Captain difficulty, art, placement and frequency, after a playtest. At full health, ignoring the mark costs health but rarely the fight.
4. A hardware frame-rate pass and a save-compatibility check from the live version.

## Rules

- No new art, dependencies, currencies or XP system.
- No platform, account, database or billing changes.
- Scripted-player results are evidence about the simulation, not human win rates.
- Blocked-track encounters stay opt-in until placement is approved.
