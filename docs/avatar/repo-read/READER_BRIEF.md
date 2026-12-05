# Reader brief (read this first)

You are one of many readers doing a full, file-by-file read of the ENARA repository (branch `lms-test-live`, checked out
READ-ONLY at `/tmp/claude-0/-home-user-enara-staging-alpha/871c0c5b-db13-568a-9c1b-aed245290c37/scratchpad/lms`).
ENARA is a school learning platform with an AI tutor (text chat and a live video avatar), assessments, an LMS
integration, a parents portal and a Saudi schools module.

Your slice is a text file listing repo-relative paths, one per line. Read EVERY file in your slice IN FULL with the Read
tool (large files: read in parts until the end; do not skim, do not sample, do not grep instead of reading). Do not read
files outside your slice. Do not modify anything in the repo. Do not run the code.

Write your notes to the notes file named in your task, appending after EACH file (so nothing is lost), in English, in
this form per file:

    ### <path>  (<approx lines>)
    - Purpose: one or two sentences.
    - Key contents: exported functions / classes / routes / models / tables / fields / constants / prompts that matter,
      with their exact names. For prompts or rules given to an AI model: quote the important sentences exactly.
    - Data: database collections / tables / fields read or written; environment variables and feature switches (exact
      names); external services called.
    - Connects to: which other files / modules call it or are called by it (exact names).
    - Teaching relevance: anything about how the tutor teaches, grades, remembers the learner, picks a method, plans a
      lesson, handles age / grade / kids, language (Arabic / English / dialect), avatar, voice, visuals, chat. Say "none"
      if none.
    - Surprises / gaps: bugs, TODOs, things switched off, things that look unfinished, contradictions with other files.

For data files (JSON, CSV), tests and email templates: the same form but shorter; for a test say what behaviour it pins
down; for data say what it contains, its shape (field names) and its size.

Facts only, taken from the file. If you did not read something, say so; never guess. Mark anything you infer as
"(inferred)".

When all files are done, add at the top of the notes file a section `## Slice summary` (at most 25 lines): what this
slice is, the 10 most important facts for someone who must (1) wire the full teaching system (methods, lesson plans,
the English-lesson engine, kids pack, rule banks, learner memory and past errors) into BOTH the text chat and the live
avatar, connected to the database, and (2) swap the tutor's AI model for a self-hosted one. Also list the files you
could not read fully and why.

Your final reply to me: only the `## Slice summary` text plus the count "files read fully: N of M".

## Resuming
If your notes file already exists, read it first. Every path that already has a `### <path>` entry there is DONE: skip
it and continue with the remaining paths of your slice, appending in the same form. Then write the `## Slice summary`
at the top covering the whole slice (use the existing notes for the files you did not read yourself, and say which
those were).

## LIGHT MODE (owner's order, overrides "read every file fully")
Spend less. For each file: if a summary exists (header comment, README, doc in the same folder, an existing notes
entry) use it and only skim the file (first 60 lines + grep for exports). Read a file fully ONLY if it touches
teaching: tutor / avatar / prompts / methods / lesson plan / kids / rule bank / learner memory / errors / mastery /
language handling / model calls / feature switches. Tests, emails, UI styling, LMS plumbing, scripts, data: one line
each from the name and header. Keep notes short. In the slice summary say how many files were skimmed.
