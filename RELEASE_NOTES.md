# Bluelocke v1.27.2-beta.1 — Kia Europe sign-in test

Targets Kia Europe sign-in that shows “Login Successful” and then “Unable to load your vehicle,” with HTTP 400 in the debug logs. Updates Kia token exchange and refresh to use the current signed requests, reuses existing saved sessions, and gives clearer authentication errors.

Based on stable v1.27.1. This beta needs confirmation on a live Kia Europe account, including the reported Kia EV3 in Spain.

## Install and test

1. Download the attached **bluelocke.js**.
2. Replace all code in your existing Bluelocke script in Scriptable and save. **Keep the same script name** to reuse your account and settings.
3. Run it directly in Scriptable with manufacturer **Kia** and region **Europe**, and complete sign-in if requested.
4. Confirm **v1.27.2-beta.1** in About, check that the vehicle and status load, then run it again and refresh your widget.

Please report whether sign-in and subsequent runs work. If it still fails, enable **Diagnostic logging** under **Settings → Help & Support → Troubleshooting**, reproduce it, and use **Share Debug Logs** to send fresh redacted logs.

Validation: all **385 automated tests** pass, including simulated Kia EV3 loading, existing-session refresh, signed requests, rejected token exchanges, and Hyundai regression checks. TypeScript, lint, production build, and generated-script syntax checks pass. Live Kia Europe testing is pending.

This is a manually installed prerelease. The stable release remains **v1.27.1**.
