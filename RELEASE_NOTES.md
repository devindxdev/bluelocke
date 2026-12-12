# Bluelocke v1.27.2-beta.4 — Kia Europe session recovery

Fixes a reproducible session-recovery bug that can leave Kia Europe Shortcuts and widgets requiring another manual sign-in after a temporary service failure.

Bluelocke now saves renewed Kia credentials before requesting the vehicle-access token. If that second request fails or is interrupted, the next run can resume using the saved session. Network errors, timeouts, rate limits, and server errors no longer automatically open the manual Kia login page. Kia can still require a new sign-in if it explicitly rejects the saved refresh credentials.

## Install and test

1. Download the attached **bluelocke.js** and replace the code in your existing Scriptable script. **Keep the same script name and settings**.
2. Confirm **v1.27.2-beta.4** in About. If your session already needs a login, complete it once in Scriptable.
3. Run your existing Shortcut, then run it again. Test it later as well, including after about an hour when the session may need renewing.
4. If a run fails, note how long it was since the last successful run. Enable **Diagnostic logging** under **Settings → Help & Support → Troubleshooting**, reproduce the failure, and use **Share Debug Logs** to share fresh redacted logs **before signing in manually again**.

This fixes a verified failure path in simulated requests. Logs from an affected live Kia account are still needed to confirm whether it explains the reported repeated login problem.

Includes the earlier Kia sign-in fix and door-lock Shortcut commands. `lockstatus` retains **“Locked all doors of your vehicle”**. Existing `checker` and `auto` behavior is unchanged.

Validation: **428 automated tests** pass, including separate Shortcut/widget launches, interrupted refreshes, rotated-token persistence, retryable errors, explicitly rejected credentials, and existing authentication/Shortcut regressions. TypeScript, lint, build, and generated-script syntax checks pass.

This is a manually installed prerelease. The stable release remains **v1.27.1**.
