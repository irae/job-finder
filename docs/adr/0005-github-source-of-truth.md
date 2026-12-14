# GitHub is the source of truth; everything pushed is public

The repository and issue tracker live on public GitHub, and every pushed branch and filed issue or pull request is public; local denylist hooks guard personal data and secrets. GitHub Actions verifies changes, while deploys reach the home server by polling because GitHub cannot reach the private network. This replaces Forgejo as the source of truth.
