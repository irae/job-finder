# Pipeline Runs and the shared Pipeline engine

We keep Pipeline Run membership and outcomes, Run sessions, calls, events, and diagnostics in the single `jobs.sqlite` database in WAL mode. `run_jobs` persists a Run's fixed Job selection and per-Job outcomes; `pipeline_digest` plus the canonical selection identifies an unfinished Pipeline Run that can be resumed. A Run session snapshots the Pipeline configuration it executes. The existing Unique Prompt auto-resume rule remains for historical Prompt Runs only.

Intake, Pipeline Runs, and Preview/manual retry use one Pipeline engine for attempts and shared per-Job coordination. Intake remains a serial in-process worker and the dispatcher enqueues Job IDs only. The dispatcher is replaceable; queue state is not a second source of truth. Historical migrations remain immutable; schema changes, including removal of legacy Description Check migration flags, land in numbered forward migrations.
