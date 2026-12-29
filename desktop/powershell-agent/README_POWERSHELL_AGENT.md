# AH TRADING — Windows PowerShell Companion Agent

Google AI Studio Build Preview runs inside a Linux browser/cloud environment and does not have direct access to your Windows PC's PowerShell.

To enable real Windows execution from **AH ADMIN IDE → Terminal (PowerShell profile)**, explicitly install and run this authenticated companion agent on your Windows computer.

## Security Model
- Requires an administrator-generated token (`AH_PS_AGENT_TOKEN`, **32+ characters**).
- Refuses to start without a valid token and project root.
- Uses constant-time Bearer token verification (`crypto.timingSafeEqual`).
- Binds to `127.0.0.1` by default (no public shell exposure).
- Strictly executes allowlisted commands only (`shell: false`, no arbitrary shell string interpolation):
  - `npm install`
  - `npm run dev`
  - `npm run build`
  - `npm run lint`
  - `npm test`
  - `npx tsc --noEmit`
  - `git status`
  - `git branch`
  - `git log`
- Supports session isolation, process cancellation (`Stop`), output size caps (512 KB), and execution timeouts.

## Setup on Windows (PowerShell)

1. Generate a strong random token (32+ characters):
   ```powershell
   $token = -join ((1..48) | ForEach-Object { '{0:x}' -f (Get-Random -Max 16) })
   Write-Host $token
   ```

2. Start the companion agent pointing at your local AH TRADING folder:
   ```powershell
   $env:AH_PS_AGENT_TOKEN = $token
   $env:AH_PS_PROJECT_ROOT = "C:\path\to\your\ah-trading"
   $env:AH_PS_AGENT_PORT = "4789"
   node desktop/powershell-agent/ah-powershell-agent.mjs
   ```

3. On the AH TRADING server (never in browser `VITE_*` variables), set:
   ```
   POWERSHELL_AGENT_URL=http://127.0.0.1:4789
   POWERSHELL_AGENT_TOKEN=<the same token>
   ```
   *(If AH TRADING is hosted remotely instead of on the same PC, expose the agent only over an encrypted private tunnel/VPN with HTTPS, never directly over public HTTP.)*

4. Open **AH ADMIN IDE → Terminal**, switch profile to **Windows PowerShell**, and verify the badge shows **WINDOWS POWERSHELL CONNECTED**.
