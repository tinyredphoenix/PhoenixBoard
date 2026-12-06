<script lang="ts">
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import {
    loadJioTvStatus,
    sendJioOtp,
    verifyJioOtp,
    checkJioTvUpdate,
    applyJioTvUpdate,
    restartJioTv,
    loadJioTvLogs,
    type JioTvStatus,
    type JioTvUpdateCheck
  } from '../lib/jiotv';
  import { formatBytes } from '../lib/usteer';
  import { toast } from '../lib/toast';

  let status: JioTvStatus | null = null;
  let updateInfo: JioTvUpdateCheck | null = null;
  let logs: string[] = [];
  let loading = true;
  let busy = '';
  let mobile = '';
  let otp = '';
  let otpSent = false;
  let banner = '';

  const routerHost = typeof location !== 'undefined' && location.hostname ? location.hostname : '192.168.1.1';

  async function refresh() {
    loading = true;
    try {
      const [s, l] = await Promise.all([loadJioTvStatus(), loadJioTvLogs()]);
      status = s;
      logs = l;
      if (!mobile && s.mobileHint) mobile = s.mobileHint;
    } finally {
      loading = false;
    }
  }
  onMount(refresh);

  async function doSendOtp() {
    if (!mobile.trim()) { toast('Enter your 10-digit Jio mobile number'); return; }
    busy = 'otp';
    banner = '';
    try {
      const r = await sendJioOtp(mobile.trim());
      banner = r.message;
      if (r.ok) { otpSent = true; toast(r.message); }
      else toast(r.message);
    } catch (e) {
      toast(`Failed to send OTP: ${(e as Error).message}`);
    } finally {
      busy = '';
    }
  }

  async function doVerifyOtp() {
    if (!otp.trim()) { toast('Enter the OTP received on your Jio number'); return; }
    busy = 'verify';
    banner = '';
    try {
      const r = await verifyJioOtp(mobile.trim(), otp.trim());
      banner = r.message;
      toast(r.message);
      if (r.ok) {
        otp = '';
        otpSent = false;
        await refresh();
      }
    } catch (e) {
      toast(`OTP verification failed: ${(e as Error).message}`);
    } finally {
      busy = '';
    }
  }

  async function doCheckUpdate() {
    busy = 'check';
    banner = '';
    try {
      updateInfo = await checkJioTvUpdate();
      if (!updateInfo.ok) toast(updateInfo.message || 'Could not check updates');
      else if (updateInfo.updateAvailable) toast(`Update available: ${updateInfo.latestVersion}`);
      else toast(`Already on latest (${updateInfo.currentVersion})`);
    } catch (e) {
      toast(`Update check failed: ${(e as Error).message}`);
    } finally {
      busy = '';
    }
  }

  async function doApplyUpdate() {
    busy = 'apply';
    banner = '';
    try {
      const r = await applyJioTvUpdate();
      banner = r.message;
      toast(r.message);
      updateInfo = null;
      await refresh();
    } catch (e) {
      toast(`Update failed: ${(e as Error).message}`);
    } finally {
      busy = '';
    }
  }

  async function doRestart() {
    busy = 'restart';
    banner = '';
    try {
      const r = await restartJioTv();
      banner = r.message;
      toast(r.message);
      await refresh();
    } catch (e) {
      toast(`Restart failed: ${(e as Error).message}`);
    } finally {
      busy = '';
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">General</div>
    <h1>JioTV</h1>
    <p>Manage your router's JioTV Go stream server, Jio OTP login session, updates, and Parent TV Care Portal.</p>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    <a class="btn" href={`http://${routerHost}:${status?.jiotvPort || '5001'}`} target="_blank" rel="noopener">Open JioTV :{status?.jiotvPort || '5001'}</a>
    <a class="btn" href={`http://${routerHost}:${status?.portalPort || '5005'}`} target="_blank" rel="noopener">Open Portal :{status?.portalPort || '5005'}</a>
    <button class="btn" on:click={refresh} disabled={loading || !!busy}>Refresh</button>
  </div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading JioTV status…</div></div>
{:else if status && !status.helperInstalled}
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-b">
      <div class="caution">
        <Icon name="d-tv" size={20} />
        <div>
          <b>Router helper not installed yet.</b>
          <div>{status.reason}</div>
          <div style="margin-top:6px">Copy <span class="mono">openwrt/extras/jiotv/phoenixboard.jiotv</span> to <span class="mono">/usr/libexec/rpcd/phoenixboard.jiotv</span> (<span class="mono">chmod +x</span>) and restart <span class="mono">rpcd</span> to manage JioTV directly inside PhoenixBoard.</div>
        </div>
      </div>
      {#if status.portalConfigured}
        <div class="hint">Your standalone Parent TV Care Portal is still reachable directly at <a href={`http://${routerHost}:${status.portalPort}`} target="_blank" rel="noopener" class="mono">http://{routerHost}:{status.portalPort}</a>.</div>
      {/if}
    </div>
  </div>
{:else if status}
  <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">
    <div class="tile">
      <div class="k"><Icon name="d-tv" size={15} /> TV Server</div>
      <div class="v" style="font-size:17px;margin-top:10px;color:{status.serverUp ? 'var(--good)' : 'var(--crit)'}">
        {status.serverUp ? 'Online' : 'Offline'}
      </div>
      <div class="hint mono" style="margin-top:4px">port :{status.jiotvPort}</div>
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-lock" size={15} /> Jio Login</div>
      <div class="v" style="font-size:17px;margin-top:10px;color:{status.needsRelogin ? 'var(--warn)' : 'var(--good)'}">
        {status.needsRelogin ? 'Needs Login' : 'Authenticated'}
      </div>
      <div class="hint" style="margin-top:4px">{status.hasTokens ? 'Tokens present in store_v4.toml' : 'No saved tokens'}</div>
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-pkg" size={15} /> Version</div>
      <div class="v" style="font-size:17px;margin-top:10px">{status.version}</div>
      <div class="hint" style="margin-top:4px">{status.updating ? 'Update in progress…' : 'jiotv_go binary'}</div>
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-user" size={15} /> Mobile Hint</div>
      <div class="v" style="font-size:17px;margin-top:10px">{status.mobileHint || '—'}</div>
      <div class="hint" style="margin-top:4px">Portal :{status.portalPort}</div>
    </div>
  </div>

  {#if banner}
    <div class="panel" style="margin-bottom:18px;border-color:var(--accent)">
      <div class="panel-b" style="font-size:13px">{banner}</div>
    </div>
  {/if}

  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
    <div class="panel">
      <div class="panel-h">
        <h2>Jio Session Login (OTP)</h2>
        <span class="sub">{status.needsRelogin ? 'action needed' : 'active'}</span>
      </div>
      <div class="panel-b">
        <div class="form-row">
          <div class="lbl">Jio Mobile Number<Help text="10-digit Jio mobile number used for JioTV OTP login. Saved as mobile hint after verification." /></div>
          <div class="ctl">
            <input type="text" bind:value={mobile} placeholder="10-digit Jio number" spellcheck="false" style="width:190px" />
            <button class="btn primary" on:click={doSendOtp} disabled={!!busy}>
              {busy === 'otp' ? 'Sending…' : 'Send OTP'}
            </button>
          </div>
        </div>
        <div class="form-row">
          <div class="lbl">One-Time Password<Help text="Enter the numeric OTP sent to your Jio phone to refresh accessToken / refreshToken / ssoToken." /></div>
          <div class="ctl">
            <input type="text" bind:value={otp} placeholder="6-digit OTP" spellcheck="false" style="width:140px" />
            <button class="btn" on:click={doVerifyOtp} disabled={!!busy || (!otpSent && !otp.trim())}>
              {busy === 'verify' ? 'Verifying…' : 'Verify OTP'}
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-h">
        <h2>Server Control &amp; Updates</h2>
        <span class="sub">{status.version}</span>
      </div>
      <div class="panel-b">
        <div class="form-row">
          <div class="lbl">Service<Help text="Restarts /etc/init.d/jiotv_go and waits up to 12 seconds for local port health check." /></div>
          <div class="ctl">
            <button class="btn" on:click={doRestart} disabled={!!busy}>
              {busy === 'restart' ? 'Restarting…' : 'Restart jiotv_go'}
            </button>
          </div>
        </div>
        <div class="form-row">
          <div class="lbl">GitHub Releases<Help text="Checks JioTV-Go/jiotv_go latest arm64 release, verifies ELF header and size, and auto-rolls back if health check fails." /></div>
          <div class="ctl">
            <button class="btn" on:click={doCheckUpdate} disabled={!!busy}>
              {busy === 'check' ? 'Checking…' : 'Check for Update'}
            </button>
            {#if updateInfo?.updateAvailable}
              <button class="btn primary" on:click={doApplyUpdate} disabled={!!busy}>
                {busy === 'apply' ? 'Updating…' : `Install ${updateInfo.latestVersion} (${formatBytes(updateInfo.assetSize)})`}
              </button>
            {/if}
          </div>
        </div>
        {#if updateInfo}
          <div class="hint" style="margin-top:10px">
            Current: <span class="mono">{updateInfo.currentVersion}</span> · Latest: <span class="mono">{updateInfo.latestVersion}</span>
            {updateInfo.updateAvailable ? ' · Update available' : ' · Up to date'}
          </div>
        {/if}
      </div>
    </div>
  </div>

  <div class="panel" style="margin-top:18px">
    <div class="panel-h"><h2>Recent JioTV &amp; Watchdog Logs</h2><span class="sub">{logs.length} lines</span></div>
    <div class="logbox">
      {#if logs.length}
        {#each logs as line}
          <div class="logrow"><span class="lm mono">{line}</span></div>
        {/each}
      {:else}
        <div style="padding:20px;color:var(--muted);font-size:13px">No recent jiotv log entries in syslog buffer.</div>
      {/if}
    </div>
  </div>

  <details class="adv" style="margin-top:18px"><summary>Advanced details</summary><div class="advb">
    Backed by <span class="mono">ubus call phoenixboard.jiotv</span>, which invokes <span class="mono">/www-jiotv/cgi-bin/api.sh</span> on the router so all actions work cleanly over HTTP and HTTPS without cross-origin issues. The standalone portal remains available at <span class="mono">:{status.portalPort}</span>, monitored every 5 minutes by <span class="mono">/usr/libexec/jiotv_watchdog.sh</span>.
  </div></details>
{/if}
