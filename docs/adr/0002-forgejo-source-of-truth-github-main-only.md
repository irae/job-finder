# Forgejo is the source of truth; GitHub gets only `main`

Superseded by [ADR 0005](0005-github-source-of-truth.md).

Development, issues, pull requests, CI and deploys stay on the maintainer's private Forgejo, and the public GitHub repository receives `main` and nothing else, published by the owner only. Mirroring all branches or moving the tracker to GitHub was rejected: prototype branches, PR refs and agent checkpoints carry history and context that were never meant to be public, and a second tracker would split the record. Privacy rests on the local commit hooks and Forgejo's merge template, not on a publish-time scan. Consequence: GitHub issues and pull requests are not monitored.
