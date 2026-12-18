# Eedi offline check of our knowledge-tracing engine

**Status: not run yet.** The Eedi data could not be downloaded from the Claude Code session on 2026-12-18: the session's network
proxy refused Eedi's own download host (dqanonymousdata.blob.core.windows.net), eedi.com and huggingface.co. Everything is ready to
run in GitHub Actions (`.github/workflows/eedi-sim.yml`); the run overwrites this file with the numbers and adds
`eedi_sim_metrics.json` next to it.

## What it will run

- Data: public Eedi NeurIPS 2020 Education Challenge, tasks 1-2 (about 15.9M answers, 119k students, 27.6k questions).
- Split by student, seed 2020: 80% training students (used only for baseline 2), 20% test students (all of them; about 24k).
- Skills: each question's deepest (leaf, level-3) subject in Eedi's tree; top-level topic = its level-1 subject.
- Engine: the live KT functions (`backend/src/services/kt/engine.ts`) with live defaults (L0 0.2, T 0.1, S 0.1, H 7 days,
  multiple-choice guess 1/4). Nothing is fitted or tuned. P(correct) = P(L)(1-S) + (1-P(L))G before each answer.
- Next quiz score: for each quiz attempt after a student's first, the KT state at the quiz start predicts every question;
  point = mean P(correct), 80% range from independent per-question answers.
- Baselines: (1) student's running accuracy, (2) question's accuracy among training students, (3) student's last quiz score.
- Metrics on test students: next-answer AUC, log-loss, Brier; next-quiz MAE (points) and 80%-range coverage; by top-level
  topic and for the 20 busiest skills.

## How to run

- In GitHub Actions: push the branch `claude/tutor-lms-eedi-sim` (or run the `eedi-sim` workflow by hand). CPU only, no
  secrets; about a minute of compute after the download.
- Locally, from `backend/`: `npx tsx src/scripts/eediSim.ts --data <folder with the Eedi csv files> --out ../docs/tutor`.

The script was checked end to end on a made-up dataset in Eedi's file format (no real numbers come from that check).
