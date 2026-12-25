# F1Sandbox Project Rules

## Git Auto-Commit & Push Per Feature

- After completing and verifying each feature or meaningful change (backend tests and/or frontend build passing as applicable), automatically commit and push the update to GitHub (`origin main`).
- Stage only the intended project files — never commit build artifacts, caches, temporary screenshots, or secrets (`.env`, credentials, tokens).
- Use concise Conventional Commit messages (`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`).
- Never use force-push (`--force` / `--force-with-lease`).
- If `git push` fails due to authentication, remote divergence, or branch protection, report the exact error clearly and stop rather than bypassing it.
