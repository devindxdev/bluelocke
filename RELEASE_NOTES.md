# Bluelocke v1.27.2-beta.3 — Door-lock notification wording

Changes the successful `lockstatus` notification to **“Locked all doors of your vehicle”**. Includes the door-lock checks from beta.2; the existing `checker` and `auto` commands retain their behavior.

Adds two read-only Shortcut commands alongside the existing Auto-lock checker:

- **`lockstatus`** returns a message ready for a notification: “Locked all doors of your vehicle”, at least one door unlocked/open, or unable to confirm.
- **`lockchecker`** returns the text **`true`**, **`false`**, or **`unknown`** for your own If actions. Compare with the exact text; treat `unknown` as unable to confirm.

Where the service supplies individual door sensors, all four lock readings are required for a locked confirmation. Other regions use their all-door lock flag. A failed or timed-out lookup, incomplete lock data, or a reported vehicle time older than two minutes produces `unknown` instead of a success notification. Checks use the vehicle service's latest report; updates can take time after a lock command.

## Add the notification

1. Download the attached **bluelocke.js**, replace the code in your existing Scriptable script, and keep its existing name and settings.
2. In Shortcuts, add Scriptable's **Run Script**, choose **bluelocke**, and set **Shortcut Input** to **`lockstatus`**.
3. Add **Show Notification** and use the **Run Script** result as its text. You can set the title to **Bluelocke**.
4. To run this after Auto-lock, start with a **Wait 30 seconds** action before the new check, allowing time for the service to update. If the result is unable to confirm, refresh the vehicle status and check again.

For custom notifications, use `lockchecker` and branch on `true`, `false`, and `unknown`. The existing `checker` still checks whether Auto-lock should run.

Includes beta.1's Kia Europe sign-in and token-refresh fix. Based on stable v1.27.1; live Kia and iPhone Shortcut testing remains pending.

Validation: **419 automated tests** pass, including all-door and partial reports, regional status parsing, stale data, timeouts, Shortcut command routing, notification text, and the existing Kia sign-in regressions. TypeScript, lint, production build, and generated-script syntax checks pass.

This is a manually installed prerelease. The stable release remains **v1.27.1**.
