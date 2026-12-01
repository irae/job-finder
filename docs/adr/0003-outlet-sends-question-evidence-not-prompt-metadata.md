# `<Outlet>` sends Question evidence, not Prompt metadata

`<Outlet>` includes each Question and its resolved Judgment, but not the parent Prompt title or Question kind label. Titles and kind labels are presentation metadata, not evidence for JEV's Final Score. This intentionally differs from the Detailed view, which can show that context; do not add it back to `<Outlet>`.
