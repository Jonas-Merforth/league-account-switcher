import fs from 'node:fs';
import path from 'node:path';
import { ACCOUNT_SWITCH_BLOCKING_PHASES, DEFAULT_LEAGUE_PATH, RIOT_CLIENT_ONLY_LAUNCH_ARGS } from './constants.js';
import { getRiotSessionFilePath, resolveRiotClientServicesPath } from './config.js';
import { RiotClientApi, isAuthorizedState } from './riotClient.js';
import { submitRiotLoginThroughControls } from './riotLoginAutomation.js';
import { dpapiProtect, dpapiUnprotect } from './secrets.js';
import { isLeagueRunning, killRiotAndLeague, launchRiotClient, prefillRiotLogin } from './riotControl.js';
import { getLobbyInviteStatus, joinFriendLobby, prepareCurrentLobbyForSwitch } from './lobbyInvite.js';
import { canRestartSwitchStatus } from './switchRetry.js';
import {
  describeSessionAge,
  hasPersistedSession,
  hasSnapshot,
  loadAccounts,
  normalizeAccount,
  readSnapshot,
  redactAccount,
  removeSnapshotDir,
  saveAccounts,
  writeSnapshot
} from './accountStore.js';
import { bundlePrimaryYaml, readSessionBundle, writeSessionBundle } from './sessionBundle.js';

// How long to wait for the Riot Client to sign in via a restored session before falling back to
// the login-form path; a shorter wait when there is no saved session (we expect a login screen).
const RESTORE_LOGIN_WAIT_MS = 30_000;
const NO_SESSION_WAIT_MS = 12_000;
const BACKGROUND_PREFILL_WAIT_MS = 30_000;
const CAPTCHA_GRACE_MS = 120_000;
const LOGIN_POLL_INTERVAL_MS = 100;
const IDENTITY_POLL_INTERVAL_MS = 150;
const IDENTITY_ATTEMPTS = 65;
// Maximum wait for Riot's post-sign-in state (EULA / main UI) before issuing the League launch.
// Usually resolves in ~400-700ms once GET /eula/v1/agreement reports Accepted.
const LEAGUE_LAUNCH_SETTLE_MS = 4_000;
const LEAGUE_LAUNCH_READY_POLL_MS = 150;
const LEAGUE_LAUNCH_TRANSIENT_RETRIES = 6;
const LEAGUE_LAUNCH_TRANSIENT_RETRY_MS = 300;
// If the client sits on the login screen this long, the restored session was rejected; stop waiting
// and fall back to the typed login instead of burning the full restore timeout. Measured (2026-07-03
// logs): a valid restored session goes ECONNREFUSED -> authorized ~3s after launch and NEVER reports
// needs_authentication, so a short sustain is enough; the pre-type probe before typing is the
// backstop if a valid session ever signs in late.
const LOGIN_SCREEN_BAIL_MS = 2_000;
// The former 3s user-warning countdown also gave an unusually late valid restore more time to win.
// Keep a much shorter auth-only backstop before an expired saved session starts background typing.
const LATE_RESTORE_GRACE_MS = 500;
// League launch verification: a previously-running League can leave residue that no-ops a single
// launch, so command the launch, wait for League's lockfile to appear, and retry if it doesn't.
const LEAGUE_UP_WAIT_MS = 15_000;
const LEAGUE_POLL_INTERVAL_MS = 150;
const LEAGUE_LAUNCH_ATTEMPTS = 3;
const GRACEFUL_QUIT_WAIT_MS = 9_000;
const GRACEFUL_QUIT_POLL_INTERVAL_MS = 75;
// League's lockfile appears before all LCU plugins are necessarily ready. Keep the switch alive long
// enough for gameflow to answer before using the captured party ID to rejoin the previous lobby.
const LOBBY_REJOIN_READY_WAIT_MS = 30_000;
const LOBBY_REJOIN_POLL_INTERVAL_MS = 200;
const LOBBY_REJOIN_CONFIRM_WAIT_MS = 5_000;
// A real logged-in session YAML is ~2.5KB; an empty/signed-out one is ~0.5KB (just the device id).
const MIN_SESSION_YAML_BYTES = 1_000;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 'unknown' means the auth endpoint 404'd (RSO plugin still loading right after launch), NOT that
// someone is signed in — treating it as success would skip the typed-login fallback.
export function probeSignedIn(probe) {
  return Boolean(probe?.running && isAuthorizedState({ type: probe.authType }));
}

export function identityMatchesAccount(account, identity) {
  if (!identity?.puuid) return false;
  const normalize = (value) => String(value || '').trim().toLowerCase();
  if (account.puuid) return normalize(account.puuid) === normalize(identity.puuid);
  if (account.username && identity.username) return normalize(account.username) === normalize(identity.username);
  const expected = normalize(account.lastSummonerName);
  const actual = normalize(identity.riotId);
  if (!expected || !actual) return false;
  return expected.includes('#') ? expected === actual : expected === normalize(identity.gameName);
}

// The lockfile and gameflow phase can become available a few seconds before the lobby plugin is
// willing to create/join a lobby. Riot reports that startup race as a 423 RPC_ERROR rather than a
// conventional "not ready" response, so it is safe to retry only this narrow rejection.
function isTransientLobbyStartupError(error) {
  return /Gameflow prevented a lobby/i.test(String(error?.message || ''));
}

export function isLeagueAlreadyLaunchedError(error) {
  return /\b423\b|already_launched/i.test(String(error?.message || ''));
}

export function isTransientLeagueLaunchError(error) {
  return /\b(464|503)\b|eula_not_accepted/i.test(String(error?.message || ''));
}

function idleStatus() {
  return {
    busy: false,
    id: null,
    label: null,
    stage: 'idle',
    message: 'Idle',
    error: null,
    startedAt: null,
    finishedAt: null
  };
}

export function accountSwitchExecution({ clientOnly = false, repairOnly = false } = {}) {
  return {
    launchArgs: clientOnly ? RIOT_CLIENT_ONLY_LAUNCH_ARGS : undefined,
    launchLeague: !clientOnly,
    applySettings: !repairOnly,
    notifySwitched: !repairOnly
  };
}

// Orchestrates the account switch: guard against closing a live game, kill processes, swap in the
// saved Riot session (fast path) or prefill the login form (fallback), wait for sign-in, then
// capture a fresh session. Holds the account list and an in-memory switch status the UI polls.
export class AccountManager {
  constructor({
    lcuClient,
    riotClient,
    getServicesPath,
    getSessionFilePath,
    getLoginBackgroundWindowHandle,
    getSessionVerification,
    log,
    onSwitched,
    onSessionCaptured,
    settingsSync
  } = {}) {
    this.lcu = lcuClient;
    this.riot = riotClient ?? new RiotClientApi();
    this.getServicesPath = getServicesPath ?? resolveRiotClientServicesPath;
    this.getSessionFilePath = getSessionFilePath ?? getRiotSessionFilePath;
    this.getLoginBackgroundWindowHandle = getLoginBackgroundWindowHandle ?? (() => '0');
    this.getSessionVerification = getSessionVerification ?? (() => null);
    this.log = log ?? (() => {});
    // Capture before closing, copy/lock before launch, verify after readiness, then always unlock.
    // A capture failure aborts before shutdown so the user's latest settings are not discarded.
    this.settingsSync = settingsSync ?? { apply: () => false, release: () => {} };
    // Whether apply() left the Config files read-only, so every switch outcome (success, League not
    // up, failure) owes a _releaseSettingsLock() — the lock must never outlive the switch.
    this._settingsLockActive = false;
    // Fired after a successful switch (the new account is signed in). Used to refresh per-account
    // state such as the ARAM Mayhem available-champion list. Runs in the background; its failures
    // never affect the switch result.
    this.onSwitched = onSwitched ?? (() => {});
    // Fired whenever a saved-session snapshot is refreshed. Background Friends auth can validate
    // it opportunistically without making account switching wait on Riot's remote auth service.
    this.onSessionCaptured = onSessionCaptured ?? (() => {});
    this.accounts = loadAccounts();
    this.currentAccountId = null;
    this.switchStatus = idleStatus();
    this._activeSwitch = null;
    this._switchRunId = 0;
  }

  // Reload the account list from disk. Useful when another process (e.g. the automation app, which
  // shares this store) may have changed accounts.json since we loaded it.
  reload() {
    this.accounts = loadAccounts();
    return this.listAccounts();
  }

  // Best-effort: on launch, if the Riot Client is already running and signed in, mark the matching
  // account active (currentAccountId isn't persisted across restarts). Never throws.
  async detectCurrent() {
    if (this.switchStatus.busy) return this.currentAccountId;
    try {
      if (!this.riot.isRunning()) {
        this.currentAccountId = null;
        return null;
      }
      const identity = await this.riot.getIdentity().catch(() => null);
      if (!identity) {
        this.currentAccountId = null;
        return null;
      }
      const matches = this.accounts.filter((account) => identityMatchesAccount(account, identity));
      const match = matches.length === 1 ? matches[0] : null;
      this.currentAccountId = match?.id ?? null;
      if (match && (match.puuid !== identity.puuid || match.lastSummonerName !== identity.riotId)) {
        match.puuid = identity.puuid;
        if (identity.riotId) match.lastSummonerName = identity.riotId;
        this._save();
      }
    } catch {
      // Detection is optional; a transient local-client error should not invent a new account.
    }
    return this.currentAccountId;
  }

  listAccounts() {
    const now = new Date();
    return this.accounts.map((account) => ({
      ...redactAccount(account),
      hasSession: hasSnapshot(account.id),
      isCurrent: account.id === this.currentAccountId,
      sessionAge: describeSessionAge(account.sessionCapturedAt, now),
      sessionVerification: this.getSessionVerification(account, now.getTime())
    }));
  }

  getStatus() {
    return this.switchStatus;
  }

  async addOrUpdate({ id, label, username, password, region } = {}) {
    const existing = id ? this.accounts.find((account) => account.id === id) : null;
    let passwordEnc = existing?.passwordEnc ?? '';
    if (typeof password === 'string' && password.length > 0) {
      passwordEnc = await dpapiProtect(password);
    }
    const merged = normalizeAccount({
      id: existing?.id,
      label,
      username,
      region,
      passwordEnc,
      lastSummonerName: existing?.lastSummonerName ?? null,
      sessionCapturedAt: existing?.sessionCapturedAt ?? null,
      ranks: existing?.ranks ?? null
    });
    if (existing) {
      this.accounts = this.accounts.map((account) => (account.id === existing.id ? merged : account));
    } else {
      this.accounts.push(merged);
    }
    this._save();
    this.log(`Account saved: ${merged.label}.`);
    return redactAccount(merged);
  }

  remove(id) {
    const existed = this.accounts.some((account) => account.id === id);
    if (!existed) throw new Error('Account not found.');
    this.accounts = this.accounts.filter((account) => account.id !== id);
    removeSnapshotDir(id);
    if (this.currentAccountId === id) this.currentAccountId = null;
    this._save();
    this.log('Account removed.');
    return true;
  }

  // Snapshot the currently-signed-in Riot session into this account (run after a manual login with
  // "Stay signed in" checked). Gracefully quits the Riot Client first so its rotated RSO tokens are
  // flushed to disk — capturing a running client saves a stale, server-invalidated token. This
  // closes the Riot Client.
  async captureCurrent(id, { force = false } = {}) {
    const account = this._require(id);
    const name = await this.riot.getSignedInName().catch(() => null);
    // Guard against capturing a DIFFERENT account's session into this one by mistake: if this account
    // was captured before and the Riot Client is now signed in as someone else, refuse (unless forced)
    // instead of silently overwriting it. (Same check the switch flow uses for the outgoing account.)
    if (!force && name && this._identityMismatch(account, name)) {
      return {
        account: redactAccount(account),
        persisted: false,
        mismatch: true,
        signedInName: name,
        warning: `The Riot Client is signed in as "${name}", not "${account.lastSummonerName}". Capturing would overwrite ${account.label} with that session.`
      };
    }
    await this._gracefulQuitAndWait();
    // Stop League as well, so it cannot respawn a fresh Riot Client mid-capture (which would relaunch
    // the client and could overwrite the just-flushed session file).
    await killRiotAndLeague();
    this.currentAccountId = null;

    let manifest;
    try {
      manifest = readSessionBundle(this._riotClientDir());
    } catch {
      throw new Error('Could not read the Riot session files. Make sure the Riot Client is installed and you have signed in.');
    }
    const yaml = bundlePrimaryYaml(manifest);
    const persisted = hasPersistedSession(yaml) && yaml.length >= MIN_SESSION_YAML_BYTES;
    if (!persisted) {
      return {
        account: redactAccount(account),
        persisted: false,
        warning: 'No "Stay signed in" session was found. Sign in with "Stay signed in" checked, then capture again.'
      };
    }
    await this._saveSnapshot(id, manifest);
    account.sessionCapturedAt = new Date().toISOString();
    if (name) account.lastSummonerName = name;
    this._save();
    this.log(`Captured session for ${account.label} (Riot Client was closed to save a valid token).`);
    this._afterSessionCaptured(account, 'manual-capture');
    return { account: redactAccount(account), persisted: true, warning: null };
  }

  // True when this account was previously captured under a different signed-in name. Compares against
  // lastSummonerName (which also came from getSignedInName, so it's an apples-to-apples check). An
  // account that was never captured returns false — we can't reliably compare, so we don't block.
  _identityMismatch(account, name) {
    const known = String(account.lastSummonerName || '').trim().toLowerCase();
    if (!known) return false;
    const legacyUsername = String(account.username || '').trim().toLowerCase();
    if (legacyUsername && known === legacyUsername) return false;
    return known !== String(name || '').trim().toLowerCase();
  }

  // Kicks off the switch and returns immediately; the UI polls getStatus() for progress.
  // forceLogin ignores any saved session and drives a fresh typed sign-in (with "Stay signed in"
  // checked), then captures. Used to repair an account whose saved session the Riot Client accepts
  // but which was never persisted with "Stay signed in", so headless cookie reauth (the friend fetch)
  // is refused — a fresh typed login mints a properly-persistable session.
  startSwitch(id, {
    force = false,
    forceLogin = false,
    clientOnly = false,
    repairOnly = false,
    captureSettings = true,
    lobbyRejoinTarget = null
  } = {}) {
    const account = this._require(id);
    if (this.switchStatus.busy) {
      throw new Error('A switch is already in progress.');
    }
    if (forceLogin && !(account.username && account.passwordEnc)) {
      throw new Error(`${account.label} has no stored username/password, so it can't be re-logged-in automatically. Add credentials, or sign in manually with "Stay signed in" checked and capture.`);
    }
    return this._startSwitchRun(account, { force, forceLogin, clientOnly, repairOnly, captureSettings }, { lobbyRejoinTarget });
  }

  _startSwitchRun(
    account,
    { force = false, forceLogin = false, clientOnly = false, repairOnly = false, captureSettings = true } = {},
    { restarting = false, lobbyRejoinTarget = null } = {}
  ) {
    const runId = ++this._switchRunId;
    this._activeSwitch = {
      id: account.id,
      options: {
        force: Boolean(force),
        forceLogin: Boolean(forceLogin),
        clientOnly: Boolean(clientOnly),
        repairOnly: Boolean(repairOnly),
        captureSettings: Boolean(captureSettings)
      },
      runId,
      lobbyRejoinTarget
    };
    this.switchStatus = {
      busy: true,
      id: account.id,
      label: account.label,
      stage: restarting ? 'restarting' : 'starting',
      message: restarting
        ? `Retrying login for ${account.label}…`
        : forceLogin
          ? `Preparing to re-login ${account.label}…`
          : `Preparing to switch to ${account.label}…`,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null
    };
    this.log(`Account switch ${restarting ? 'restarted' : 'started'}: ${account.label}${forceLogin ? ' (forced re-login)' : ''}.`);
    this._runSwitch(account, { force, forceLogin, clientOnly, repairOnly, captureSettings }, runId).catch((error) => {
      if (error?.code === 'SWITCH_RUN_CANCELLED' || !this._isCurrentSwitchRun(runId)) {
        this.log(`Account switch: ignored stale switch run for ${account.label}.`);
        return;
      }
      this._releaseSettingsLock(); // a failed switch must not leave the Config files read-only
      this._failSwitch(error.message, runId);
    });
    return this.getStatus();
  }

  async restartCurrentSwitch() {
    const current = this._activeSwitch;
    if (!this.switchStatus.busy || !current) {
      throw new Error('No account switch is currently running.');
    }
    if (!canRestartSwitchStatus(this.switchStatus)) {
      throw new Error('Retry is only available while the switch is waiting for login typing.');
    }

    const account = this._require(current.id);
    const options = { ...current.options };
    const lobbyRejoinTarget = current.lobbyRejoinTarget || null;
    const cancelledRunId = current.runId;
    this._switchRunId += 1;
    this._activeSwitch = { ...current, runId: this._switchRunId };
    this._releaseSettingsLock();
    this.switchStatus = {
      ...this.switchStatus,
      stage: 'restarting',
      message: `Retrying login for ${account.label}… closing Riot/League first.`,
      error: null
    };
    this.log(`Account switch: retry requested for ${account.label}; cancelling run ${cancelledRunId}.`);

    try {
      await killRiotAndLeague();
    } catch (error) {
      this.log(`Account switch: retry cleanup failed (${error.message}); restarting anyway.`, 'warn');
    } finally {
      this._clearLeagueLockfile();
    }
    return this._startSwitchRun(account, options, { restarting: true, lobbyRejoinTarget });
  }

  async _runSwitch(account, { force, forceLogin = false, clientOnly = false, repairOnly = false, captureSettings = true }, runId) {
    this._assertActiveSwitchRun(runId);
    let lobbyRejoinTarget = this._activeSwitch?.lobbyRejoinTarget || null;
    const servicesPath = this.getServicesPath();
    const execution = accountSwitchExecution({ clientOnly, repairOnly });
    this.log(`Account switch: target ${account.label} (${account.id}); RiotClientServices=${servicesPath}; sessionFile=${this.getSessionFilePath()}.`);

    // 1. Don't close a live game unless forced.
    if (!force) {
      const phase = await this._currentLeaguePhase();
      this._assertActiveSwitchRun(runId);
      this.log(`Account switch: League gameflow phase=${phase ?? 'none / not running'}.`);
      if (phase && ACCOUNT_SWITCH_BLOCKING_PHASES.includes(phase)) {
        throw new Error(`League is in ${phase}; switching would close it. Finish first or force the switch.`);
      }
    }

    // Start DPAPI decryption for the target account immediately so it overlaps with settings
    // capture, graceful quit, and process shutdown instead of blocking the session restore.
    const hasSession = !forceLogin && hasSnapshot(account.id);
    const willAutoType = Boolean(account.username && account.passwordEnc);
    const prefetchedSnapshotPromise = hasSession ? this._decryptSnapshot(account.id) : null;
    prefetchedSnapshotPromise?.catch(() => {});
    const prefetchedPasswordPromise = (!hasSession && willAutoType) ? dpapiUnprotect(account.passwordEnc) : null;
    prefetchedPasswordPromise?.catch(() => {});

    // Capture outgoing settings before closing League. This also drains any pending post-game
    // capture, so it cannot run later against the next account's configuration.
    await this._releaseSettingsLock();
    await this.settingsSync.beforeSwitch?.({ captureSettings: execution.applySettings && captureSettings, assertCurrent: () => this._assertActiveSwitchRun(runId) });
    this._assertActiveSwitchRun(runId);

    // 2. Gracefully quit the running client first so the OUTGOING account's rotated tokens flush to
    // disk, then snapshot it. A graceful quit (not a logout) keeps the session valid server-side.
    // When no outgoing account will be snapshotted (e.g. login screen, unknown account, or same
    // account), skip the graceful-quit wait and proceed straight to force-closing.
    let outgoingSavePromise = null;
    if (this.riot.isRunning()) {
      const outgoingName = await this.riot.getSignedInName().catch(() => null);
      this._assertActiveSwitchRun(runId);
      const capturedLobby = await this._leaveLeagueLobbyBeforeSwitch(runId);
      if (capturedLobby) {
        lobbyRejoinTarget = capturedLobby;
        this._rememberLobbyRejoinTarget(capturedLobby, runId);
      }
      this._assertActiveSwitchRun(runId);
      const outgoingAccount = this._findOutgoingAccountToSnapshot(this.currentAccountId, account.id, outgoingName);
      if (outgoingAccount) {
        this._setStage('closing', 'Closing the Riot Client (saving current session)…', runId);
        await this._gracefulQuitAndWait();
        this._assertActiveSwitchRun(runId);
        const prepared = this._prepareOutgoingSnapshot(outgoingAccount, outgoingName);
        if (prepared) {
          outgoingSavePromise = this._commitOutgoingSnapshot(prepared);
        }
      }
    }

    // 3. Force-close any remaining Riot/League processes so the session files can be swapped safely.
    this._setStage('closing', 'Closing Riot Client and League…', runId);
    await killRiotAndLeague();
    this._assertActiveSwitchRun(runId);
    // Remove the stale League lockfile a force-kill leaves behind: it can block the next launch and
    // would otherwise make our "is League up?" check falsely succeed on the old file.
    this._clearLeagueLockfile();

    // 4. Fast path: restore the saved session set. Otherwise (or when forcing a fresh login to repair a
    // non-persistable session) clear any stale session so the login form shows and we type a new one.
    if (hasSession) {
      this._setStage('restoring', `Restoring saved session for ${account.label}…`, runId);
      await this._restoreSnapshot(account.id, prefetchedSnapshotPromise);
      this._logSessionFileState('restored');
    } else if (forceLogin) {
      this._setStage('restoring', `Re-logging in ${account.label} — clearing the old session so a fresh "Stay signed in" login can be typed…`, runId);
      this._clearSessionBundleFiles();
    } else {
      this._setStage('restoring', `No saved session for ${account.label}; a sign-in will be needed.`, runId);
      this._clearSessionFiles();
    }
    this._assertActiveSwitchRun(runId);

    // 4b. Apply the shared settings baseline while everything is closed, locking the files so the
    // account's login sync-down can't overwrite them. Best-effort; a failure must not block the switch.
    if (execution.applySettings) {
      try {
        this._settingsLockActive = Boolean(await this.settingsSync.apply(account));
        this._assertActiveSwitchRun(runId);
      } catch (error) {
        if (error?.code === 'SWITCH_RUN_CANCELLED') throw error;
        this.log(`Account switch: settings baseline apply failed: ${error.message}`, 'warn');
      }
    }

    // Remember the switcher window only while it is genuinely focused. The background script uses
    // this after Riot's login form is ready, and only if Riot itself still owns the foreground.
    // Capturing the handle here avoids changing focus between the username and password fields.
    let loginBackgroundWindowHandle = '0';
    if (willAutoType) {
      try {
        loginBackgroundWindowHandle = String(this.getLoginBackgroundWindowHandle() || '0');
      } catch (error) {
        this.log(`Account switch: could not remember the foreground window (${error.message}); continuing in the background.`, 'warn');
      }
    }

    // 5. Launch the Riot Client (it boots League once signed in). A spawn failure (bad path) fails
    // the switch with a pointer to the fix instead of leaving the UI waiting for a login forever.
    this._setStage('launching', 'Launching Riot Client…', runId);
    try {
      await launchRiotClient(servicesPath, execution.launchArgs);
      this._assertActiveSwitchRun(runId);
    } catch (error) {
      if (error?.code === 'SWITCH_RUN_CANCELLED') throw error;
      throw new Error(`${error.message} — check the Riot Client install (RiotClientInstalls.json).`);
    }
    // Diagnostic: did the client keep our restored session, or reset it to persist:null?
    const clobberCheck = setTimeout(() => this._logSessionFileState('8s-after-launch'), 8_000);
    clobberCheck.unref();

    // 6. Wait for sign-in from the restored session. A valid session reaches "authorized" within a
    // few seconds and never sits on the login screen, so if the client shows needs_authentication for
    // a sustained spell the session was rejected — bail early to the typed-login fallback instead of
    // burning the full timeout.
    // With no saved session the auto-type is certain, so this wait ends on Riot's first explicit
    // request for credentials; the PowerShell path separately waits for the full visual form.
    this._setStage('waiting-login', hasSession
      ? 'Checking the saved session (will auto-type the login if it is not accepted)…'
      : willAutoType
        ? `Waiting for the login form — will sign in ${account.username} in the background…`
        : 'Waiting for the Riot Client login form — sign in manually when it appears.', runId);
    let loggedIn = await this._waitForLogin(
      hasSession ? RESTORE_LOGIN_WAIT_MS : NO_SESSION_WAIT_MS,
      'restored-session',
      {
        bailOnLoginScreenMs: LOGIN_SCREEN_BAIL_MS,
        bailImmediatelyOnLoginScreen: !hasSession,
        runId
      }
    );
    this._assertActiveSwitchRun(runId);

    // 7. Fallback: prefill and submit the real login form.
    if (!loggedIn) {
      if (hasSession) {
        this.log('Account switch: restored session did not auto-sign-in (likely revoked/expired); falling back to login form.', 'warn');
      }
      const password = account.passwordEnc
        ? await (prefetchedPasswordPromise ?? dpapiUnprotect(account.passwordEnc))
        : '';
      if (account.username && password) {
        if (hasSession) {
          this._setStage('logging-in', `Saved session not accepted (was Riot "Sign out" used?); typing the login for ${account.username}.`, runId);
          this.log(`Account switch: saved-session fallback is background-safe; replacing the old countdown with a ${LATE_RESTORE_GRACE_MS}ms late-auth check.`);
        } else {
          this.log('Account switch: no saved session; Riot requested credentials, starting readiness-based background auto-type.');
        }
        this._tickStatus('logging-in', `Signing in ${account.username} in the background…`, runId);
        // Safety net for the login-screen bail: if the client signed in between probes, typing now
        // would click on the post-login UI instead of the login form.
        if (hasSession) {
          await delay(LATE_RESTORE_GRACE_MS);
          this._assertActiveSwitchRun(runId);
        }
        const lateProbe = await this.riot.probe().catch((error) => ({ error: error.message }));
        this._assertActiveSwitchRun(runId);
        if (probeSignedIn(lateProbe)) {
          this.log(`Account switch: signed in before typing (auth=${lateProbe.authType}); skipping the typed login.`);
          loggedIn = true;
        } else {
          let backgroundSubmitted = false;
          try {
            this._setStage('typing-login', `Signing in ${account.username} in the background…`, runId);
            const direct = await this.riot.tryPasswordLogin({ username: account.username, password });
            this._assertActiveSwitchRun(runId);
            if (direct.attempted && !direct.submitted) throw new Error('Riot did not accept the login request; finish in the official client.');
            let controls = { submitted: false };
            if (!direct.submitted) {
              controls = await submitRiotLoginThroughControls({ username: account.username, password, servicesPath });
              this._assertActiveSwitchRun(runId);
            }
            if (direct.submitted || controls.submitted) {
              backgroundSubmitted = true;
              this.log(`Account switch: login submitted through ${direct.submitted ? 'the local API' : 'background form controls'} with Stay signed in verified.`);
            } else {
              this.log(`Account switch: form controls unavailable (${controls.reason || 'unknown'}; operation=${controls.operation || 'find-controls'}; windows=${controls.windowCount ?? '?'}; nodes=${controls.nodeCount ?? '?'}; fields=${controls.fieldCounts || '?'}).`, 'warn');
              const diag = await prefillRiotLogin({
                username: account.username, password, mode: 'background',
                requireVerifiedPersistence: true, restoreWindowHandle: loginBackgroundWindowHandle
              });
              this._assertActiveSwitchRun(runId);
              backgroundSubmitted = true;
              this.log(`Account switch: background input submitted — ${diag}.`);
            }
          } catch (error) {
            if (error?.code === 'SWITCH_RUN_CANCELLED') throw error;
            backgroundSubmitted = /background-stage=submitted/.test(String(error?.message || ''));
            this.log(`Account switch: background login did not complete (${error.message}).`, 'warn');
          }
          // Never retry a submitted password through global keyboard input: Riot may be processing
          // it or displaying a challenge, and the user may be working in another application.
          if (backgroundSubmitted) {
            this._setStage('logging-in', 'Credentials submitted. Waiting for Riot to accept the login…', runId);
            loggedIn = await this._waitForLogin(BACKGROUND_PREFILL_WAIT_MS, 'after-background-login', { runId });
            this._assertActiveSwitchRun(runId);
          }
          if (!loggedIn) {
            this._setStage(backgroundSubmitted ? 'solve-captcha' : 'manual', backgroundSubmitted
              ? 'Finish any Riot verification in the client. Your other apps remain usable.'
              : 'Background sign-in could not verify the form. Finish in Riot Client with Stay signed in enabled.', runId);
            loggedIn = await this._waitForLogin(CAPTCHA_GRACE_MS, 'manual-verification', { runId });
            this._assertActiveSwitchRun(runId);
          }
        }
      } else {
        this._setStage('manual', 'No saved session or stored password. Sign in manually in the Riot Client window.', runId);
        loggedIn = await this._waitForLogin(CAPTCHA_GRACE_MS, 'manual', { runId });
        this._assertActiveSwitchRun(runId);
      }
    }

    if (!loggedIn) {
      this._logSessionFileState('on-timeout');
      throw new Error('Timed out waiting for sign-in. The Riot Client is open — finish signing in manually.');
    }

    await this._verifySignedInAccount(account, runId);

    // 8. Launch League and verify it actually comes up. A previously-running League can leave state
    // that makes a single launch silently no-op, so wait for Riot's post-login state (EULA ready),
    // command the launch (API, CLI fallback), wait for League's lockfile to appear, and retry.
    let leagueUp = false;
    if (execution.launchLeague) {
      this._setStage('launching-league', 'Signed in; launching League…', runId);
      await this._waitForLaunchReady(runId);
      this._assertActiveSwitchRun(runId);
      leagueUp = await this._launchLeague(servicesPath, runId);
      this._assertActiveSwitchRun(runId);
    }

    // 8a. If the outgoing account was in an open party, join that same party by ID from the new
    // account. This is intentionally best-effort: a party can close, fill, or disappear while the
    // switch is running, and none of those should turn a successful account login into a failure.
    let lobbyRejoin = { rejoined: false, attempted: false, reason: '' };
    if (leagueUp && lobbyRejoinTarget) {
      lobbyRejoin = await this._rejoinLobbyAfterSwitch(lobbyRejoinTarget, runId);
      this._assertActiveSwitchRun(runId);
    }

    // 8b. Wait for account settings, apply them to the live client's cache/server, and verify.
    // Lockfile creation alone happens too early to prove that settings finished downloading.
    // Overlap the post-login DPAPI session snapshot with settings sync so its PowerShell cost runs
    // while we are already waiting for League's LCU settings plugin.
    let settingsWarning = '';
    let postLoginCapturePromise = null;
    try {
      if (leagueUp && this._settingsLockActive) {
        postLoginCapturePromise = this._captureAfterLogin(account, { notify: false });
        this._setStage('syncing-settings', 'Applying shared settings to the signed-in account…', runId);
        await this.settingsSync.complete?.({ account, assertCurrent: () => this._assertActiveSwitchRun(runId) });
        this._assertActiveSwitchRun(runId);
      }
    } catch (error) {
      if (error?.code === 'SWITCH_RUN_CANCELLED') throw error;
      settingsWarning = ' Shared settings could not be verified; see the log.';
      this.log(`Settings sync: ${error.message}`, 'warn');
    } finally {
      await this._releaseSettingsLock();
    }

    // 9. Capture a fresh session so the next switch uses the fast path.
    let capturedSession = false;
    if (postLoginCapturePromise) {
      capturedSession = await postLoginCapturePromise;
      this._assertActiveSwitchRun(runId);
      if (capturedSession) this._afterSessionCaptured(account, 'post-login');
    } else {
      capturedSession = await this._captureAfterLogin(account);
      this._assertActiveSwitchRun(runId);
    }

    if (outgoingSavePromise) {
      await outgoingSavePromise;
      this._assertActiveSwitchRun(runId);
    }

    this.currentAccountId = account.id;
    this._save();
    this._finishSwitch((clientOnly
      ? `${repairOnly ? 'Re-authenticated' : 'Restored'} ${account.label} in Riot Client without launching League.`
      : leagueUp
      ? lobbyRejoin.rejoined
        ? `Switched to ${account.label}. Rejoined the previous lobby.`
        : lobbyRejoin.attempted
          ? `Switched to ${account.label}, but the previous lobby could not be rejoined.`
          : `Switched to ${account.label}. League is launching.`
      : `Signed in as ${account.label}, but League did not auto-launch — press Play in the Riot Client.`) + settingsWarning
      + (capturedSession ? '' : ' Riot has not saved a reusable login; enable Stay signed in and recapture.'), runId);
    if (execution.notifySwitched) this._afterSwitch({ account: redactAccount(account), leagueUp });
  }

  async _releaseSettingsLock() {
    if (!this._settingsLockActive) return;
    this._settingsLockActive = false;
    try { await this.settingsSync.release(); }
    catch (error) { this.log(`Account switch: settings baseline release failed: ${error.message}`, 'warn'); }
  }

  // Fire the post-switch hook in the background. Isolated from the switch flow: it runs after the
  // status is already 'done', and any error is swallowed so it cannot flip the switch to failed.
  _afterSwitch(context) {
    Promise.resolve()
      .then(() => this.onSwitched(context))
      .catch((error) => this.log(`Account switch: post-switch refresh failed: ${error.message}`, 'warn'));
  }

  _rememberLobbyRejoinTarget(target, runId) {
    if (!target || !this._isCurrentSwitchRun(runId)) return false;
    this._activeSwitch.lobbyRejoinTarget = target;
    return true;
  }

  _findOutgoingAccountToSnapshot(currentId, targetId, signedInName) {
    if (!currentId || currentId === targetId) return null;
    const outgoing = this.accounts.find((item) => item.id === currentId);
    if (!outgoing) return null;
    if (!signedInName || this._identityMismatch(outgoing, signedInName)) {
      this.log(`Account switch: signed-in "${signedInName}" != expected "${outgoing.lastSummonerName}"; skipping outgoing save.`, 'warn');
      return null;
    }
    return outgoing;
  }

  // Synchronously read the just-flushed outgoing session bundle into memory before the Riot dir is
  // touched for the incoming account; DPAPI encryption and disk write happen asynchronously after.
  _prepareOutgoingSnapshot(outgoing, signedInName) {
    try {
      const manifest = readSessionBundle(this._riotClientDir());
      const yaml = bundlePrimaryYaml(manifest);
      if (hasPersistedSession(yaml) && yaml.length >= MIN_SESSION_YAML_BYTES) {
        return { outgoing, signedInName, manifest };
      }
      this.log(`Account switch: outgoing ${outgoing.label} had no usable session to save (yaml ${yaml.length}B).`);
    } catch (error) {
      this.log(`Account switch: could not save outgoing session: ${error.message}`, 'warn');
    }
    return null;
  }

  async _commitOutgoingSnapshot({ outgoing, signedInName, manifest }) {
    try {
      await this._saveSnapshot(outgoing.id, manifest);
      outgoing.sessionCapturedAt = new Date().toISOString();
      if (signedInName) outgoing.lastSummonerName = signedInName;
      this.log(`Account switch: saved fresh session for ${outgoing.label} before closing.`);
      this._afterSessionCaptured(outgoing, 'switch-away');
    } catch (error) {
      this.log(`Account switch: could not save outgoing session: ${error.message}`, 'warn');
    }
  }

  // Re-snapshot the outgoing account's just-flushed session (after a graceful quit) so switching
  // back stays on the fast path. Skips if the signed-in account doesn't match (avoids mislabeling).
  async _snapshotOutgoing(id, signedInName) {
    const outgoing = this._findOutgoingAccountToSnapshot(id, null, signedInName);
    if (!outgoing) return;
    const prepared = this._prepareOutgoingSnapshot(outgoing, signedInName);
    if (prepared) await this._commitOutgoingSnapshot(prepared);
  }

  _logSessionFileState(tag) {
    try {
      const content = fs.readFileSync(this.getSessionFilePath(), 'utf8');
      this.log(`Account switch: session file [${tag}] ${content.length}B persistedSession=${hasPersistedSession(content)}.`);
    } catch (error) {
      this.log(`Account switch: session file [${tag}] unreadable (${error.code || error.message}).`);
    }
  }

  // Best-effort capture right after a fresh login (token is valid now). The freshest, most reliable
  // snapshot happens on the next switch-away via graceful quit; this just seeds a first-time account.
  async _captureAfterLogin(account, { notify = true } = {}) {
    try {
      const identity = await this.riot.getIdentity();
      if (!identityMatchesAccount(account, identity)) throw new Error('Signed-in identity no longer matches this account; snapshot was not replaced.');
      const manifest = readSessionBundle(this._riotClientDir());
      const yaml = bundlePrimaryYaml(manifest);
      if (hasPersistedSession(yaml) && yaml.length >= MIN_SESSION_YAML_BYTES) {
        await this._saveSnapshot(account.id, manifest);
        account.sessionCapturedAt = new Date().toISOString();
        account.puuid = identity.puuid;
        if (identity.riotId) account.lastSummonerName = identity.riotId;
        if (notify) this._afterSessionCaptured(account, 'post-login');
        return true;
      }
    } catch (error) {
      this.log(`Could not capture session after login: ${error.message}`, 'warn');
    }
    return false;
  }

  async _verifySignedInAccount(account, runId) {
    for (let attempt = 0; attempt < IDENTITY_ATTEMPTS; attempt++) {
      this._assertActiveSwitchRun(runId);
      const identity = await this.riot.getIdentity();
      this._assertActiveSwitchRun(runId);
      if (identity) {
        if (!identityMatchesAccount(account, identity)) throw new Error('Riot signed in a different account. The saved session has not been replaced.');
        account.puuid = identity.puuid;
        if (identity.riotId) account.lastSummonerName = identity.riotId;
        return identity;
      }
      await delay(IDENTITY_POLL_INTERVAL_MS);
    }
    throw new Error('Riot authorized the login but its account identity is not ready. Try switching again.');
  }

  _afterSessionCaptured(account, reason) {
    Promise.resolve()
      .then(() => this.onSessionCaptured({ account: redactAccount(account), reason }))
      .catch((error) => this.log(`Saved-session post-capture check failed: ${error.message}`, 'warn'));
  }

  // Store freshly fetched ranked stats on an account. Returns the redacted account or null.
  setRanks(id, ranks) {
    const account = this.accounts.find((item) => item.id === id);
    if (!account) return null;
    account.ranks = {
      solo: ranks?.solo ?? null,
      flex: ranks?.flex ?? null,
      updatedAt: new Date().toISOString()
    };
    this._save();
    return redactAccount(account);
  }

  // Store the League in-game name fetched from the LCU once the switched account is fully loaded.
  setLastSummonerName(id, name) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    const account = this.accounts.find((item) => item.id === id);
    if (!account) return null;
    if (account.lastSummonerName === clean) return null;
    account.lastSummonerName = clean;
    this._save();
    return redactAccount(account);
  }

  _leagueLockfilePath() {
    return path.join(this.lcu?.leaguePath || DEFAULT_LEAGUE_PATH, 'lockfile');
  }

  _clearLeagueLockfile() {
    try {
      fs.rmSync(this._leagueLockfilePath(), { force: true });
    } catch {
      // Nothing to clear.
    }
  }

  // League writes its lockfile once the client window is up; poll for it to confirm a real launch.
  async _waitForLeague(timeoutMs, runId = null) {
    const lockfile = this._leagueLockfilePath();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (runId) this._assertActiveSwitchRun(runId);
      if (fs.existsSync(lockfile)) return true;
      await delay(LEAGUE_POLL_INTERVAL_MS);
    }
    return false;
  }

  // Wait for Riot's post-sign-in EULA check to finish instead of burning a fixed 4s sleep. Falls
  // back to the full LEAGUE_LAUNCH_SETTLE_MS cap if the endpoint is unavailable or pending.
  async _waitForLaunchReady(runId = null, maxWaitMs = LEAGUE_LAUNCH_SETTLE_MS) {
    const lockfile = this._leagueLockfilePath();
    if (fs.existsSync(lockfile)) return;
    if (typeof this.riot.getEulaAgreement !== 'function') {
      await delay(maxWaitMs);
      return;
    }
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      if (runId) this._assertActiveSwitchRun(runId);
      if (fs.existsSync(lockfile)) return;
      const agreement = await this.riot.getEulaAgreement().catch(() => null);
      if (runId) this._assertActiveSwitchRun(runId);
      if (agreement?.acceptance === 'Accepted') return;
      await delay(LEAGUE_LAUNCH_READY_POLL_MS);
    }
  }

  async _requestLeagueLaunchApi(attempt, runId = null) {
    const lockfile = this._leagueLockfilePath();
    for (let retry = 0; retry <= LEAGUE_LAUNCH_TRANSIENT_RETRIES; retry += 1) {
      if (runId) this._assertActiveSwitchRun(runId);
      if (fs.existsSync(lockfile)) return { accepted: true, alreadyUp: true };
      try {
        await this.riot.launchLeague();
        this.log(`Account switch: requested League launch via product-launcher API (attempt ${attempt}).`);
        return { accepted: true, alreadyUp: false };
      } catch (error) {
        if (error?.code === 'SWITCH_RUN_CANCELLED') throw error;
        if (isLeagueAlreadyLaunchedError(error)) {
          this.log(`Account switch: Riot reports League is already launching (attempt ${attempt}).`);
          return { accepted: true, alreadyUp: false };
        }
        if (isTransientLeagueLaunchError(error) && retry < LEAGUE_LAUNCH_TRANSIENT_RETRIES) {
          await delay(LEAGUE_LAUNCH_TRANSIENT_RETRY_MS);
          continue;
        }
        return { accepted: false, error };
      }
    }
    return { accepted: false, error: new Error('League launch request did not complete.') };
  }

  // Command League to launch and confirm it actually starts, retrying. Prefers the product-launcher
  // API (deterministic) and falls back to the CLI launch.
  async _launchLeague(servicesPath, runId = null) {
    this.log(`Account switch: verifying League via lockfile ${this._leagueLockfilePath()} (set a correct League path if this never appears).`);
    if (fs.existsSync(this._leagueLockfilePath())) {
      this.log('Account switch: League client is up (lockfile found).');
      return true;
    }
    for (let attempt = 1; attempt <= LEAGUE_LAUNCH_ATTEMPTS; attempt += 1) {
      const apiResult = await this._requestLeagueLaunchApi(attempt, runId);
      if (apiResult.alreadyUp) {
        this.log('Account switch: League client is up (lockfile found).');
        return true;
      }
      if (!apiResult.accepted) {
        this.log(`Account switch: product-launcher API failed (${apiResult.error?.message || 'unknown'}); using CLI launch.`, 'warn');
        await launchRiotClient(servicesPath).catch((launchError) =>
          this.log(`Account switch: CLI launch failed: ${launchError.message}`, 'warn'));
      }
      if (await this._waitForLeague(LEAGUE_UP_WAIT_MS, runId)) {
        this.log('Account switch: League client is up (lockfile found).');
        return true;
      }
      // Fallback: the lockfile may be at a path we couldn't resolve — trust a running League process.
      if (await isLeagueRunning().catch(() => false)) {
        this.log('Account switch: League process detected (lockfile not found at the configured path).');
        return true;
      }
      this.log(`Account switch: League did not appear after attempt ${attempt}; retrying launch.`, 'warn');
    }
    return false;
  }

  // Gracefully quit the Riot Client (flushing rotated tokens) and wait for it to exit.
  async _gracefulQuitAndWait(timeoutMs = GRACEFUL_QUIT_WAIT_MS) {
    if (!this.riot.isRunning()) return;
    try {
      await this.riot.gracefulQuit();
      this.log('Account switch: requested graceful Riot Client quit (flushing session tokens).');
    } catch (error) {
      this.log(`Account switch: graceful quit request failed (${error.message}); will force-kill.`, 'warn');
      return;
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!this.riot.isRunning()) {
        this.log('Account switch: Riot Client exited gracefully.');
        return;
      }
      await delay(GRACEFUL_QUIT_POLL_INTERVAL_MS);
    }
    this.log('Account switch: Riot Client did not exit in time; will force-kill.', 'warn');
  }

  async _leaveLeagueLobbyBeforeSwitch(runId) {
    if (!this.lcu) return;
    try {
      const phase = await this._currentLeaguePhase();
      this._assertActiveSwitchRun(runId);
      if (phase !== 'Lobby') {
        this.log(`Account switch: no pre-switch lobby leave needed (phase=${phase ?? 'none / not running'}).`);
        return;
      }
      this._setStage('leaving-lobby', 'Leaving current League lobby…', runId);
      const result = await prepareCurrentLobbyForSwitch(this.lcu);
      this._assertActiveSwitchRun(runId);
      if (result.left) {
        if (result.rejoinTarget) {
          this.log(`Account switch: saved open lobby ${result.rejoinTarget.partyId} for the new account, then left it.`);
        } else {
          this.log('Account switch: left current League lobby before switching (not open or no joinable party ID).');
        }
      } else {
        this.log(`Account switch: did not leave League lobby before switching (${result.reason || `phase=${result.phase ?? 'unknown'}`}).`);
      }
      return result.rejoinTarget || null;
    } catch (error) {
      if (error?.code === 'SWITCH_RUN_CANCELLED') throw error;
      this.log(`Account switch: pre-switch lobby leave failed (${error.message}); continuing switch.`, 'warn');
      return null;
    }
  }

  async _rejoinLobbyAfterSwitch(target, runId) {
    if (!this.lcu || !target?.partyId) return { rejoined: false, attempted: false, reason: '' };
    this._setStage('rejoining-lobby', 'League is ready; rejoining the previous lobby…', runId);

    const deadline = Date.now() + LOBBY_REJOIN_READY_WAIT_MS;
    let lastReason = 'League lobby services did not become ready in time.';
    let attempt = 0;
    while (Date.now() < deadline) {
      this._assertActiveSwitchRun(runId);
      let phase = null;
      try {
        phase = await this.lcu.get('/lol-gameflow/v1/gameflow-phase');
        this._assertActiveSwitchRun(runId);
      } catch (error) {
        if (error?.code === 'SWITCH_RUN_CANCELLED') throw error;
        lastReason = error.message;
      }

      if (phase === 'None' || phase === 'Lobby' || phase === '') {
        attempt += 1;
        this.log(`Account switch: lobby rejoin attempt ${attempt} for ${target.partyId} (phase=${phase || 'empty'}).`);
        try {
          const result = await joinFriendLobby(this.lcu, target);
          this._assertActiveSwitchRun(runId);
          if (await this._confirmLobbyRejoin(result.partyId, runId)) {
            this.log(`Account switch: rejoined previous open lobby ${result.partyId}.`);
            return { rejoined: true, attempted: true, reason: '' };
          }
          const reason = 'League did not confirm membership in the previous lobby.';
          this.log(`Account switch: could not rejoin previous open lobby ${target.partyId} (${reason}).`, 'warn');
          return { rejoined: false, attempted: true, reason };
        } catch (error) {
          if (error?.code === 'SWITCH_RUN_CANCELLED') throw error;
          // The client is ready, so a rejected join now means the party closed, filled, or vanished.
          // Retrying the same direct join would only spam the lobby endpoint.
          if (/already in this lobby/i.test(error.message)) {
            this.log(`Account switch: new account was already in previous open lobby ${target.partyId}.`);
            return { rejoined: true, attempted: true, reason: '' };
          }
          if (isTransientLobbyStartupError(error) && Date.now() < deadline) {
            lastReason = error.message;
            this.log(`Account switch: lobby rejoin attempt ${attempt} was blocked while League was still starting (${error.message}); retrying.`, 'warn');
            await delay(LOBBY_REJOIN_POLL_INTERVAL_MS);
            continue;
          }
          this.log(`Account switch: could not rejoin previous open lobby ${target.partyId} (${error.message}).`, 'warn');
          return { rejoined: false, attempted: true, reason: error.message };
        }
      }
      if (typeof phase === 'string' && phase) {
        lastReason = `League entered ${phase} before the lobby could be rejoined.`;
      }
      await delay(LOBBY_REJOIN_POLL_INTERVAL_MS);
    }

    this.log(`Account switch: could not rejoin previous open lobby ${target.partyId} (${lastReason}).`, 'warn');
    return { rejoined: false, attempted: true, reason: lastReason };
  }

  async _confirmLobbyRejoin(partyId, runId) {
    const deadline = Date.now() + LOBBY_REJOIN_CONFIRM_WAIT_MS;
    while (Date.now() < deadline) {
      this._assertActiveSwitchRun(runId);
      try {
        const lobby = await getLobbyInviteStatus(this.lcu);
        this._assertActiveSwitchRun(runId);
        if (lobby.inLobby && lobby.partyId === partyId) return true;
      } catch (error) {
        if (error?.code === 'SWITCH_RUN_CANCELLED') throw error;
      }
      await delay(LOBBY_REJOIN_POLL_INTERVAL_MS);
    }
    return false;
  }

  async _currentLeaguePhase() {
    if (!this.lcu) return null;
    try {
      const phase = await this.lcu.get('/lol-gameflow/v1/gameflow-phase');
      return typeof phase === 'string' ? phase : null;
    } catch {
      return null; // League isn't running, so nothing to protect.
    }
  }

  async _waitForLogin(
    timeoutMs,
    label = 'sign-in',
    { bailOnLoginScreenMs = 0, bailImmediatelyOnLoginScreen = false, runId = null } = {}
  ) {
    const start = Date.now();
    const deadline = start + timeoutMs;
    let lastLogged = 0;
    let loginScreenSince = 0;
    let lastState = null;
    while (Date.now() < deadline) {
      if (runId) this._assertActiveSwitchRun(runId);
      const probe = await this.riot.probe().catch((error) => ({ error: error.message }));
      if (runId) this._assertActiveSwitchRun(runId);
      // Timing instrumentation: log every auth-state TRANSITION (the 5s heartbeat below is too
      // coarse to show whether a valid restored session ever passes through needs_authentication,
      // which is what bounds how aggressively the login-screen bail can be tuned).
      const state = probe.running ? `auth=${probe.authType ?? probe.error ?? 'unknown'}` : 'not-running';
      if (state !== lastState) {
        this.log(`Account switch: auth state ${lastState ?? '(start)'} -> ${state} (${label}, +${Date.now() - start}ms).`);
        lastState = state;
      }
      if (probeSignedIn(probe)) {
        this.log(`Account switch: signed in (${label}); Riot auth state=${probe.authType} after ${Date.now() - start}ms.`);
        return true;
      }
      // Bail early once the client has been parked on the login screen long enough: a valid restored
      // session would have signed in by now, so this one was rejected.
      if (probe.running && probe.authType === 'needs_authentication' && bailImmediatelyOnLoginScreen) {
        this.log(`Account switch: Riot Client is requesting credentials (${label}); no saved session to wait for.`);
        return false;
      }
      if (bailOnLoginScreenMs && probe.running && probe.authType === 'needs_authentication') {
        if (!loginScreenSince) {
          loginScreenSince = Date.now();
        } else if (Date.now() - loginScreenSince >= bailOnLoginScreenMs) {
          this.log(`Account switch: Riot Client parked on the login screen (${label}); restored session not accepted, falling back.`);
          return false;
        }
      } else {
        loginScreenSince = 0;
      }
      const now = Date.now();
      if (now - lastLogged >= 5_000) {
        lastLogged = now;
        const detail = probe.running
          ? `auth=${probe.authType ?? probe.error ?? 'unknown'} port=${probe.port ?? '-'}`
          : 'Riot Client not running yet';
        this.log(`Account switch: waiting (${label}) — ${detail}.`);
      }
      await delay(LOGIN_POLL_INTERVAL_MS);
    }
    this.log(`Account switch: wait (${label}) hit the ${timeoutMs}ms deadline (last state: ${lastState ?? 'none'}).`);
    return false;
  }

  // The Riot Client root dir (parent of Data/Config), derived from the session-file path.
  _riotClientDir() {
    return path.dirname(path.dirname(this.getSessionFilePath()));
  }

  // Encrypt and store a session bundle (a manifest of relPath -> base64) for an account.
  async _saveSnapshot(id, manifest) {
    writeSnapshot(id, await dpapiProtect(JSON.stringify(manifest)));
  }

  // Decrypt and parse an account's saved session bundle without writing it yet so decryption can
  // overlap with outgoing shutdown work.
  async _decryptSnapshot(id) {
    const decrypted = await dpapiUnprotect(readSnapshot(id));
    try {
      const manifest = JSON.parse(decrypted);
      if (!manifest || typeof manifest !== 'object') throw new Error('not a manifest');
      return manifest;
    } catch {
      return { 'Data/RiotGamesPrivateSettings.yaml': Buffer.from(decrypted, 'utf8').toString('base64') };
    }
  }

  // Decrypt and write an account's saved session bundle back to disk. Falls back to treating a
  // legacy snapshot (raw YAML, pre-bundle format) as just the primary session file.
  async _restoreSnapshot(id, prefetchedManifestPromise = null) {
    const manifest = await (prefetchedManifestPromise ?? this._decryptSnapshot(id));
    writeSessionBundle(manifest, this._riotClientDir());
  }

  // Remove the live session file so a stale login does not linger before a fresh sign-in.
  _clearSessionFiles() {
    try {
      fs.rmSync(this.getSessionFilePath(), { force: true });
    } catch {
      // Nothing to clear.
    }
  }

  // Remove the whole live session set (primary yaml + Cookies + Sessions), so the client cannot
  // silently re-authenticate from residual state and the login form is guaranteed to appear. Used for
  // a forced re-login; a lingering cookie/session store could otherwise skip the typed sign-in.
  _clearSessionBundleFiles() {
    const dataDir = path.dirname(this.getSessionFilePath());
    for (const target of [this.getSessionFilePath(), path.join(dataDir, 'Cookies'), path.join(dataDir, 'Sessions')]) {
      try {
        fs.rmSync(target, { recursive: true, force: true });
      } catch {
        // Best-effort; a missing path is fine.
      }
    }
  }

  _isCurrentSwitchRun(runId) {
    return Boolean(runId && this._activeSwitch?.runId === runId);
  }

  _assertActiveSwitchRun(runId) {
    if (this._isCurrentSwitchRun(runId)) return;
    const error = new Error('Switch run was cancelled.');
    error.code = 'SWITCH_RUN_CANCELLED';
    throw error;
  }

  _setStage(stage, message, runId = null) {
    if (runId && !this._isCurrentSwitchRun(runId)) return false;
    this.switchStatus = { ...this.switchStatus, stage, message };
    this.log(`Account switch: ${message}`);
    return true;
  }

  // Updates the live switch status without writing a second, duplicate log line.
  _tickStatus(stage, message, runId = null) {
    if (runId && !this._isCurrentSwitchRun(runId)) return false;
    this.switchStatus = { ...this.switchStatus, stage, message };
    return true;
  }

  _finishSwitch(message, runId = null) {
    if (runId && !this._isCurrentSwitchRun(runId)) return false;
    this._activeSwitch = null;
    this.switchStatus = {
      ...this.switchStatus,
      busy: false,
      stage: 'done',
      message,
      error: null,
      finishedAt: new Date().toISOString()
    };
    this.log(`Account switch: ${message}`);
    return true;
  }

  _failSwitch(message, runId = null) {
    if (runId && !this._isCurrentSwitchRun(runId)) return false;
    this._activeSwitch = null;
    this.switchStatus = {
      ...this.switchStatus,
      busy: false,
      stage: 'error',
      message,
      error: message,
      finishedAt: new Date().toISOString()
    };
    this.log(`Account switch failed: ${message}`, 'warn');
    return true;
  }

  _require(id) {
    const account = this.accounts.find((item) => item.id === id);
    if (!account) throw new Error('Account not found.');
    return account;
  }

  _save() {
    this.accounts = saveAccounts(this.accounts);
  }
}
